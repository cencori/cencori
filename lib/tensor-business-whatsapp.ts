import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import type { ProjectBusiness } from "@/lib/tensor-business";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * Putting a business Tensor runs on WhatsApp, from the project's chat. The owner gives a number;
 * Tensor tries the way with no Facebook first: Meta texts (or calls) the number a code, the owner
 * says it, and the number is live. A number still on the WhatsApp Business app is refused by Meta
 * ("on_whatsapp"), and then the owner gets a link to sign in with Meta through Kapso, which keeps
 * their app working on the same number (coexistence); when they are back, Tensor finishes it.
 *
 * Every step is Studio's own route, called as the owner (lib/studio/as-owner.ts), so the checks,
 * the number's ownership and the plan are Studio's.
 */

export type WhatsAppStatus = { connected: boolean; number: string | null; enabled: boolean };

export async function whatsappStatus(admin: Admin, business: ProjectBusiness): Promise<WhatsAppStatus> {
  if (!business.agent_id) return { connected: false, number: null, enabled: false };
  const { getAgentChannel } = await import("@/lib/channels/whatsapp");
  const channel = await getAgentChannel(admin, business.project_id, business.agent_id).catch(() => null);
  if (!channel) return { connected: false, number: null, enabled: false };
  const metadata = channel.metadata as { display_phone_number?: string | null; enabled?: boolean };
  return { connected: true, number: metadata.display_phone_number ?? null, enabled: metadata.enabled !== false };
}

export type ConnectStep =
  | { step: "code"; phone: string; readying: boolean }
  | { step: "link"; url: string; readying: boolean }
  | { step: "failed"; message: string };

/** Starts connecting a number: a code on its way, or a link to sign in with Meta. */
export async function connectWhatsapp(admin: Admin, business: ProjectBusiness, input: { userId: string; phone: string; voice?: boolean }): Promise<ConnectStep> {
  if (!business.agent_id) return { step: "failed", message: "The business has nothing to put on WhatsApp yet." };
  const agentId = business.agent_id;
  const now = await whatsappStatus(admin, business);
  if (now.connected) return { step: "failed", message: `It is already on WhatsApp${now.number ? ` at ${now.number}` : ""}.` };
  const helper = await import("@/lib/tensor-business-assistant");
  // Customers can only be answered once the customer side is live: got ready alongside the code.
  const live = (await helper.assistantStatus(admin, business))?.live ?? false;
  let readying = false;
  if (!live) {
    const state = await helper.readyState(admin, business.project_id);
    if (state?.state !== "readying") await helper.startReadyAssistant(admin, business, { userId: input.userId });
    readying = true;
  }
  const { asOwner } = await import("@/lib/studio/as-owner");
  try {
    return await asOwner(input.userId, async (token) => {
      try {
        const sent = await helper.studioCall<{ phone: string }>(token, "/api/studio/whatsapp/number", "POST", {
          project_id: business.project_id,
          agent_id: agentId,
          action: "send_code",
          phone: input.phone,
          display_name: business.name,
          method: input.voice ? "VOICE" : "SMS",
        });
        return { step: "code" as const, phone: sent.phone, readying };
      } catch (error) {
        if (!(error instanceof helper.StudioRefusal) || error.reason !== "on_whatsapp") throw error;
        // On the WhatsApp Business app already: signing in with Meta keeps the app on the number.
        const linked = await helper.studioCall<{ url: string }>(token, `/api/projects/${business.project_id}/embedded-agents/${agentId}/whatsapp`, "POST", {
          action: "kapso_link",
          return_path: "/whatsapp-connected",
        });
        return { step: "link" as const, url: linked.url, readying };
      }
    });
  } catch (error) {
    return { step: "failed", message: error instanceof Error ? error.message : "Connecting WhatsApp failed." };
  }
}

/**
 * Finishes connecting: with the code Meta sent, or, after signing in with Meta, with the number
 * Kapso connected. The customer side must be live first.
 */
export async function finishWhatsapp(
  admin: Admin,
  business: ProjectBusiness,
  input: { userId: string; code?: string },
): Promise<{ ok: true; status: WhatsAppStatus } | { ok: false; message: string; wait?: boolean }> {
  if (!business.agent_id) return { ok: false, message: "The business has nothing to put on WhatsApp yet." };
  const agentId = business.agent_id;
  const helper = await import("@/lib/tensor-business-assistant");
  const live = (await helper.assistantStatus(admin, business))?.live ?? false;
  if (!live) {
    const state = await helper.readyState(admin, business.project_id);
    if (state?.state === "readying") return { ok: false, wait: true, message: "Still getting ready to answer customers; try again in a minute." };
    return { ok: false, message: state?.state === "failed" ? `Getting ready to answer customers failed: ${state.error ?? "unknown"}.` : "Get ready to answer customers first (ready_assistant)." };
  }
  const { asOwner } = await import("@/lib/studio/as-owner");
  try {
    await asOwner(input.userId, (token) =>
      input.code
        ? helper.studioCall(token, "/api/studio/whatsapp/number", "POST", { project_id: business.project_id, agent_id: agentId, action: "verify", code: input.code })
        : helper.studioCall(token, `/api/projects/${business.project_id}/embedded-agents/${agentId}/whatsapp`, "POST", { action: "kapso_finish" }),
    );
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Finishing WhatsApp failed." };
  }
  return { ok: true, status: await whatsappStatus(admin, business) };
}

/* ---------------------------------------------------------------------------
   The owner on WhatsApp
   --------------------------------------------------------------------------- */

/** Whether the owner can text Tensor on WhatsApp (through the business's number), and from which number. */
export async function ownerWhatsappStatus(admin: Admin, business: ProjectBusiness, userId: string): Promise<{ linked: boolean; phone: string | null }> {
  if (!business.agent_id) return { linked: false, phone: null };
  const { ownerLinkStatus } = await import("@/lib/studio/owner-whatsapp");
  return ownerLinkStatus(admin, business.project_id, userId, business.agent_id);
}

/**
 * "What's your WhatsApp number? I'll text you": a code to their WhatsApp from the business's
 * number, which they say back here. Until WhatsApp approves the message that carries the code,
 * a link that opens WhatsApp with "Link 1234" typed in does it instead.
 */
export async function textOwner(
  admin: Admin,
  business: ProjectBusiness,
  input: { userId: string; phone: string },
): Promise<{ ok: true; sent: boolean; to: string; link?: string; message?: string } | { ok: false; message: string }> {
  if (!business.agent_id) return { ok: false, message: "The business has nothing on WhatsApp yet." };
  const status = await whatsappStatus(admin, business);
  if (!status.connected) return { ok: false, message: "The business isn't on WhatsApp yet: connect its number first (connect_whatsapp), then I can text the owner from it." };
  const { textOwnerCode } = await import("@/lib/studio/owner-whatsapp");
  const started = await textOwnerCode(admin, { projectId: business.project_id, userId: input.userId, agentId: business.agent_id, phone: input.phone });
  if (!started.ok) return { ok: false, message: started.message };
  return started.sent
    ? { ok: true, sent: true, to: started.to }
    : { ok: true, sent: false, to: started.to, link: started.link, message: started.message };
}

export async function confirmOwner(admin: Admin, business: ProjectBusiness, input: { userId: string; code: string }): Promise<{ ok: true; phone: string } | { ok: false; message: string }> {
  if (!business.agent_id) return { ok: false, message: "The business has nothing on WhatsApp yet." };
  const { confirmOwnerCode } = await import("@/lib/studio/owner-whatsapp");
  const done = await confirmOwnerCode(admin, { projectId: business.project_id, userId: input.userId, agentId: business.agent_id, code: input.code });
  return done.ok ? { ok: true, phone: done.phone } : { ok: false, message: done.message };
}

/**
 * The owner's one tap after the number goes live: it opens WhatsApp to the business's number with
 * "Hi! Link 4831" typed in, and sending it is both their first test and what links their phone
 * (Studio's linking, completeLink). Null with a reason when it cannot be done that way.
 */
export async function ownerTapLink(admin: Admin, business: ProjectBusiness, userId: string): Promise<{ ok: true; url: string; number: string } | { ok: false; message: string }> {
  if (!business.agent_id) return { ok: false, message: "The business has nothing on WhatsApp yet." };
  const { startOwnerLink } = await import("@/lib/studio/owner-whatsapp");
  const started = await startOwnerLink(admin, { projectId: business.project_id, userId, agentId: business.agent_id });
  if (!started.ok) return { ok: false, message: started.message };
  const digits = started.number.replace(/\D/g, "");
  return { ok: true, number: started.number, url: `https://wa.me/${digits}?text=${encodeURIComponent(`Hi! Link ${started.code}`)}` };
}

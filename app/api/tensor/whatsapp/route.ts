import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";

/**
 * Their WhatsApp as a channel to Tensor (lib/tensor-shared-whatsapp.ts), for Tensor's profile:
 * Tensor's number, which WhatsApp of theirs is linked, a link to link one, and unlinking.
 */

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/** Whether Tensor's number is live, its number, and the WhatsApp of theirs linked to it. */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  try {
    const { liveSharedNumber, linkedWhatsapp } = await import("@/lib/tensor-shared-whatsapp");
    const [live, linked] = await Promise.all([liveSharedNumber(session.admin as never), linkedWhatsapp(session.admin as never, session.user.id)]);
    return json({ whatsapp: { available: Boolean(live), number: live ? `+${live.phone}` : null, linked } });
  } catch (error) {
    console.error("[Tensor WhatsApp] Reading the channel failed", error);
    return json({ error: "WhatsApp could not be checked just now." }, 503);
  }
}

/** A one-tap link that opens WhatsApp to Tensor with the code typed in; texts land in their one chat. */
export async function POST(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  try {
    const [{ linkWhatsapp }, { homeChat }] = await Promise.all([import("@/lib/tensor-shared-whatsapp"), import("@/lib/tensor-one-chat")]);
    const chatId = await homeChat(session.admin, session.user.id);
    const made = await linkWhatsapp(session.admin as never, { userId: session.user.id, chatId });
    return made.ok ? json({ url: made.url, number: made.number }) : json({ error: made.message }, 409);
  } catch (error) {
    console.error("[Tensor WhatsApp] Making a link failed", error);
    return json({ error: "A link could not be made just now." }, 503);
  }
}

/** Unlinks their WhatsApp. */
export async function DELETE(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  try {
    const { unlinkWhatsapp } = await import("@/lib/tensor-shared-whatsapp");
    await unlinkWhatsapp(session.admin as never, session.user.id);
    return json({ ok: true });
  } catch (error) {
    console.error("[Tensor WhatsApp] Unlinking failed", error);
    return json({ error: "WhatsApp could not be unlinked just now." }, 503);
  }
}

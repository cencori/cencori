import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * What needs the owner of a business Tensor runs, said by Tensor in the project's chat as it
 * happens: a customer asking for a person, a transfer to confirm, a double booking. Studio raises
 * these for its owners (lib/studio/push.ts pushToOwners); for a business that is a Tensor project,
 * the same message also becomes a turn in the chat the business was set up in, where Tensor tells
 * the owner in its own words and can look into it. Bookings and ticket sales are left to the
 * morning brief, so a busy day is not a stream of messages.
 */

/** Studio's alerts worth a word from Tensor straight away, by the start of their tag. */
const URGENT = ["needs-", "transfer-", "clash-"];
/** One word per alert: the same tag again within this long is the same alert. */
const SAME_ALERT_MS = 10 * 60_000;
const said = new Map<string, number>();

export function isUrgent(tag: string | undefined): boolean {
  return Boolean(tag && URGENT.some((start) => tag.startsWith(start)));
}

/** The turn's prompt: a note from Tensor, which the chat draws as a line naming the alert. */
export function alertPrompt(input: { business: string; title: string; body: string }): string {
  return [
    `[Tensor: business alert "${input.title.replace(/"/g, "'")}" from ${input.business}: ${input.body}`,
    "Nobody asked you this: it just happened in their business. Tell them, in your own words and in the first person, as the one running it with them, what happened and what they can do, in a line or two. Look into it with the business tool when that helps (the customer's chat, the transfer, the booking). Do not act on it unless it is plainly yours to do.]",
  ].join("\n");
}

export async function tellTensorOwner(admin: Admin, projectId: string, message: { title: string; body: string; tag?: string }): Promise<void> {
  if (!isUrgent(message.tag)) return;
  const { data: link } = await admin
    .from("tensor_project_businesses")
    .select("task_id, user_id, home_chat_id, organizations(name)")
    .eq("project_id", projectId)
    .maybeSingle();
  if (!link) return;
  const key = `${projectId}:${message.tag}`;
  const last = said.get(key);
  if (last && Date.now() - last < SAME_ALERT_MS) return;
  said.set(key, Date.now());

  let chatId = (link.home_chat_id as string | null) ?? null;
  if (!chatId) {
    // Set up before the home chat was kept: the project's latest chat with a conversation.
    const { data: chat } = await admin
      .from("tensor_cloud_chats")
      .select("id")
      .eq("task_id", link.task_id)
      .not("thread_id", "is", null)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    chatId = (chat as { id: string } | null)?.id ?? null;
  }
  if (!chatId) return;
  const org = link.organizations as unknown as { name: string } | { name: string }[] | null;
  const business = (Array.isArray(org) ? org[0]?.name : org?.name) ?? "their business";
  const { runInProjectChat } = await import("@/lib/tensor-schedules");
  const result = await runInProjectChat(admin, {
    userId: link.user_id as string,
    taskId: link.task_id as string,
    cloudChatId: chatId,
    prompt: alertPrompt({ business, title: message.title, body: message.body }),
    busyWaitMs: 30 * 60_000,
  });
  console.info("[Tensor Business] Alert told", { project: projectId, tag: message.tag, ok: result.ok, error: result.ok ? null : result.error });
  // What Tensor said reaches the owner on WhatsApp too, when they text it there: its words, not Studio's line.
  if (result.ok && result.message.content.trim()) {
    const [{ tellOwnersOnWhatsApp }, { toWhatsApp }] = await Promise.all([import("@/lib/studio/owner-whatsapp"), import("@/lib/tensor-business-owner")]);
    await tellOwnersOnWhatsApp(admin, projectId, { title: "", body: toWhatsApp(result.message.content).slice(0, 3500) }).catch((error) =>
      console.error("[Tensor Business] Alert to WhatsApp failed", error),
    );
  }
}

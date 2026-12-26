import type { SupabaseClient } from "@supabase/supabase-js";

/*
 * Replying to one message on Tensor's WhatsApp number (database/brimble/9800_tensor_whatsapp_messages.sql).
 * WhatsApp says only the id of the message replied to, so what is said there is kept by its id, and
 * a reply carries that message at its top, quoted ("> "), as a reply in the apps does.
 */

/** How much of a message is quoted, as in the apps (tensor-mobile src/lib/quote.ts). */
const QUOTED = 280;
const KEPT_MS = 60 * 24 * 60 * 60_000;

/** Keeps the start of a message said there. Never throws: not kept only means it can't be quoted. */
export async function keepSaid(admin: SupabaseClient, whose: { phone: string; userId: string }, id: string, text: string): Promise<void> {
  if (!id || !text.trim()) return;
  try {
    const { error } = await admin.from("tensor_whatsapp_messages").upsert({ id, phone: whose.phone, user_id: whose.userId, text: text.trim().slice(0, QUOTED + 1) }, { onConflict: "id" });
    if (error) console.error("[Tensor WhatsApp] Keeping a message failed", error.message);
  } catch (error) {
    console.error("[Tensor WhatsApp] Keeping a message failed", error instanceof Error ? error.message : error);
  }
}

/** The start of the message they replied to; null when it is not known (a picture, or one from before these were kept). */
export async function repliedTo(admin: SupabaseClient, whose: { phone: string; userId: string }, id: string): Promise<string | null> {
  try {
    const { data, error } = await admin.from("tensor_whatsapp_messages").select("text").eq("id", id).eq("phone", whose.phone).eq("user_id", whose.userId).maybeSingle();
    if (error) console.error("[Tensor WhatsApp] Reading a replied message failed", error.message);
    return (data as { text: string } | null)?.text ?? null;
  } catch (error) {
    console.error("[Tensor WhatsApp] Reading a replied message failed", error instanceof Error ? error.message : error);
    return null;
  }
}

/** Forgets what was said there long ago. Never throws. */
export async function forgetOld(admin: SupabaseClient, phone: string): Promise<void> {
  try {
    const { error } = await admin.from("tensor_whatsapp_messages").delete().eq("phone", phone).lt("created_at", new Date(Date.now() - KEPT_MS).toISOString());
    if (error) console.error("[Tensor WhatsApp] Forgetting old messages failed", error.message);
  } catch (error) {
    console.error("[Tensor WhatsApp] Forgetting old messages failed", error instanceof Error ? error.message : error);
  }
}

/** Their words under the message they reply to. */
export function withQuote(said: string | null, words: string): string {
  if (!said) return words;
  const short = said.length > QUOTED ? `${said.slice(0, QUOTED).trimEnd()}…` : said;
  return `${short.split("\n").map((line) => `> ${line}`).join("\n")}\n\n${words}`;
}

/** For the model: what the quoted lines at the top of their message are, or that WhatsApp's could not be read. */
export function replyNote(text: string, lost: boolean): string {
  if (lost) return "\n\nThey sent this as a reply to one earlier message on WhatsApp, and which one could not be read. If what they mean is clear from the conversation, go on with that; if not, ask which message they mean. Never say that nothing came through.";
  return text.startsWith("> ")
    ? '\n\nTheir message is a reply to one earlier message in this conversation, yours or theirs: the lines starting with ">" at its top are the start of that message, and what is under them is what they say about it. "This" and "it" mean that message, not the latest one.'
    : "";
}

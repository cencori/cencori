import type { SupabaseClient } from "@supabase/supabase-js";

/*
 * Voice notes they send Tensor (database/brimble/9870_tensor_said_notes.sql). Their words, written
 * down on the way (…/audio/live), are the message itself: what Tensor reads, remembers and answers.
 * This keeps that it was said, not typed, so their apps show it as a voice note, and its audio, to
 * play again. The message goes first and the audio follows it, so sending waits for no upload.
 */

const TABLE = "tensor_said_notes";
const BUCKET = "tensor-voice" as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The longest their app records is four minutes; 16 kHz, 16-bit WAV. */
const MAX_SECONDS = 300;
export const SAID_MAX_BYTES = 10 * 1024 * 1024;

export type SaidNote = { id: string; seconds: number; wave: string };

const keyOf = (userId: string, id: string) => `${userId}/said/${id}.wav`;

/** The voice note a message says it is, as their app sent it, or null. */
export function readSaid(value: unknown): SaidNote | null {
  if (!value || typeof value !== "object") return null;
  const { id, seconds, wave } = value as Record<string, unknown>;
  if (typeof id !== "string" || !UUID.test(id)) return null;
  if (typeof seconds !== "number" || !(seconds > 0) || seconds > MAX_SECONDS) return null;
  if (typeof wave !== "string" || !/^\d{40}$/.test(wave)) return null;
  return { id: id.toLowerCase(), seconds: Math.round(seconds * 10) / 10, wave };
}

/** Kept with its message. False when it could not be: the message is then its words alone. */
export async function keepSaid(admin: SupabaseClient, input: { userId: string; chatId: string; messageId: string; note: SaidNote }): Promise<boolean> {
  const { note } = input;
  const { error } = await admin.from(TABLE).insert({ id: note.id, user_id: input.userId, chat_id: input.chatId, message_id: input.messageId, seconds: note.seconds, wave: note.wave });
  if (error) console.error("[Tensor Said Note] Keeping one failed", error.message);
  return !error;
}

/** A chat's, by the message each is. Best effort: a chat reads without them, as words. */
export async function saidIn(admin: SupabaseClient, chatId: string): Promise<Map<string, SaidNote>> {
  const { data } = await admin.from(TABLE).select("id, message_id, seconds, wave").eq("chat_id", chatId).order("created_at", { ascending: false }).limit(1000);
  return new Map(((data ?? []) as Array<SaidNote & { message_id: string }>).map(({ message_id, id, seconds, wave }) => [message_id, { id, seconds, wave }]));
}

/** Whether these bytes are a WAV recording. */
export function isWav(bytes: Uint8Array): boolean {
  const at = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  return bytes.byteLength > 44 && at(0) === "RIFF" && at(8) === "WAVE";
}

/** Its audio, kept once, for a note of theirs that was sent. */
export async function storeSaid(admin: SupabaseClient, userId: string, id: string, bytes: Uint8Array): Promise<"stored" | "missing"> {
  const { data, error } = await admin.from(TABLE).select("id, stored_at").eq("id", id).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  if (!data) return "missing";
  if ((data as { stored_at: string | null }).stored_at) return "stored";
  const { putFile } = await import("@/lib/storage/files");
  const kept = await putFile(BUCKET, keyOf(userId, id), bytes, "audio/wav");
  if (kept.error) throw new Error(String(kept.error));
  const { error: marking } = await admin.from(TABLE).update({ stored_at: new Date().toISOString() }).eq("id", id).eq("user_id", userId);
  if (marking) throw marking;
  return "stored";
}

/** The audio of one of theirs; null when there is none, or it is still on its way. */
export async function saidAudio(admin: SupabaseClient, userId: string, id: string): Promise<Response | null> {
  const { data, error } = await admin.from(TABLE).select("id").eq("id", id).eq("user_id", userId).not("stored_at", "is", null).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const { getFile } = await import("@/lib/storage/files");
  return getFile(BUCKET, keyOf(userId, id));
}

/** Read before a message or a chat of theirs is deleted: what to run after it, to delete the audio too. */
export async function forgetSaid(admin: SupabaseClient, userId: string, where: { messageId: string } | { chatId: string }): Promise<() => Promise<void>> {
  const [column, value] = "messageId" in where ? ["message_id", where.messageId] : ["chat_id", where.chatId];
  const { data } = await admin.from(TABLE).select("id").eq("user_id", userId).eq(column, value).limit(1000);
  const keys = ((data ?? []) as Array<{ id: string }>).map((one) => keyOf(userId, one.id));
  return async () => {
    if (!keys.length) return;
    const { removeFiles } = await import("@/lib/storage/files");
    await removeFiles(BUCKET, keys).catch((failure) => console.error("[Tensor Said Note] Deleting audio failed", failure instanceof Error ? failure.message : failure));
  };
}

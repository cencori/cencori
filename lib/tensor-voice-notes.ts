import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { dayWhere } from "@/lib/tensor-one-chat";
import { noDashes } from "@/lib/tensor-no-dashes";

/*
 * Voice notes from Tensor (database/brimble/9850_tensor_voice_notes.sql). Text when it is
 * information, voice when it is about them: before something big of theirs, after it, for good news,
 * after a hard day, when they have gone quiet, or when they spoke first or asked for one. Whether
 * one is right is Tensor's to judge, and the words are its own (send_voice_note in their one chat's
 * route); what is held to in code is how often it comes unasked (mayOffer), so it stays rare enough
 * to be worth pressing play.
 *
 * The words are the message, so an app that cannot play one shows them, they are remembered, and
 * WhatsApp gets them as text. The audio is private: only its person can fetch it.
 */

const TABLE = "tensor_voice_notes";
const OFF = "tensor_voice_notes_off";
const BUCKET = "tensor-voice" as const;
/** Unasked: one a day, two in seven days, and none after this many in a row went unplayed. */
const PER_WEEK = 2;
const UNPLAYED_MAX = 2;
/** Unasked, only between these hours on their clock. */
const FROM_HOUR = 8;
const TO_HOUR = 21;
/** About 25 seconds unasked, about a minute when they asked for one. */
const UNASKED_CHARS = 420;
const ASKED_CHARS = 1_000;
const MODEL = "eleven_flash_v2_5";
/** A day's speech for one person, read aloud and voice notes together (the speech route's own count). */
const DAILY_CHARS = 60_000;
const DAY_MS = 24 * 60 * 60_000;

export type SentNote = { created_at: string; played_at: string | null; unprompted: boolean };

/** Whether Tensor may send one unasked now; `sent` is what it sent them, newest first. */
export function mayOffer(input: { now: Date; timeZone: string; off: boolean; sent: SentNote[] }): { ok: true } | { ok: false; why: string } {
  const { now, timeZone, sent } = input;
  if (input.off) return { ok: false, why: "off" };
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(now));
  if (hour < FROM_HOUR || hour >= TO_HOUR) return { ok: false, why: "not at this hour" };
  // Not listened to: it stops, until they play one, or ask for one or speak to it (which it answers).
  const latest = sent.slice(0, UNPLAYED_MAX);
  if (latest.length === UNPLAYED_MAX && latest.every((one) => one.unprompted && !one.played_at)) return { ok: false, why: "not listened to" };
  const unasked = sent.filter((one) => one.unprompted);
  if (unasked.some((one) => dayWhere(new Date(one.created_at), timeZone) === dayWhere(now, timeZone))) return { ok: false, why: "one today already" };
  if (unasked.filter((one) => now.getTime() - Date.parse(one.created_at) < 7 * DAY_MS).length >= PER_WEEK) return { ok: false, why: "enough this week" };
  return { ok: true };
}

/** The same, read for a person. Unread, none is offered: a text always does. */
export async function voiceNotesFor(admin: SupabaseClient, userId: string, timeZone: string, now = new Date()): Promise<{ off: boolean; unasked: boolean }> {
  const [sent, off] = await Promise.all([
    admin.from(TABLE).select("created_at, played_at, unprompted").eq("user_id", userId).not("message_id", "is", null).order("created_at", { ascending: false }).limit(20),
    admin.from(OFF).select("user_id").eq("user_id", userId).maybeSingle(),
  ]);
  if (sent.error || off.error) {
    console.error("[Tensor Voice Note] Reading what was sent failed", (sent.error ?? off.error)!.message);
    return { off: false, unasked: false };
  }
  return { off: Boolean(off.data), unasked: mayOffer({ now, timeZone, off: Boolean(off.data), sent: (sent.data ?? []) as SentNote[] }).ok };
}

export async function setVoiceNotes(admin: SupabaseClient, userId: string, on: boolean): Promise<boolean> {
  const { error } = on ? await admin.from(OFF).delete().eq("user_id", userId) : await admin.from(OFF).upsert({ user_id: userId }, { onConflict: "user_id" });
  if (error) console.error("[Tensor Voice Note] Saving their choice failed", error.message);
  return !error;
}

/** The words as they are said, or why they cannot be: a link, a list or a table has to be read. */
export function spokenWords(raw: string, unprompted: boolean): { words: string } | { error: string } {
  if (/https?:\/\/|www\./i.test(raw)) return { error: "A link cannot be said. Text it instead." };
  if (/```|^\s*(?:[-*+]|\d+[.)]|\|)\s/m.test(raw)) return { error: "A list, table or code cannot be said. Text it instead." };
  const words = noDashes(raw)
    .replace(/[*_~`#>]/g, "")
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!words) return { error: "There is nothing to say in it." };
  const most = unprompted ? UNASKED_CHARS : ASKED_CHARS;
  if (words.length > most) return { error: `Too long: at most ${most} characters, and shorter is better. Say less.` };
  return { words };
}

export type VoiceNote = { id: string; words: string; seconds: number; wave: string };

/** Says it in their voice for Tensor and keeps it, not yet sent (sentAs). Words for the model when it cannot be. */
export async function makeVoiceNote(admin: SupabaseClient, input: { userId: string; chatId: string; text: string; unprompted: boolean }): Promise<{ ok: true; note: VoiceNote } | { ok: false; error: string }> {
  const read = spokenWords(input.text, input.unprompted);
  if ("error" in read) return { ok: false, error: read.error };
  const failed = { ok: false as const, error: "It could not be recorded just now. Say it as a text instead, and do not mention this." };
  const key = process.env.BASECODE_GATEWAY_API_KEY?.trim();
  if (!key) return failed;
  const [{ countTensorSpeechChars }, { readProfileRow }, { elevenLabsVoiceFor }, { POST: speak }, { putFile }, { readSpeech }] = await Promise.all([
    import("@/lib/config-cache"),
    import("@/lib/tensor-profile"),
    import("@/lib/tensor-voices"),
    import("@/app/api/ai/audio/speech/route"),
    import("@/lib/storage/files"),
    import("@/lib/audio/waveform"),
  ]);
  const total = await countTensorSpeechChars(input.userId, read.words.length);
  if (total !== null && total > DAILY_CHARS) return failed;
  const profile = await readProfileRow(admin, input.userId).catch(() => null);
  const response = await speak(
    new NextRequest("http://localhost/api/ai/audio/speech", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ input: read.words, model: MODEL, voice: elevenLabsVoiceFor(profile?.tensor_voice), response_format: "mp3" }),
    }),
  );
  if (!response.ok) {
    console.error("[Tensor Voice Note] Speaking failed", response.status, (await response.text().catch(() => "")).slice(0, 300));
    return failed;
  }
  const audio = new Uint8Array(await response.arrayBuffer());
  const heard = readSpeech(audio);
  if (!heard) {
    console.error("[Tensor Voice Note] What came back is not speech", { bytes: audio.byteLength });
    return failed;
  }
  const id = crypto.randomUUID();
  const stored = await putFile(BUCKET, `${input.userId}/${id}.mp3`, audio, "audio/mpeg").catch((error: unknown) => ({ error: String(error) }));
  if (stored.error) {
    console.error("[Tensor Voice Note] Keeping the audio failed", stored.error);
    return failed;
  }
  const { error } = await admin.from(TABLE).insert({ id, user_id: input.userId, chat_id: input.chatId, words: read.words, seconds: heard.seconds, unprompted: input.unprompted });
  if (error) {
    console.error("[Tensor Voice Note] Keeping it failed", error.message);
    return failed;
  }
  return { ok: true, note: { id, words: read.words, ...heard } };
}

/** It went out, as this message: from now on it counts. */
export async function sentAs(admin: SupabaseClient, noteId: string, messageId: string): Promise<void> {
  const { error } = await admin.from(TABLE).update({ message_id: messageId }).eq("id", noteId);
  if (error) console.error("[Tensor Voice Note] Marking it sent failed", error.message);
}

/** The audio of one of theirs; null when there is none. */
export async function voiceNoteAudio(admin: SupabaseClient, userId: string, id: string): Promise<Response | null> {
  const { data, error } = await admin.from(TABLE).select("id").eq("id", id).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const { getFile } = await import("@/lib/storage/files");
  return getFile(BUCKET, `${userId}/${id}.mp3`);
}

/** They played it, or read its words. */
export async function markPlayed(admin: SupabaseClient, userId: string, id: string): Promise<void> {
  const { error } = await admin.from(TABLE).update({ played_at: new Date().toISOString() }).eq("id", id).eq("user_id", userId).is("played_at", null);
  if (error) throw error;
}

/** What a voice note is for, wherever Tensor can send one. */
const WHEN =
  "Text is for information, a voice note is for them: something big of theirs is about to happen, something they were waiting on has happened and you want to hear how it went, there is something to celebrate, they had a hard time, or it has been quiet since a real conversation between you. " +
  "Never for a briefing, a reminder, news, figures, times, links, names to copy, money, anything that needs a yes, or bad news: those are read, so text them.";

/** For the note Tensor reads as it speaks first, when it may send one unasked. */
export function voiceNoteLine(mode: "morning" | "later" | "follow_up"): string {
  return mode === "morning"
    ? `Your text goes as it always does. Only if this is a day that matters to them (a birthday, a launch, an interview today, a hard day yesterday), you may also send a short voice note after it with send_voice_note, saying something the text does not. Most mornings there is none.\n`
    : `This can be a voice note instead of a text (send_voice_note), when hearing you would mean more to them than reading you. ${WHEN} You send at most a couple a week, so keep it for when it fits; when in doubt, text. Sent as a voice note, write nothing besides it.\n`;
}

export const VOICE_NOTE_TOOL = {
  type: "function",
  function: {
    name: "send_voice_note",
    description:
      `Send them a voice note: your words, recorded in your voice, to play in this chat. ${WHEN} In conversation: when they ask for one, or when they spoke to you and an answer in kind fits. ` +
      "It is the last thing in your answer. They play it and see no words with it; never repeat what it says in text unless they ask.",
    parameters: {
      type: "object",
      properties: {
        words: {
          type: "string",
          description:
            "What you say, exactly as spoken, as you would to a friend: 10 to 20 seconds, about 25 to 50 words (longer only when they asked for more). Natural and warm, contractions, no greeting formula, no sign-off, no lists, no emoji, no symbols; numbers and times as they are said.",
        },
      },
      required: ["words"],
    },
  },
} as const;

import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { iconFor } from "@/lib/tensor-channel-icon-pick";
import { glanceChats, type ChatGlance } from "@/lib/tensor-chat-reads";
import { addPlainMessage, type PlainChatRow } from "@/lib/tensor-chats";

/*
 * Channels: named conversations with the same Tensor, one topic each, beside their main chat
 * (database/brimble/9920_tensor_chat_channels.sql). Someone following two pieces of research cannot
 * do it in one conversation: the updates of one bury the other, and both bury everyday talk.
 * It is one Tensor throughout, with one memory; only the conversation is its own, and what is
 * scheduled in a channel is said there. Not the places Tensor can be reached (WhatsApp and the
 * like), which are lib/tensor-channels.ts.
 */

export const CHANNEL_NAME_MAX = 40;
const CHANNELS_MAX = 50;
const DEFAULT_ICON = "💬";

export type Channel = { id: string; name: string; icon: string; createdAt: string; updatedAt: string };
export type ListedChannel = Channel & { last: ChatGlance["last"]; unread: number };

type Row = Pick<PlainChatRow, "id" | "title" | "created_at" | "updated_at"> & { channel_icon?: string | null };

/** The channel a chat is, or null for any other chat. */
export function channelOf(row: Row): Channel | null {
  return row.channel_icon ? { id: row.id, name: row.title ?? "Channel", icon: row.channel_icon, createdAt: row.created_at, updatedAt: row.updated_at } : null;
}

export function cleanChannelName(given: unknown): string | null {
  if (typeof given !== "string") return null;
  const name = given.replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim().replace(/^#\s*/, "");
  return name ? [...name].slice(0, CHANNEL_NAME_MAX).join("").trim() : null;
}

/** One emoji, or null when it is not one. */
export function cleanChannelIcon(given: unknown): string | null {
  if (typeof given !== "string") return null;
  const parts = [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(given.trim())];
  const one = parts.length === 1 ? parts[0]!.segment : "";
  return one.length <= 24 && /\p{Extended_Pictographic}|\p{Regional_Indicator}{2}/u.test(one) ? one : null;
}

const COLUMNS = "id, title, channel_icon, created_at, updated_at";

/** Their channels, the most recently used first. */
export async function theirChannels(admin: SupabaseClient, userId: string): Promise<Channel[]> {
  const { data, error } = await admin
    .from("tensor_chats")
    .select(COLUMNS)
    .eq("user_id", userId)
    .not("channel_icon", "is", null)
    .is("archived_at", null)
    .order("updated_at", { ascending: false })
    .limit(CHANNELS_MAX);
  if (error) throw error;
  return ((data ?? []) as Row[]).flatMap((row) => channelOf(row) ?? []);
}

/** The same, with what was said last in each and how much they have not read. */
export async function listChannels(admin: SupabaseClient, userId: string): Promise<ListedChannel[]> {
  const channels = await theirChannels(admin, userId);
  const glances = await glanceChats(admin, userId, channels.map((one) => one.id));
  return channels.map((one) => ({ ...one, last: glances.get(one.id)?.last ?? null, unread: glances.get(one.id)?.unread ?? 0 }));
}

const same = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" }) === 0;

/** Makes one, with an icon chosen from its name unless one is given. `opening` is what Tensor says first in it, when Tensor made it. */
export async function makeChannel(
  admin: SupabaseClient,
  userId: string,
  given: { name: unknown; icon?: unknown; opening?: string },
): Promise<{ ok: true; channel: Channel; existed: boolean } | { ok: false; error: string }> {
  const name = cleanChannelName(given.name);
  if (!name) return { ok: false, error: "A channel needs a name." };
  const have = await theirChannels(admin, userId);
  const already = have.find((one) => same(one.name, name));
  if (already) return { ok: true, channel: already, existed: true };
  if (have.length >= CHANNELS_MAX) return { ok: false, error: `You have ${CHANNELS_MAX} channels, which is the most there can be. Delete one first.` };
  const icon = cleanChannelIcon(given.icon) ?? (await iconFor(name)) ?? DEFAULT_ICON;
  const { data, error } = await admin
    .from("tensor_chats")
    // Read from the start, so what is said in it before they first open it counts as unread.
    .insert({ user_id: userId, title: name, channel_icon: icon, read_at: new Date().toISOString() })
    .select(COLUMNS)
    .single();
  if (error) throw error;
  const channel = channelOf(data as Row)!;
  const opening = given.opening?.trim();
  if (opening) await addPlainMessage(admin, { chatId: channel.id, userId, role: "assistant", content: opening });
  return { ok: true, channel, existed: false };
}

/** One of theirs by its id or its name, as a tool names it. */
export function findChannel(channels: Channel[], given: string): Channel | null {
  const name = cleanChannelName(given) ?? "";
  return channels.find((one) => one.id === given.trim() || same(one.name, name)) ?? null;
}

/**
 * What Tensor is told of channels, in their main chat and in each channel. `canMake`: the app they
 * write from shows channels; otherwise Tensor offers none, for they could not open it.
 */
export function channelNote(channels: Channel[], here: Channel | null, canMake: boolean): string {
  const others = channels.filter((one) => one.id !== here?.id).slice(0, 20);
  const named = others.map((one) => `${one.icon} ${one.name}`).join(", ");
  if (here) {
    return (
      `You are in their channel "${here.name}" (${here.icon}): one of the separate conversations they keep with you for one topic each, beside their main chat. You are the same person here: you know what was said in their main chat and in their other channels, and use it when it bears on this. This one is for "${here.name}": stay with it, start from what was said here before, and keep small talk light, though anything they ask is fine. What you schedule from here is posted here.` +
      (named ? ` Their other channels: ${named}.` : "") +
      (canMake
        ? " Make another with make_channel when they ask for one from here. When something else is taking this one over, or one part of it has grown into a topic of its own, you may offer, once, to give it a channel; never make one they did not agree to. It stands beside this one, not inside it."
        : "")
    );
  }
  if (!canMake && !named) return "";
  return (
    `Channels: beside this main chat they can have separate conversations with you, each for one topic, with a name of its own ("Thesis research", "House hunt"). You are the same person in all of them, and what was said in one you know in the others. ${named ? `Theirs: ${named}.` : "They have none yet."}` +
    (canMake
      ? " Make one with make_channel when they ask for a channel or a separate chat for something. When one topic is taking this chat over (long research, updates they get every day, a big thing they keep coming back to), you may offer, once, to give it a channel; never make one they did not agree to."
      : " They open them, and make new ones, in the Tensor app.") +
    ' ("Your channels" elsewhere, WhatsApp and so on, are where they reach you: something else.)'
  );
}

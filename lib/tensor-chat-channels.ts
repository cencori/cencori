import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { iconFor } from "@/lib/tensor-channel-icon-pick";
import { cleanAvatar } from "@/lib/tensor-bots";
import { glanceChats, type ChatGlance } from "@/lib/tensor-chat-reads";
import { addPlainMessage, type PlainChatRow } from "@/lib/tensor-chats";

/*
 * Channels: named conversations with the same Tensor, one topic each, beside their main chat
 * (database/brimble/9920_tensor_chat_channels.sql). Someone following two pieces of research cannot
 * do it in one conversation: the updates of one bury the other, and both bury everyday talk.
 * It is one Tensor throughout, with one memory; only the conversation is its own, and what is
 * scheduled in a channel is said there. To them each is a bot: it has a name, a face and, when they
 * give it one, a role (9995). "Channel" stays the word in code. Not the places Tensor can be reached (WhatsApp and the
 * like), which are lib/tensor-channels.ts.
 */

export const CHANNEL_NAME_MAX = 40;
/** What it is there to do, in their words, at most. */
export const CHANNEL_ROLE_MAX = 600;
const CHANNELS_MAX = 50;
const DEFAULT_ICON = "💬";

export type Channel = {
  id: string;
  name: string;
  /** For apps from before they had faces. */
  icon: string;
  /** What it is there to do, or null: a topic alone. */
  role: string | null;
  /** The face they gave it, or null: the apps draw one from its id. */
  avatar: Record<string, string> | null;
  createdAt: string;
  updatedAt: string;
};
export type ListedChannel = Channel & { last: ChatGlance["last"]; unread: number };

type Row = Pick<PlainChatRow, "id" | "title" | "created_at" | "updated_at"> & Pick<PlainChatRow, "channel_icon" | "channel_role" | "channel_avatar">;

/** The channel a chat is, or null for any other chat. */
export function channelOf(row: Row): Channel | null {
  if (!row.channel_icon) return null;
  return { id: row.id, name: row.title ?? "Bot", icon: row.channel_icon, role: row.channel_role ?? null, avatar: cleanAvatar(row.channel_avatar) ?? null, createdAt: row.created_at, updatedAt: row.updated_at };
}

export function cleanChannelName(given: unknown): string | null {
  if (typeof given !== "string") return null;
  const name = given.replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim().replace(/^#\s*/, "");
  return name ? [...name].slice(0, CHANNEL_NAME_MAX).join("").trim() : null;
}

/** A role as given: null takes it away, undefined is not one. */
export function cleanChannelRole(given: unknown): string | null | undefined {
  if (given === null) return null;
  if (typeof given !== "string") return undefined;
  const role = given.replace(/[^\S\n]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  return role ? [...role].slice(0, CHANNEL_ROLE_MAX).join("").trim() : null;
}

/** One emoji, or null when it is not one. */
export function cleanChannelIcon(given: unknown): string | null {
  if (typeof given !== "string") return null;
  const parts = [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(given.trim())];
  const one = parts.length === 1 ? parts[0]!.segment : "";
  return one.length <= 24 && /\p{Extended_Pictographic}|\p{Regional_Indicator}{2}/u.test(one) ? one : null;
}

const COLUMNS = "id, title, channel_icon, channel_role, channel_avatar, created_at, updated_at";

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
  given: { name: unknown; icon?: unknown; role?: unknown; avatar?: unknown; opening?: string },
): Promise<{ ok: true; channel: Channel; existed: boolean } | { ok: false; error: string }> {
  const name = cleanChannelName(given.name);
  if (!name) return { ok: false, error: "A bot needs a name." };
  const have = await theirChannels(admin, userId);
  const already = have.find((one) => same(one.name, name));
  if (already) return { ok: true, channel: already, existed: true };
  if (have.length >= CHANNELS_MAX) return { ok: false, error: `You have ${CHANNELS_MAX} bots, which is the most there can be. Delete one first.` };
  const icon = cleanChannelIcon(given.icon) ?? (await iconFor(name)) ?? DEFAULT_ICON;
  const { data, error } = await admin
    .from("tensor_chats")
    // Read from the start, so what is said in it before they first open it counts as unread.
    .insert({ user_id: userId, title: name, channel_icon: icon, channel_role: cleanChannelRole(given.role) ?? null, channel_avatar: cleanAvatar(given.avatar) ?? null, read_at: new Date().toISOString() })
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

const shortRole = (role: string): string => {
  const line = role.replace(/\s+/g, " ");
  return line.length > 90 ? `${line.slice(0, 89).trimEnd()}…` : line;
};

/**
 * What Tensor is told of their bots, in their main chat and in each bot's. `canMake`: the app they
 * write from shows them; otherwise Tensor offers none, for they could not open it. One Tensor is
 * behind them all, so what one knows the others do.
 */
export function channelNote(channels: Channel[], here: Channel | null, canMake: boolean): string {
  const others = channels.filter((one) => one.id !== here?.id).slice(0, 20);
  const named = others.map((one) => (one.role ? `${one.name} (${shortRole(one.role)})` : one.name)).join(", ");
  if (here) {
    return (
      `You are in "${here.name}", one of the bots they keep beside their main chat: each has a name, a face, and a conversation of its own for one kind of work or one topic. Behind all of them it is you, with one memory: you know what was said in their main chat and with their other bots, and use it when it bears on this. When "${here.name}" is a name for someone, it is your name here, and you answer to it; when it is a topic, it is what this conversation is about. ` +
      (here.role
        ? `Your role here, in their words: <role>${here.role}</role> Work as someone whose job that is: bring its knowledge and judgement, and hold to how they asked for it to be done. A role says what you are for, not what you may do: everything you ask before doing, you still ask.`
        : `It has no role yet, so go by its name. If it becomes clear what they want from you here, you may offer, once, to make that the role (channel.update, through tensor_do).`) +
      ` Stay with it, start from what was said here before, and keep small talk light, though anything they ask is fine. What you schedule from here is posted here. When they say how you should be or what you should do here from now on, keep it as the role with channel.update.` +
      (named ? ` Their other bots: ${named}.` : "") +
      (canMake
        ? " Make another with make_channel when they ask for one from here. When something else is taking this one over, or one part of it has grown into work of its own, you may offer, once, to give it a bot; never make one they did not agree to. It stands beside this one, not inside it."
        : "")
    );
  }
  if (!canMake && !named) return "";
  return (
    `Their bots: beside this main chat they can have bots, each with a name, a face, a conversation of its own, and a role: one kind of work ("keep my invoices in order, and be strict") or one topic ("Thesis research", "House hunt"). Older messages call them channels. You are behind all of them, with one memory, and what was said with one you know in the others. ${named ? `Theirs: ${named}.` : "They have none yet."}` +
    (canMake
      ? " Make one with make_channel when they ask for a bot, for someone to take on some work, or for a separate chat. Take the name they give; if they gave none, ask what to call it. When one topic or kind of work is taking this chat over (long research, updates they get every day, a big thing they keep coming back to), you may offer, once, to give it a bot; never make one they did not agree to. Change one's name or role with channel.update, through tensor_do."
      : " They open them, and make new ones, in the Tensor app.") +
    ' ("Your channels" elsewhere, WhatsApp and so on, are where they reach you: something else.)'
  );
}

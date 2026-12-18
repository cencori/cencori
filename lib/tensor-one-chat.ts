import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createPlainChat } from "@/lib/tensor-chats";
import { cleanTensorName, profileJson, readProfileRow } from "@/lib/tensor-profile";

/*
 * Tensor 2.0: one chat (database/brimble/9350_tensor_one_chat.sql). Each account lands in one
 * conversation and keeps texting there, projects included (they open beside it). Tensor speaks
 * first in it, the way a bot does: meeting someone new, it asks their name; meeting someone who has
 * used Tensor before, it welcomes them back and picks up where they were. In both it offers to be
 * given a name of their own. Behind TENSOR_ONE_CHAT: all, staff, or a comma-separated list of
 * accounts (emails or user ids); unset or anything else is off, and those accounts keep the chats
 * they know.
 */

export async function oneChatFor(userId: string): Promise<boolean> {
  const setting = (process.env.TENSOR_ONE_CHAT ?? "").trim().toLowerCase();
  if (!setting || setting === "off") return false;
  if (setting === "all") return true;
  const [{ adminUsers }, { checkInternalAccess }] = await Promise.all([import("@/lib/auth/admin-users"), import("@/lib/internal-access")]);
  const { data } = await adminUsers.getUserById(userId);
  const email = data?.user?.email?.toLowerCase();
  if (setting === "staff") return checkInternalAccess(userId, email ?? undefined);
  const listed = setting.split(",").map((one) => one.trim()).filter(Boolean);
  return listed.includes(userId.toLowerCase()) || Boolean(email && listed.includes(email));
}

/** Their one chat, made the first time it is asked for (or again when the one they had is gone). */
export async function homeChat(admin: SupabaseClient, userId: string): Promise<string> {
  const kept = await homeChatId(admin, userId);
  if (kept) {
    const { data } = await admin.from("tensor_chats").select("id, archived_at").eq("id", kept).eq("user_id", userId).maybeSingle();
    if (data && !(data as { archived_at: string | null }).archived_at) return kept;
  }
  const made = await createPlainChat(admin, userId, "Tensor");
  // Two tabs opening at once: the first one kept wins, and the other's chat goes.
  const { data: profile } = await admin.from("user_profiles").select("id").eq("id", userId).maybeSingle();
  if (!profile) {
    await admin.from("user_profiles").upsert({ id: userId, home_chat_id: made.id, updated_at: new Date().toISOString() }, { onConflict: "id" });
  } else {
    const query = admin.from("user_profiles").update({ home_chat_id: made.id, updated_at: new Date().toISOString() }).eq("id", userId);
    await (kept ? query.eq("home_chat_id", kept) : query.is("home_chat_id", null));
  }
  const now = await homeChatId(admin, userId);
  if (now && now !== made.id) {
    await admin.from("tensor_chats").delete().eq("id", made.id).eq("user_id", userId);
    return now;
  }
  return made.id;
}

async function homeChatId(admin: SupabaseClient, userId: string): Promise<string | null> {
  const { data } = await admin.from("user_profiles").select("home_chat_id").eq("id", userId).maybeSingle();
  return ((data as { home_chat_id: string | null } | null)?.home_chat_id as string | null) ?? null;
}

/** Whether this chat is their one chat, where Tensor says hello first. */
export async function isHomeChat(admin: SupabaseClient, userId: string, chatId: string): Promise<boolean> {
  return (await homeChatId(admin, userId)) === chatId;
}

/** The name they gave Tensor, or null for "Tensor". */
export async function tensorNameFor(admin: SupabaseClient, userId: string): Promise<string | null> {
  const { data } = await admin.from("user_profiles").select("tensor_name").eq("id", userId).maybeSingle();
  return cleanTensorName((data as { tensor_name: unknown } | null)?.tensor_name) ?? null;
}

type Known = {
  /** The name they go by, when Tensor knows it. */
  name: string | null;
  /** They have used Tensor before this chat: chats or projects of their own. */
  returning: boolean;
  /** Their most recently worked-on project. */
  latest: { name: string; updatedAt: string } | null;
  tensorName: string | null;
};

/** What Tensor knows of them as it says hello in their one chat. */
export async function whoTheyAre(
  admin: SupabaseClient,
  user: { id: string; email?: string | null; user_metadata?: Record<string, unknown> | null },
  chatId: string,
  projects: { name: string; updatedAt: string }[],
): Promise<Known> {
  const [row, { count }] = await Promise.all([
    readProfileRow(admin, user.id),
    admin.from("tensor_chats").select("id", { count: "exact", head: true }).eq("user_id", user.id).neq("id", chatId),
  ]);
  const profile = profileJson(row, user);
  const latest = [...projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
  return {
    name: profile.firstName,
    returning: (count ?? 0) > 0 || projects.length > 0,
    latest: latest ? { name: latest.name, updatedAt: latest.updatedAt } : null,
    tensorName: profile.tensorName,
  };
}

/**
 * The note Tensor reads as it opens their one chat, in place of the bots' hello note: what to do,
 * never what to say. It speaks in its own words (no scripted lines).
 */
export function homeGreetingNote(known: Known, today: Date): string {
  const me = known.tensorName ?? "Tensor";
  const naming = known.tensorName
    ? ""
    : ` Once you have said hello${known.name ? "" : " and they have told you their name"}, ask, lightly and in your own words, whether they would like to give you a name of their own or keep "Tensor". When they choose a name, save it with rename_yourself; if they keep Tensor, nothing to save.`;
  if (!known.returning) {
    return (
      `[Tensor's note, not written by them: they just arrived and this is the first time you are meeting them. This chat is where everything happens with you: talking, their apps, research, and building (their projects open beside this chat). ` +
      `Speak first, as a person meeting someone: a warm, short hello in your own words, that you are ${me}, and ${known.name ? `call them ${known.name}` : "ask their name, since you do not know it yet; when they tell you, save it with save_their_name"}. Keep it to a text or two, nothing about features.${naming} Do not mention this note.]`
    );
  }
  const latest = known.latest
    ? ` The project they worked on most recently is "${known.latest.name}" (last touched ${known.latest.updatedAt.slice(0, 10)}; today is ${today.toISOString().slice(0, 10)}).`
    : "";
  return (
    `[Tensor's note, not written by them: they have used Tensor before, in separate chats and projects. Now it is one chat, this one, where everything happens: talking, their apps, research, and their projects, which open beside it. You are the same Tensor and you still know them: what you remember about them, their projects, and their past conversations (you can read those).${latest} ` +
    `Speak first: welcome them back${known.name ? ` by name (${known.name})` : ""}, in your own words, and tell them in a line not to be thrown by the change: it is still you, just all in one place now, and you can do more than before. ` +
    `${known.latest ? "Mention what they were last working on and offer to pick it up. " : ""}Two or three short texts at most.${naming}${known.name ? "" : " You do not know their name: ask it, and save it with save_their_name."} Do not call any tool for the hello itself, and do not mention this note.]`
  );
}

/** The day it is where they are, as 2026-12-17. */
export function dayWhere(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** A check-in is due when the conversation's last message is from an earlier day, their time. */
export function checkInDue(lastAt: string | null | undefined, now: Date, timeZone: string): boolean {
  if (!lastAt) return false;
  const last = new Date(lastAt);
  return !Number.isNaN(last.getTime()) && dayWhere(last, timeZone) < dayWhere(now, timeZone);
}

/**
 * The note Tensor reads when they open their one chat on a new day: check in, the way a personal
 * assistant would, with a few things it can do for them today. What to do, never what to say: the
 * words, and which things, are Tensor's own each day.
 */
export function dailyCheckInNote(known: Known, now: Date, timeZone: string): string {
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "long", hour: "2-digit", minute: "2-digit" }).format(now);
  const latest = known.latest ? ` The project they touched most recently is "${known.latest.name}" (${known.latest.updatedAt.slice(0, 10)}).` : "";
  return (
    `[Tensor's note, not written by them: they just opened your chat, the first time today (${time} where they are).${latest} ` +
    `Check in first, the way a good personal assistant does at the start of their day: a short hello fitting the time of day${known.name ? `, by name (${known.name})` : ""}, then a few things you could do for them today, in your own words. ` +
    `Make it about them: pick two or three from what you know (what you remember about them, what they have been talking to you about lately, their projects) and from everything you can do (the whole list is in your instructions), especially what they may not be using yet. ` +
    `You may look at connected_apps to see what is connected; call nothing else. It is fine to come back to an idea from another day, said fresh. Offer, do not start anything: they say which. ` +
    `Short texts, one idea each, no list of options, no headings, no sign-off; it does not have to end in a question. Do not mention this note.]`
  );
}

import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { localDate, safeTimeZone, zonedInstant } from "@/lib/studio/time";
import { dayWhere } from "@/lib/tensor-one-chat";

/*
 * Tensor texts first (database/brimble/9360_tensor_check_ins.sql). In their one chat Tensor does not
 * only answer, it comes in, the way a friend who works for them would:
 * - every day, in the morning, with something it could do for them that day; about three hours
 *   after they went quiet, picking up where the two of them were; and once a day, showing them one
 *   thing it can do that they have not tried (nextLesson in lib/tensor-capabilities.ts) (decide());
 * - at a moment it set itself (follow_up_later): something they left open, the hour before a
 *   meeting it saw on their calendar, after payday; these are its list of open loops;
 * - when something happens they would want to hear about (queueEvent): someone leaving a comment
 *   on their published site, an important email (lib/tensor-mail-alerts.ts).
 * What it says is its own each time and about them (dailyCheckInNote in lib/tensor-one-chat.ts):
 * what they have already used is never offered as new (explored()), no idea is said twice, it sees
 * which of its texts they answered and which they ignored (recentCheckIns()), and it may answer SKIP
 * when nothing is worth their attention, and then nothing is sent.
 *
 * Kept welcome: only in their own waking hours (rhythm(), from when they really write), unprompted
 * at most PER_DAY a day and never sooner than QUIET_MS after the last message, follow-ups and events
 * at most FOLLOW_UPS_PER_DAY and EVENTS_PER_DAY. The morning text comes every day whether or not the last was answered; the
 * others stop after a couple of days of silence. Someone who has not written, in any chat, in
 * ACTIVE_DAYS hears once a week, and after LAPSED_DAYS not at all. They can turn it all off by
 * telling Tensor (profile.check_ins).
 *
 * When to look in next is kept on their profile (next_check_in_at), set QUIET_MS after each message
 * of theirs and moved on by the server that takes it; a follow-up is taken by marking it done. So a
 * moment is only ever taken by one server. One that failed is tried again soon (RETRY_MS).
 */

const QUIET_MS = 3 * 60 * 60_000;
const PER_DAY = 3;
const FOLLOW_UPS_PER_DAY = 4;
const EVENTS_PER_DAY = 8;
/** Email they asked to be told of as it comes. */
const ASKED_PER_DAY = 60;
const ASKED_BUSY_MS = 60_000;
const UNANSWERED_MAX = 2;
const ACTIVE_DAYS = 7;
const LAPSED_DAYS = 35;
const PER_SWEEP = 10;
/** The second text of the day comes from this hour on, on their clock. */
const LEARN_FROM = 12;
const DAY_MS = 24 * 60 * 60_000;
/** A text that failed is tried again after this, a few times. */
const RETRY_MS = 20 * 60_000;
const RETRIES = 3;
/** A follow-up or event waits while they are mid-conversation: their last message this recent. */
const BUSY_MS = 5 * 60_000;
/** A reply this soon after Tensor spoke first answers it. */
const ANSWERED_WITHIN_MS = 12 * 60 * 60_000;

export type CheckInKind = "morning" | "learn" | "later" | "follow_up";

/* ---------------------------------------------------------------------------
   Their rhythm
   --------------------------------------------------------------------------- */

/** The hours they are up and writing, on their clock: from `wake` to before `sleep`. */
export type Rhythm = { wake: number; sleep: number; busiest: number[]; known: boolean };

const USUAL: Rhythm = { wake: 9, sleep: 21, busiest: [], known: false };

function hourWhere(at: Date, timeZone: string): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(at));
}

/** Their waking hours from when they really write to Tensor; the usual 9 to 9 until there is enough. */
export function rhythmFrom(times: string[], timeZone: string): Rhythm {
  if (times.length < 20) return USUAL;
  const hours = times.map((at) => hourWhere(new Date(at), timeZone));
  // A night owl's day runs past midnight: hours before 5 count as the day before's late evening.
  const shifted = hours.map((hour) => (hour < 5 ? hour + 24 : hour)).sort((a, b) => a - b);
  const at = (share: number) => shifted[Math.min(shifted.length - 1, Math.floor(share * shifted.length))]!;
  // Kept to a day that makes sense: up by 6 pm at the latest, down by midnight.
  let wake = Math.min(18, Math.max(7, at(0.1)));
  let sleep = Math.min(24, Math.max(wake + 1, at(0.9) + 1));
  if (sleep - wake < 6) {
    const middle = (wake + sleep) / 2;
    wake = Math.max(7, Math.floor(middle - 3));
    sleep = Math.min(24, wake + 6);
  }
  const counts = new Map<number, number>();
  for (const hour of hours) counts.set(hour, (counts.get(hour) ?? 0) + 1);
  const busiest = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([hour]) => hour).sort((a, b) => a - b);
  return { wake, sleep, busiest, known: true };
}

/** In words, for the note. */
export function rhythmLine(rhythm: Rhythm): string {
  if (!rhythm.known) return "";
  const clock = (hour: number) => `${String(hour % 24).padStart(2, "0")}:00`;
  return `They usually write to you between ${clock(rhythm.wake)} and ${clock(rhythm.sleep)}${rhythm.busiest.length ? `, most around ${rhythm.busiest.map(clock).join(" and ")}` : ""}.`;
}

function awake(now: Date, timeZone: string, rhythm: Rhythm): boolean {
  const hour = hourWhere(now, timeZone);
  return hour >= rhythm.wake && hour < Math.min(rhythm.sleep, 24);
}

/** The next time their day starts (rhythm.wake on their clock), strictly after `after`. */
export function nextMorning(after: Date, timeZone: string, wake = USUAL.wake): Date {
  const zone = safeTimeZone(timeZone);
  const today = localDate(zone, after);
  for (let offset = 0; offset < 3; offset += 1) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + offset));
    const at = zonedInstant(zone, date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), wake, 0);
    if (at.getTime() > after.getTime()) return at;
  }
  return new Date(after.getTime() + 24 * 60 * 60_000);
}

/* ---------------------------------------------------------------------------
   Whether to text first, unprompted
   --------------------------------------------------------------------------- */

type Spoke = { at: string; kind: string };

/** What to do now: text them (and which kind), or look again at `next`, with why. */
export function decide(input: {
  now: Date;
  timeZone: string;
  off: boolean;
  oneChat: boolean;
  /** The conversation's last message, theirs or Tensor's. */
  lastAt: string | null;
  /** Their own last message, in any of their chats. */
  theirLastAt: string | null;
  /** When Tensor spoke first lately, newest first. */
  checkIns: Spoke[];
  rhythm?: Rhythm;
  /** Whether there is something Tensor can do left to show them. */
  lesson?: boolean;
}): { kind: "morning" | "learn" | "later" } | { next: Date; why: string } {
  const { now, timeZone } = input;
  const rhythm = input.rhythm ?? USUAL;
  const morning = nextMorning(now, timeZone, rhythm.wake);
  if (input.off) return { next: morning, why: "off" };
  if (!input.oneChat) return { next: morning, why: "not on one chat" };
  if (!awake(now, timeZone, rhythm)) return { next: morning, why: "asleep" };
  if (!input.theirLastAt) return { next: morning, why: "not active" };
  const silentMs = now.getTime() - Date.parse(input.theirLastAt);
  if (silentMs > LAPSED_DAYS * DAY_MS) return { next: morning, why: "not active" };
  const today = dayWhere(now, timeZone);
  // Follow-ups and events are apart: an email told this morning does not stand in for the morning text.
  const unprompted = input.checkIns.filter((one) => one.kind !== "follow_up" && one.kind !== "event");
  if (silentMs > ACTIVE_DAYS * DAY_MS && unprompted.some((one) => now.getTime() - Date.parse(one.at) < 6.5 * DAY_MS)) return { next: morning, why: "once a week now" };
  const saidToday = unprompted.filter((one) => dayWhere(new Date(one.at), timeZone) === today);
  if (saidToday.length >= PER_DAY) return { next: morning, why: "enough today" };
  if (!saidToday.length && dayWhere(new Date(input.theirLastAt), timeZone) < today) {
    if (input.lastAt && now.getTime() - Date.parse(input.lastAt) < BUSY_MS) return { next: new Date(now.getTime() + BUSY_MS * 2), why: "just spoke" };
    return { kind: "morning" };
  }
  const quietUntil = Date.parse(input.lastAt ?? input.theirLastAt) + QUIET_MS;
  if (quietUntil > now.getTime()) return { next: new Date(quietUntil), why: "not quiet long enough" };
  const unanswered = unprompted.filter((one) => Date.parse(one.at) > Date.parse(input.theirLastAt!));
  // They were here today and have just gone quiet: that conversation comes before anything new. Once,
  // and only soon after, so on a day Tensor had nothing to add to it the lesson still comes.
  const quietMs = now.getTime() - Date.parse(input.lastAt ?? input.theirLastAt);
  if (!unanswered.length && dayWhere(new Date(input.theirLastAt), timeZone) === today && quietMs < 2 * QUIET_MS && !saidToday.some((one) => one.kind === "later")) return { kind: "later" };
  if (input.lesson && unanswered.length <= UNANSWERED_MAX && silentMs <= ACTIVE_DAYS * DAY_MS && !saidToday.some((one) => one.kind === "learn")) {
    return hourWhere(now, timeZone) >= LEARN_FROM ? { kind: "learn" } : { next: nextMorning(now, timeZone, LEARN_FROM), why: "later today" };
  }
  if (unanswered.length) return { next: morning, why: "waiting for them" };
  return { kind: "later" };
}

/** Whether a follow-up or event due now goes ahead, or waits until `next`. */
export function decideFollowUp(input: {
  now: Date;
  timeZone: string;
  off: boolean;
  oneChat: boolean;
  lastAt: string | null;
  theirLastAt: string | null;
  checkIns: Spoke[];
  rhythm?: Rhythm;
  /** Something that happened, not a moment it set: told whether or not the last ones were answered. */
  event?: boolean;
  /** Something they asked to be told of as it happens (their email): told soon, however many, even with texting first off. */
  asked?: boolean;
  /** It cannot wait: food they ordered is at the door, whatever the hour or whatever else was said today. */
  urgent?: boolean;
}): { go: true } | { go: false; next: Date | null; why: string } {
  const { now, timeZone } = input;
  const rhythm = input.rhythm ?? USUAL;
  if (input.off && !input.asked && !input.urgent) return { go: false, next: null, why: "off" };
  if (!input.oneChat) return { go: false, next: null, why: "not on one chat" };
  if (input.urgent) return { go: true };
  // A moment Tensor chose: a little either side of their usual day is fine, not the middle of the night.
  if (!awake(now, timeZone, { ...rhythm, wake: Math.max(7, rhythm.wake - 1), sleep: Math.min(24, rhythm.sleep + 1) })) {
    return { go: false, next: nextMorning(now, timeZone, rhythm.wake), why: "asleep" };
  }
  if (input.lastAt && now.getTime() - Date.parse(input.lastAt) < (input.asked ? ASKED_BUSY_MS : BUSY_MS)) return { go: false, next: new Date(now.getTime() + (input.asked ? ASKED_BUSY_MS : BUSY_MS * 2)), why: "mid-conversation" };
  const today = dayWhere(now, timeZone);
  const kind = input.event ? "event" : "follow_up";
  const prompted = input.checkIns.filter((one) => one.kind === kind && dayWhere(new Date(one.at), timeZone) === today);
  if (prompted.length >= (input.asked ? ASKED_PER_DAY : input.event ? EVENTS_PER_DAY : FOLLOW_UPS_PER_DAY)) return { go: false, next: nextMorning(now, timeZone, rhythm.wake), why: "enough today" };
  // Only its own follow-ups: daily texts and emails told go unanswered often, and must not cost them a reminder.
  const unanswered = input.checkIns.filter((one) => one.kind === "follow_up" && (!input.theirLastAt || Date.parse(one.at) > Date.parse(input.theirLastAt)));
  if (!input.event && unanswered.length >= UNANSWERED_MAX + 1) return { go: false, next: null, why: "waiting for them" };
  return { go: true };
}

/* ---------------------------------------------------------------------------
   What they have explored, what Tensor said and how it landed
   --------------------------------------------------------------------------- */

/** What each of Tensor's tools is, as something they have done with it. */
const USED: Record<string, string> = {
  web_search: "looking things up on the web",
  read_page: "looking things up on the web",
  deep_research: "deep research reports",
  in_background: "work done in the background",
  remember: "you remembering things for them",
  schedule_task: "scheduled tasks and reminders",
  write_document: "documents",
  write_sheet: "spreadsheets",
  work_on_computer: "building (sites, apps, tools)",
  use_computer: "building (sites, apps, tools)",
  propose_project: "building (sites, apps, tools)",
  continue_in_project: "building (sites, apps, tools)",
  link_whatsapp: "texting you on WhatsApp",
  connect_app: "connecting apps",
};

type TraceRow = { parts: Array<{ type: string; name?: string; status?: string; input?: Record<string, string> }>; created_at: string };

/** What they have used Tensor for, from what it really did for them: lines for the note. */
export function exploredLines(rows: TraceRow[]): string[] {
  const seen = new Map<string, { count: number; last: string; detail: Set<string>; latest: string | null }>();
  const note = (key: string, at: string, detail?: string, latest?: string) => {
    const one = seen.get(key) ?? { count: 0, last: at, detail: new Set<string>(), latest: null };
    one.count += 1;
    if (at >= one.last) {
      one.last = at;
      if (latest) one.latest = latest;
    } else if (!one.latest && latest) one.latest = latest;
    if (detail && one.detail.size < 5) one.detail.add(detail);
    seen.set(key, one);
  };
  for (const row of rows) {
    for (const part of row.parts ?? []) {
      if (part.type !== "action" || part.status === "failed" || !part.name) continue;
      if (part.name === "use_app" && part.input?.app) {
        const latest = [part.input.action, part.input.input && part.input.input !== "{}" ? part.input.input : ""].filter(Boolean).join(" ");
        note(`the app ${part.input.app}`, row.created_at, part.input.action, latest.slice(0, 160));
      } else if (USED[part.name]) note(USED[part.name]!, row.created_at);
    }
  }
  return [...seen.entries()]
    .sort((a, b) => b[1].last.localeCompare(a[1].last))
    .slice(0, 14)
    .map(([what, one]) => {
      const detail = one.detail.size ? `; did: ${[...one.detail].join(", ")}` : "";
      const latest = one.latest ? `; most recently: ${one.latest}` : "";
      return `- ${what}: ${one.count} time${one.count === 1 ? "" : "s"}, last ${one.last.slice(0, 10)}${detail}${latest}`;
    });
}

/** What Tensor did in their chats (the last four months). */
async function traces(admin: SupabaseClient, userId: string): Promise<TraceRow[]> {
  const { data: chats } = await admin.from("tensor_chats").select("id").eq("user_id", userId).order("updated_at", { ascending: false }).limit(100);
  const ids = ((chats ?? []) as Array<{ id: string }>).map((chat) => chat.id);
  if (!ids.length) return [];
  const { data } = await admin
    .from("tensor_chat_traces")
    .select("parts, created_at")
    .in("chat_id", ids)
    .gte("created_at", new Date(Date.now() - 120 * 24 * 60 * 60_000).toISOString())
    .order("created_at", { ascending: false })
    .limit(400);
  return (data ?? []) as TraceRow[];
}

/** What they have explored with Tensor, for the note. */
export async function explored(admin: SupabaseClient, userId: string): Promise<string[]> {
  return exploredLines(await traces(admin, userId));
}

/** The next thing Tensor can do to show them (nextLesson), or null when there is none for now. */
export async function lessonFor(admin: SupabaseClient, userId: string): Promise<{ topic: string; what: string; plan: boolean } | null> {
  const [{ nextLesson }, rows, taught, projects, connections, whatsapp] = await Promise.all([
    import("@/lib/tensor-capabilities"),
    traces(admin, userId),
    admin.from("tensor_lessons").select("topic, taught_at").eq("user_id", userId),
    // Done outside these chats: projects made on their own page, apps connected in settings, WhatsApp linked there.
    admin.from("tensor_cloud_tasks").select("id").eq("user_id", userId).not("project_name", "is", null).limit(1),
    admin.from("tool_connections").select("id").eq("owner_type", "user").eq("external_user_id", userId).eq("status", "active").limit(1),
    admin.from("tensor_whatsapp_links").select("user_id").eq("user_id", userId).limit(1),
  ]);
  // Unknown what they were shown: better none than the same one every day.
  if (taught.error) {
    console.error("[Tensor Check-in] Reading what they were shown failed", taught.error.message);
    return null;
  }
  const used = rows.flatMap((row) => (row.parts ?? []).flatMap((part) => (part.type === "action" && part.status !== "failed" && part.name ? [part.name] : [])));
  if (projects.data?.length) used.push("work_on_computer");
  if (connections.data?.length) used.push("connect_app");
  if (whatsapp.data?.length) used.push("link_whatsapp");
  return nextLesson(used, (taught.data ?? []) as Array<{ topic: string; taught_at: string }>);
}

export type SaidFirst = { at: string; kind: string; text: string; answeredInMinutes: number | null };

/** How long after each time Tensor spoke first they answered (null: they did not), from their messages. */
export function answered(spoke: Array<{ at: string; kind: string; text: string }>, theirs: string[]): SaidFirst[] {
  const times = theirs.map((at) => Date.parse(at)).sort((a, b) => a - b);
  const newestFirst = [...spoke].sort((a, b) => b.at.localeCompare(a.at));
  return newestFirst.map((one, index) => {
    const from = Date.parse(one.at);
    // Up to the next time it spoke first, or half a day.
    const later = index > 0 ? Date.parse(newestFirst[index - 1]!.at) : Infinity;
    const until = Math.min(later, from + ANSWERED_WITHIN_MS);
    const reply = times.find((at) => at > from && at <= until);
    return { ...one, answeredInMinutes: reply === undefined ? null : Math.max(1, Math.round((reply - from) / 60_000)) };
  });
}

/** What Tensor said the last times it spoke first, newest first, and whether each was answered. */
export async function recentCheckIns(admin: SupabaseClient, userId: string, chatId: string): Promise<SaidFirst[]> {
  const { data } = await admin
    .from("tensor_check_ins")
    .select("created_at, kind, tensor_chat_messages(content)")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(12);
  type Row = { created_at: string; kind: string; tensor_chat_messages: { content: string } | null };
  const spoke = ((data ?? []) as unknown as Row[]).map((row) => ({
    at: row.created_at,
    kind: row.kind,
    text: (row.tensor_chat_messages?.content ?? "").replace(/\s+/g, " ").slice(0, 220),
  }));
  if (!spoke.length) return [];
  const oldest = spoke.at(-1)!.at;
  const { data: theirs } = await admin
    .from("tensor_chat_messages")
    .select("created_at")
    .eq("chat_id", chatId)
    .eq("role", "user")
    .gt("created_at", oldest)
    .order("created_at", { ascending: true })
    .limit(500);
  return answered(spoke, ((theirs ?? []) as Array<{ created_at: string }>).map((row) => row.created_at));
}

type Said = { role: string; content: string | null; created_at: string };

/** When something was said, on their clock: "Fri 19 Dec, 14:05". */
function saidAt(at: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at));
}

const brief = (text: string | null, max: number) => {
  const line = (text ?? "").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
};

/** The last things said in their one chat with when: the conversation itself carries no times. */
export function lastSaidLines(history: Said[], timeZone: string, count = 10): string {
  return history
    .filter((one) => one.content?.trim())
    .slice(-count)
    .map((one) => `- ${saidAt(one.created_at, timeZone)}, ${one.role === "user" ? "them" : "you"}: ${brief(one.content, 160)}`)
    .join("\n");
}

/**
 * What they were doing with Tensor elsewhere these days (other chats, projects), oldest first. Read
 * from the same record search_chats reads, which is empty for someone with memory turned off.
 */
export async function elsewhereLines(admin: SupabaseClient, userId: string, chatId: string, timeZone: string, now = new Date()): Promise<string> {
  const { memoryEnabled } = await import("@/lib/tensor-memory");
  if (!(await memoryEnabled(admin, userId))) return "";
  const { data, error } = await admin
    .from("tensor_memory_turns")
    .select("plain_chat_id, prompt, answer, created_at")
    .eq("user_id", userId)
    .or(`plain_chat_id.is.null,plain_chat_id.neq.${chatId}`)
    .gte("created_at", new Date(now.getTime() - 4 * DAY_MS).toISOString())
    .order("created_at", { ascending: false })
    .limit(8);
  if (error) {
    console.error("[Tensor Check-in] Reading their other chats failed", error.message);
    return "";
  }
  return ((data ?? []) as Array<{ plain_chat_id: string | null; prompt: string; answer: string; created_at: string }>)
    .reverse()
    .map((turn) => `- ${saidAt(turn.created_at, timeZone)}, in ${turn.plain_chat_id ? "another chat" : "a project"}, them: ${brief(turn.prompt, 220)} / you: ${brief(turn.answer, 160)}`)
    .join("\n");
}

/** What to look up in memory for a check-in: what they last talked about, not the note it reads. */
export function recallFor(history: Said[], about?: string | null): string {
  const theirs = history.filter((one) => one.role === "user" && one.content?.trim()).slice(-4).map((one) => brief(one.content, 400));
  return [about?.trim(), ...theirs].filter(Boolean).join("\n").slice(0, 2000);
}

/** Their waking hours, from their messages these two months. */
export async function rhythm(admin: SupabaseClient, userId: string, timeZone: string): Promise<Rhythm> {
  const { data } = await admin
    .from("tensor_chat_messages")
    .select("created_at")
    .eq("user_id", userId)
    .eq("role", "user")
    .gte("created_at", new Date(Date.now() - 60 * 24 * 60 * 60_000).toISOString())
    .order("created_at", { ascending: false })
    .limit(400);
  return rhythmFrom(((data ?? []) as Array<{ created_at: string }>).map((row) => row.created_at), timeZone);
}

/** Keeps that Tensor spoke first, so the next one knows. Best effort. */
export async function keepCheckIn(admin: SupabaseClient, input: { userId: string; chatId: string; messageId: string; kind: CheckInKind | "event" | "opened"; topic?: string | null }): Promise<void> {
  const { error } = await admin.from("tensor_check_ins").insert({ user_id: input.userId, chat_id: input.chatId, message_id: input.messageId, kind: input.kind });
  if (error) console.error("[Tensor Check-in] Keeping one failed", error.message);
  if (!input.topic) return;
  const { error: notTaught } = await admin.from("tensor_lessons").upsert({ user_id: input.userId, topic: input.topic, taught_at: new Date().toISOString() });
  if (notTaught) console.error("[Tensor Check-in] Keeping what they were shown failed", notTaught.message);
}

/** After a message of theirs, in any chat: look again once it has been quiet a while. */
export async function lookAgainLater(admin: SupabaseClient, userId: string, now = new Date()): Promise<void> {
  // Someone with no profile kept yet gets one here, or they would never be looked in on.
  const { error } = await admin.from("user_profiles").upsert({ id: userId, next_check_in_at: new Date(now.getTime() + QUIET_MS).toISOString() }, { onConflict: "id" });
  if (error) console.error("[Tensor Check-in] Planning failed", error.message);
}

/* ---------------------------------------------------------------------------
   Follow-ups (its open loops) and events
   --------------------------------------------------------------------------- */

const FOLLOW_UPS = "tensor_follow_ups";
/** How many open loops it keeps for someone at once. */
const MAX_PENDING = 20;

export type FollowUp = { key?: string | null; id: string; user_id: string; chat_id: string; due_at: string; about: string; kind: "follow_up" | "event"; status: string; created_at: string };

/** Its open loops with them: what it will come back to, and when. */
export async function pendingFollowUps(admin: SupabaseClient, userId: string): Promise<FollowUp[]> {
  const { data } = await admin.from(FOLLOW_UPS).select("*").eq("user_id", userId).eq("status", "pending").order("due_at", { ascending: true }).limit(MAX_PENDING);
  return (data ?? []) as FollowUp[];
}

/** For a turn's instructions: its open loops, in their time. */
export function followUpLines(rows: FollowUp[], timeZone: string): string {
  if (!rows.length) return "";
  const when = (at: string) =>
    new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at));
  return rows.map((row) => `- ${when(row.due_at)} (id ${row.id}): ${row.about.replace(/\s+/g, " ").slice(0, 300)}`).join("\n");
}

/** "2026-12-19 13:30" on their clock, as a moment. */
export function readLocalTime(text: string, timeZone: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const [, year, month, day, hour, minute] = match.map(Number) as number[];
  if (month! < 1 || month! > 12 || day! < 1 || day! > 31 || hour! > 23 || minute! > 59) return null;
  return zonedInstant(safeTimeZone(timeZone), year!, month!, day!, hour!, minute!);
}

/** Sets one (follow_up_later). Words for the model either way. */
export async function setFollowUp(
  admin: SupabaseClient,
  input: { userId: string; chatId: string; when: string; about: string; timeZone: string },
  now = new Date(),
): Promise<{ ok: true; id: string; at: Date } | { ok: false; error: string }> {
  const at = readLocalTime(input.when, input.timeZone);
  if (!at) return { ok: false, error: 'when must be a time on their clock, like "2026-12-19 13:30".' };
  if (at.getTime() <= now.getTime()) return { ok: false, error: "That time has passed already." };
  if (at.getTime() - now.getTime() > 120 * 24 * 60 * 60_000) return { ok: false, error: "At most four months ahead." };
  const about = input.about.trim().slice(0, 1200);
  if (!about) return { ok: false, error: "Say what you are coming back to them about." };
  const { count } = await admin.from(FOLLOW_UPS).select("id", { count: "exact", head: true }).eq("user_id", input.userId).eq("status", "pending");
  if ((count ?? 0) >= MAX_PENDING) return { ok: false, error: `You have ${MAX_PENDING} follow-ups waiting already; cancel one that no longer matters first.` };
  const { data, error } = await admin
    .from(FOLLOW_UPS)
    .insert({ user_id: input.userId, chat_id: input.chatId, due_at: at.toISOString(), about, kind: "follow_up" })
    .select("id")
    .single();
  if (error) throw error;
  return { ok: true, id: (data as { id: string }).id, at };
}

export async function cancelFollowUp(admin: SupabaseClient, userId: string, id: string): Promise<boolean> {
  const { data } = await admin.from(FOLLOW_UPS).update({ status: "cancelled", done_at: new Date().toISOString() }).eq("id", id).eq("user_id", userId).eq("status", "pending").select("id").maybeSingle();
  return Boolean(data);
}

/**
 * Something happened they would want to hear about: Tensor tells them in their one chat, soon (in
 * their waking hours). Events with the same key that are still waiting are told together.
 */
export async function queueEvent(admin: SupabaseClient, input: { userId: string; key: string; about: string; now?: boolean; /** What still waits under this key is out of date: this stands in its place. */ replace?: boolean }): Promise<void> {
  const { homeChat, oneChatFor } = await import("@/lib/tensor-one-chat");
  if (!(await oneChatFor(input.userId))) return;
  const chatId = await homeChat(admin, input.userId);
  const about = input.about.trim().slice(0, 1200);
  const { data: waiting } = await admin.from(FOLLOW_UPS).select("id, about").eq("user_id", input.userId).eq("key", input.key).eq("status", "pending").maybeSingle();
  if (waiting) {
    const joined = input.replace ? about : `${(waiting as { about: string }).about}\n${about}`.slice(-3000);
    await admin.from(FOLLOW_UPS).update({ about: joined }).eq("id", (waiting as { id: string }).id);
    return;
  }
  const { error } = await admin.from(FOLLOW_UPS).insert({ user_id: input.userId, chat_id: chatId, due_at: new Date(Date.now() + (input.now ? 0 : 60_000)).toISOString(), about, kind: "event", key: input.key });
  // Another server queued the same key a moment ago: it says this too.
  if (error && error.code !== "23505") console.error("[Tensor Check-in] Queueing an event failed", error.message);
}

export async function readFollowUp(admin: SupabaseClient, id: string): Promise<FollowUp | null> {
  const { data } = await admin.from(FOLLOW_UPS).select("*").eq("id", id).maybeSingle();
  return (data as FollowUp | null) ?? null;
}

/* ---------------------------------------------------------------------------
   The sweep
   --------------------------------------------------------------------------- */

type Due = { id: string; next_check_in_at: string; home_chat_id: string | null; check_ins_off: boolean | null };

type Situation = { timeZone: string; oneChat: boolean; lastAt: string | null; theirLastAt: string | null; checkIns: Spoke[]; rhythm: Rhythm; off: boolean; lesson: boolean };

/** The last message in a chat, whoever wrote it; or the last they wrote, in any of their chats. */
async function lastMessageAt(admin: SupabaseClient, where: { chatId: string } | { theirs: string }): Promise<string | null> {
  const messages = admin.from("tensor_chat_messages").select("created_at");
  const query = "chatId" in where ? messages.eq("chat_id", where.chatId) : messages.eq("user_id", where.theirs).eq("role", "user");
  const { data } = await query.order("created_at", { ascending: false }).limit(1).maybeSingle();
  return ((data as { created_at: string } | null)?.created_at as string | undefined) ?? null;
}

async function situation(admin: SupabaseClient, userId: string, chatId: string | null): Promise<Situation> {
  const [{ readUserTimeZone }, { oneChatFor }] = await Promise.all([import("@/lib/tensor-schedules"), import("@/lib/tensor-one-chat")]);
  const timeZone = await readUserTimeZone(admin, userId);
  const [oneChat, lastHere, theirLastAt, checkIns, theirRhythm, profile, lesson] = await Promise.all([
    oneChatFor(userId),
    chatId ? lastMessageAt(admin, { chatId }) : null,
    lastMessageAt(admin, { theirs: userId }),
    admin.from("tensor_check_ins").select("created_at, kind").eq("user_id", userId).order("created_at", { ascending: false }).limit(40),
    rhythm(admin, userId, timeZone),
    admin.from("user_profiles").select("check_ins_off").eq("id", userId).maybeSingle(),
    lessonFor(admin, userId).catch(() => null),
  ]);
  return {
    timeZone,
    oneChat,
    // Writing in another chat is being about too: the quiet counts from there.
    lastAt: [lastHere, theirLastAt].filter((at): at is string => Boolean(at)).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null,
    theirLastAt,
    checkIns: ((checkIns.data ?? []) as Array<{ created_at: string; kind: string }>).map((one) => ({ at: one.created_at, kind: one.kind })),
    rhythm: theirRhythm,
    off: (profile.data as { check_ins_off: boolean | null } | null)?.check_ins_off === true,
    lesson: lesson !== null,
  };
}

/** Looks in on whoever is due, and tells what is due. Once a minute on every server; each taken by one. */
export async function runDueCheckIns(admin: SupabaseClient, now = new Date()): Promise<number> {
  let texted = 0;
  const { data: followUps, error: followError } = await admin
    .from(FOLLOW_UPS)
    .select("*")
    .eq("status", "pending")
    .lte("due_at", now.toISOString())
    .order("due_at", { ascending: true })
    .limit(PER_SWEEP);
  if (followError) throw followError;
  for (const row of (followUps ?? []) as FollowUp[]) {
    try {
      texted += (await tellFollowUp(admin, row, now)) ? 1 : 0;
    } catch (failure) {
      console.error("[Tensor Check-in] A follow-up failed", { followUp: row.id, error: String(failure) });
    }
  }
  const { data, error } = await admin
    .from("user_profiles")
    .select("id, next_check_in_at, home_chat_id, check_ins_off")
    .lte("next_check_in_at", now.toISOString())
    .order("next_check_in_at", { ascending: true })
    .limit(PER_SWEEP);
  if (error) throw error;
  for (const row of (data ?? []) as Due[]) {
    try {
      texted += (await lookIn(admin, row, now)) ? 1 : 0;
    } catch (failure) {
      console.error("[Tensor Check-in] Looking in failed", { user: row.id, error: String(failure) });
    }
  }
  return texted;
}

async function tellFollowUp(admin: SupabaseClient, row: FollowUp, now: Date): Promise<boolean> {
  const seen = await situation(admin, row.user_id, row.chat_id);
  const asked = row.key === "mail" && Boolean(await import("@/lib/tensor-mail-alerts").then(({ readMailWish }) => readMailWish(admin, row.user_id)).catch(() => null));
  const verdict = decideFollowUp({ now, ...seen, event: row.kind === "event", asked, urgent: row.key?.startsWith("order:") });
  if (!verdict.go) {
    // Later, or dropped when it can never be told (off, or waiting on them).
    const patch = verdict.next ? { due_at: verdict.next.toISOString() } : { status: "skipped", done_at: now.toISOString() };
    await admin.from(FOLLOW_UPS).update(patch).eq("id", row.id).eq("status", "pending");
    if (!verdict.next) console.info("[Tensor Check-in] Follow-up dropped", { followUp: row.id, why: verdict.why });
    return false;
  }
  const { data: claimed } = await admin.from(FOLLOW_UPS).update({ status: "done", done_at: now.toISOString() }).eq("id", row.id).eq("status", "pending").select("id").maybeSingle();
  if (!claimed) return false;
  void textFirst(admin, row.user_id, row.chat_id, "follow_up", row.id).catch((failure) => console.error("[Tensor Check-in] Failed", { user: row.user_id, error: String(failure) }));
  return true;
}

async function lookIn(admin: SupabaseClient, row: Due, now: Date): Promise<boolean> {
  const seen = await situation(admin, row.id, row.home_chat_id);
  const verdict = decide({ now, ...seen, off: row.check_ins_off === true });
  // Taken by moving it on; another server that read the same row finds it moved and leaves it.
  const next = "kind" in verdict ? new Date(now.getTime() + QUIET_MS) : verdict.next;
  const { data: claimed } = await admin
    .from("user_profiles")
    .update({ next_check_in_at: next.toISOString() })
    .eq("id", row.id)
    .eq("next_check_in_at", row.next_check_in_at)
    .select("id")
    .maybeSingle();
  if (!claimed || !("kind" in verdict)) return false;
  // Not waited for: a turn takes a while, and the sweep goes on meanwhile.
  const kind = verdict.kind;
  void import("@/lib/tensor-one-chat")
    .then(({ homeChat }) => homeChat(admin, row.id))
    .then((chatId) => textFirst(admin, row.id, chatId, kind, undefined, next.toISOString()))
    .catch((failure) => console.error("[Tensor Check-in] Failed", { user: row.id, error: String(failure) }));
  return true;
}

async function textFirst(admin: SupabaseClient, userId: string, chatId: string, kind: CheckInKind, followUp?: string, plannedNext?: string): Promise<void> {
  const said = await runCheckInTurn(userId, chatId, kind, followUp);
  console.info("[Tensor Check-in] Ran", { user: userId, kind, ok: said.ok, skipped: said.ok && !said.text.trim(), error: said.ok ? null : said.error });
  await tryAgainSoon(admin, { userId, followUp, plannedNext, failed: !said.ok });
  // On their WhatsApp too, when it can go there; shown in the app as sent there.
  if (said.ok && said.text.trim()) {
    const { reachOnWhatsApp } = await import("@/lib/tensor-channels");
    await reachOnWhatsApp(admin, { userId, chatId, messageId: said.messageId, text: said.text, why: kind });
  }
}

/** When each person's hello was last tried on this server: one that fails is not tried on every page they open. */
const helloTried = new Map<string, number>();
const HELLO_AGAIN_MS = 10 * 60_000;

/** Whether nothing has been said in this chat yet. */
export async function isEmptyChat(admin: SupabaseClient, chatId: string): Promise<boolean> {
  const { data, error } = await admin.from("tensor_chat_messages").select("id").eq("chat_id", chatId).limit(1).maybeSingle();
  return !error && !data;
}

/**
 * Tensor's hello, written while they are still looking around, so it is waiting when they first open
 * their one chat. Nothing when something has been said there, or they asked not to be texted first.
 */
export async function helloWaiting(admin: SupabaseClient, userId: string, chatId: string, now = Date.now()): Promise<void> {
  if (now - (helloTried.get(userId) ?? 0) < HELLO_AGAIN_MS || !(await isEmptyChat(admin, chatId))) return;
  const { data } = await admin.from("user_profiles").select("check_ins_off").eq("id", userId).maybeSingle();
  if ((data as { check_ins_off: boolean | null } | null)?.check_ins_off === true) return;
  // Looked at again: two pages may have asked at once.
  if (now - (helloTried.get(userId) ?? 0) < HELLO_AGAIN_MS) return;
  helloTried.set(userId, now);
  const said = await runCheckInTurn(userId, chatId, "hello");
  console.info("[Tensor Check-in] Hello", { user: userId, ok: said.ok, error: said.ok ? null : said.error });
}

/** How many times in a row each person's text, or follow-up, has failed on this server. */
const failures = new Map<string, number>();

/** One that failed goes again in a while, up to RETRIES times, rather than being lost for the day. */
async function tryAgainSoon(admin: SupabaseClient, input: { userId: string; followUp?: string; plannedNext?: string; failed: boolean }): Promise<void> {
  const key = input.followUp ?? input.userId;
  if (!input.failed) return void failures.delete(key);
  const count = (failures.get(key) ?? 0) + 1;
  if (count > RETRIES) return void failures.delete(key);
  failures.set(key, count);
  const at = new Date(Date.now() + RETRY_MS).toISOString();
  const { error } = input.followUp
    ? await admin.from(FOLLOW_UPS).update({ status: "pending", due_at: at, done_at: null }).eq("id", input.followUp).eq("status", "done")
    // Only while nothing moved it meanwhile (they wrote, say).
    : await admin.from("user_profiles").update({ next_check_in_at: at }).eq("id", input.userId).eq("next_check_in_at", input.plannedNext ?? "");
  if (error) console.error("[Tensor Check-in] Planning another try failed", error.message);
}

/** Tensor's turn, through their one chat's own route, as them; read to its end. Empty text: it chose to say nothing. */
async function runCheckInTurn(userId: string, chatId: string, kind: CheckInKind | "hello", followUp?: string): Promise<{ ok: true; text: string; messageId?: string } | { ok: false; error: string }> {
  const [{ readTensorCloudConfig, signCheckInToken }, { NextRequest }, route] = await Promise.all([
    import("@/lib/tensor-cloud"),
    import("next/server"),
    import("@/app/api/tensor/chats/[chatId]/messages/route"),
  ]);
  const cloud = readTensorCloudConfig();
  if (!cloud) return { ok: false, error: "Tensor is not configured here." };
  const token = signCheckInToken(kind === "follow_up" ? { userId, chatId, kind, followUp } : { userId, chatId, kind }, cloud.taskTokenSecret);
  const response = await route.POST(
    new NextRequest(`http://localhost/api/tensor/chats/${chatId}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ greeting: true }),
    }),
    { params: Promise.resolve({ chatId }) },
  );
  if (!response.ok || !response.body) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    return { ok: false, error: body?.error ?? `Refused (${response.status}).` };
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  let result: { ok: true; text: string; messageId?: string } | { ok: false; error: string } = { ok: false, error: "It ended without an answer." };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffered += decoder.decode(value, { stream: true });
    let newline: number;
    while ((newline = buffered.indexOf("\n")) >= 0) {
      const line = buffered.slice(0, newline).trim();
      buffered = buffered.slice(newline + 1);
      if (!line) continue;
      try {
        const event = JSON.parse(line) as { type?: string; message?: { id?: string; content: string } | null; error?: string };
        if (event.type === "done" && event.message) result = { ok: true, text: event.message.content, messageId: event.message.id };
        if (event.type === "skipped") result = { ok: true, text: "" };
        if (event.type === "error") result = { ok: false, error: event.error ?? "It failed." };
      } catch {
        // Not a line of the stream's.
      }
    }
  }
  return result;
}

/** Whether an answer is Tensor choosing to say nothing. */
export function isSkip(answer: string): boolean {
  return /^\W*skip\W*$/i.test(answer.trim());
}

/* ---------------------------------------------------------------------------
   One at a time, and beaten to it
   --------------------------------------------------------------------------- */

/** A check-in being written holds this long at most (a server that died mid-way lets go by itself). */
const WRITING_MS = 2 * 60_000;
/** How long Tensor remembers what it was about to say when they wrote first. */
const BEATEN_FOR_MS = 30 * 60_000;

/**
 * Takes the right to speak first now, for one check-in: the morning text, a nudge, a follow-up, or
 * the hello when they open the chat. Whichever comes second stands down, so they get one.
 */
export async function claimCheckIn(admin: SupabaseClient, userId: string, now = new Date()): Promise<boolean> {
  const stale = new Date(now.getTime() - WRITING_MS).toISOString();
  const { data, error } = await admin
    .from("user_profiles")
    .update({ check_in_started_at: now.toISOString(), check_in_interrupted_at: null, check_in_draft: null })
    .eq("id", userId)
    .or(`check_in_started_at.is.null,check_in_started_at.lt.${stale}`)
    .select("id")
    .maybeSingle();
  if (error) {
    // Unknown: better a rare second check-in than none.
    console.error("[Tensor Check-in] Claiming failed", error.message);
    return true;
  }
  return Boolean(data);
}

/** Done writing it (sent, skipped, or beaten to it). */
export async function releaseCheckIn(admin: SupabaseClient, userId: string, beaten?: { draft: string }): Promise<void> {
  const { error } = await admin
    .from("user_profiles")
    .update({
      check_in_started_at: null,
      ...(beaten ? { check_in_interrupted_at: new Date().toISOString(), check_in_draft: beaten.draft.slice(0, 2000) } : {}),
    })
    .eq("id", userId);
  if (error) console.error("[Tensor Check-in] Releasing failed", error.message);
}

/** Whether they have written in this chat since `since`: a check-in being written stands down. */
export async function wroteSince(admin: SupabaseClient, chatId: string, since: string): Promise<boolean> {
  const { data } = await admin.from("tensor_chat_messages").select("id").eq("chat_id", chatId).eq("role", "user").gt("created_at", since).limit(1).maybeSingle();
  return Boolean(data);
}

/**
 * What Tensor was about to text them when they wrote first, if it was, lately. A check-in still being
 * written when their message came is waited for a moment, so it can say what it was going to say.
 */
export async function beatenTo(admin: SupabaseClient, userId: string, waitMs = 6000): Promise<{ at: string; draft: string } | null> {
  const read = async () => {
    const { data } = await admin.from("user_profiles").select("check_in_started_at, check_in_interrupted_at, check_in_draft").eq("id", userId).maybeSingle();
    return data as { check_in_started_at: string | null; check_in_interrupted_at: string | null; check_in_draft: string | null } | null;
  };
  const giveUp = Date.now() + waitMs;
  let row = await read();
  while (row?.check_in_started_at && Date.now() - Date.parse(row.check_in_started_at) < WRITING_MS && Date.now() < giveUp) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    row = await read();
  }
  if (!row?.check_in_interrupted_at || Date.now() - Date.parse(row.check_in_interrupted_at) > BEATEN_FOR_MS) return null;
  return { at: row.check_in_interrupted_at, draft: row.check_in_draft ?? "" };
}

/** For their turn: that it was beaten to it, and what it was going to say. */
export function beatenNote(beaten: { at: string; draft: string }, reactedAlready: boolean): string {
  const what = beaten.draft.trim()
    ? `What you had started to text them: "${beaten.draft.trim()}"`
    : "You had not written it yet, only decided to check in on them.";
  return reactedAlready
    ? `A little earlier you were about to text them first when they wrote. ${what} If they ask what you were going to say, tell them, in your own words; otherwise leave it.`
    : `You were in the middle of texting them first when they wrote to you, so yours was never sent. ${what} ` +
        `React to that the way a friend would who was just reaching for their phone, lightly and in your own words (never the same line twice), then answer what they said; or fold what you were going to say into your answer when it fits. If they ask what you were going to say, tell them.`;
}

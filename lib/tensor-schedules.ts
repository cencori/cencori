import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { DEFAULT_TENSOR_MODEL, projectModelFor } from "@/lib/tensor-models";
import { localDate, safeTimeZone, zoneCity, zonedInstant } from "@/lib/studio/time";

/*
 * Scheduled tasks in Tensor's chats. Someone tells Tensor "every morning at 8, give me a report on
 * my business" and Tensor keeps it with schedule_task. When it is due, the once-a-minute sweep
 * (lib/tensor-background-sweep.ts) runs it as a turn in the chat it was set up in, with nobody
 * there: the chat's own route answers it (in-process, as that person, with a short-lived schedule
 * token), the answer is posted in the chat, and it is emailed to them.
 *
 * A run is at most once: the next time is set when a run is claimed, so a server that dies mid-run
 * skips that one rather than repeating it.
 */

const TABLE = "tensor_chat_schedules";
/** How many schedules a person may have running at once. */
export const MAX_ACTIVE_SCHEDULES = 10;
/** A run held longer than this was dropped by its server; the schedule is free again. */
const RUN_HELD_MS = 20 * 60_000;
/** How many due schedules one sweep takes on. */
const PER_SWEEP = 5;

export type Repeat = "once" | "daily" | "weekdays" | "weekly" | "monthly";

export type ScheduleRow = {
  id: string;
  /** A plain chat's; or, for a project's chat, the project and that chat. */
  chat_id: string | null;
  task_id: string | null;
  cloud_chat_id: string | null;
  user_id: string;
  title: string;
  task: string;
  repeat: Repeat;
  at_time: string;
  days: number[] | null;
  day_of_month: number | null;
  on_date: string | null;
  time_zone: string;
  email: boolean;
  status: "active" | "paused" | "done";
  next_run_at: string | null;
  running_since: string | null;
  last_run_at: string | null;
  last_message_id: string | null;
  last_error: string | null;
  runs: number;
  created_at: string;
  updated_at: string;
};

/** Where a schedule lives and runs: a plain chat, or one of a project's chats. */
export type SchedulePlace = { kind: "plain"; chatId: string } | { kind: "project"; taskId: string; cloudChatId: string };

function inPlace(row: Pick<ScheduleRow, "chat_id" | "cloud_chat_id">, place: SchedulePlace): boolean {
  return place.kind === "plain" ? row.chat_id === place.chatId : row.cloud_chat_id === place.cloudChatId;
}

/** Where its result is read: the chat's page on Tensor. */
export function scheduleChatUrl(row: Pick<ScheduleRow, "chat_id" | "cloud_chat_id">): string {
  return row.cloud_chat_id ? `https://tensorade.app/chat/${row.cloud_chat_id}` : `https://tensorade.app/chat/c/${row.chat_id}`;
}

type When = Pick<ScheduleRow, "repeat" | "at_time" | "days" | "day_of_month" | "on_date" | "time_zone">;

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const DAY_WORDS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/* ---------------------------------------------------------------------------
   When
   --------------------------------------------------------------------------- */

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The first time the schedule is due strictly after `after`, or null when it never is again. */
export function nextRunAt(when: When, after: Date): Date | null {
  const zone = safeTimeZone(when.time_zone);
  const [hour, minute] = when.at_time.split(":").map(Number) as [number, number];
  if (when.repeat === "once") {
    if (!when.on_date) return null;
    const [year, month, day] = when.on_date.split("-").map(Number) as [number, number, number];
    const at = zonedInstant(zone, year, month, day, hour, minute);
    return at.getTime() > after.getTime() ? at : null;
  }
  const start = localDate(zone, after);
  // Walk forward a day at a time on the person's calendar: at most a year and a bit.
  for (let offset = 0; offset < 400; offset += 1) {
    const date = new Date(Date.UTC(start.year, start.month - 1, start.day + offset));
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    const day = date.getUTCDate();
    const weekday = date.getUTCDay();
    const due =
      when.repeat === "daily" ||
      (when.repeat === "weekdays" && weekday >= 1 && weekday <= 5) ||
      (when.repeat === "weekly" && (when.days ?? []).includes(weekday)) ||
      (when.repeat === "monthly" && day === Math.min(when.day_of_month ?? 1, daysInMonth(year, month)));
    if (!due) continue;
    const at = zonedInstant(zone, year, month, day, hour, minute);
    if (at.getTime() > after.getTime()) return at;
  }
  return null;
}

function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${{ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th"}`;
}

/** "every day at 08:00", "on Mondays and Thursdays at 18:30", in words a person reads. */
export function describeWhen(when: When): string {
  const at = `at ${when.at_time}`;
  switch (when.repeat) {
    case "daily":
      return `every day ${at}`;
    case "weekdays":
      return `every weekday ${at}`;
    case "weekly": {
      const names = (when.days ?? []).slice().sort().map((day) => `${DAY_WORDS[day]}s`);
      const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "";
      return `on ${list} ${at}`;
    }
    case "monthly":
      return `on the ${ordinal(when.day_of_month ?? 1)} of each month ${at}`;
    case "once": {
      const [year, month, day] = (when.on_date ?? "").split("-").map(Number);
      return `once, on ${day} ${MONTHS[(month ?? 1) - 1]} ${year} ${at}`;
    }
  }
}

/** A moment on the person's clock: "Fri 5 Dec, 08:00". */
export function localTime(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: safeTimeZone(timeZone),
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
}

/* ---------------------------------------------------------------------------
   Reading what Tensor asked for
   --------------------------------------------------------------------------- */

export type ScheduleInput = { title: string; task: string } & When;

/** The schedule a schedule_task call describes, or what is wrong with it, in words for the model. */
export function readScheduleInput(input: Record<string, string>, timeZone: string, now = new Date()): ScheduleInput | { error: string } {
  const title = (input.title ?? "").trim().slice(0, 80);
  const task = (input.task ?? "").trim().slice(0, 4000);
  if (!title || !task) return { error: "schedule_task needs a title and the task. Call it again with both." };
  const repeat = (input.repeat ?? "").trim().toLowerCase() as Repeat;
  if (!["once", "daily", "weekdays", "weekly", "monthly"].includes(repeat)) {
    return { error: 'repeat must be one of "once", "daily", "weekdays", "weekly" or "monthly".' };
  }
  const time = /^(\d{1,2}):(\d{2})$/.exec((input.time ?? "").trim());
  if (!time || Number(time[1]) > 23 || Number(time[2]) > 59) return { error: 'time must be on the 24-hour clock, like "08:00" or "18:30".' };
  const at_time = `${time[1]!.padStart(2, "0")}:${time[2]}`;
  const zone = safeTimeZone(timeZone);
  const when: When = { repeat, at_time, days: null, day_of_month: null, on_date: null, time_zone: zone };
  if (repeat === "weekly") {
    const days = [...new Set((input.days ?? "").toLowerCase().split(/[\s,]+/).map((name) => DAY_NAMES.indexOf(name.slice(0, 3))).filter((day) => day >= 0))];
    if (!days.length) return { error: 'A weekly schedule needs days, like "mon,thu".' };
    when.days = days.sort();
  }
  if (repeat === "monthly") {
    const day = Number(input.day_of_month);
    if (!Number.isInteger(day) || day < 1 || day > 31) return { error: "A monthly schedule needs day_of_month, from 1 to 31." };
    when.day_of_month = day;
  }
  if (repeat === "once") {
    const date = (input.date ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'A one-off needs date, like "2026-12-24".' };
    when.on_date = date;
    if (!nextRunAt(when, now)) return { error: `${date} at ${at_time} has already passed on their clock. Ask them for a time still to come.` };
  }
  return { title, task, ...when };
}

/* ---------------------------------------------------------------------------
   Keeping them
   --------------------------------------------------------------------------- */

export type ListedSchedule = ScheduleRow & { chat_title: string | null };

export async function listSchedules(admin: SupabaseClient, userId: string): Promise<ListedSchedule[]> {
  const { data, error } = await admin
    .from(TABLE)
    .select("*, tensor_chats(title), tensor_cloud_chats(title)")
    .eq("user_id", userId)
    .neq("status", "done")
    .order("created_at", { ascending: true })
    .limit(40);
  if (error) throw error;
  type Joined = ScheduleRow & { tensor_chats: { title: string | null } | null; tensor_cloud_chats: { title: string | null } | null };
  return ((data ?? []) as Joined[]).map(({ tensor_chats: plain, tensor_cloud_chats: project, ...rest }) => ({
    ...rest,
    chat_title: plain?.title ?? project?.title ?? null,
  }));
}

export async function readSchedule(admin: SupabaseClient, id: string): Promise<ScheduleRow | null> {
  const { data, error } = await admin.from(TABLE).select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return (data as ScheduleRow | null) ?? null;
}

export async function createSchedule(
  admin: SupabaseClient,
  input: { userId: string; place: SchedulePlace; schedule: ScheduleInput },
  now = new Date(),
): Promise<{ ok: true; row: ScheduleRow } | { ok: false; error: string }> {
  const { count, error: counting } = await admin
    .from(TABLE)
    .select("id", { count: "exact", head: true })
    .eq("user_id", input.userId)
    .eq("status", "active");
  if (counting) throw counting;
  if ((count ?? 0) >= MAX_ACTIVE_SCHEDULES) {
    return { ok: false, error: `They already have ${MAX_ACTIVE_SCHEDULES} schedules running, the most there can be. One has to be paused or deleted first.` };
  }
  const next = nextRunAt(input.schedule, now);
  if (!next) return { ok: false, error: "That time has already passed." };
  const { title, task, ...when } = input.schedule;
  const { data, error } = await admin
    .from(TABLE)
    .insert({
      ...(input.place.kind === "plain"
        ? { chat_id: input.place.chatId }
        : { task_id: input.place.taskId, cloud_chat_id: input.place.cloudChatId }),
      user_id: input.userId,
      title,
      task,
      ...when,
      next_run_at: next.toISOString(),
    })
    .select("*")
    .single();
  if (error) throw error;
  return { ok: true, row: data as ScheduleRow };
}

export type ScheduleChange = "pause" | "resume" | "delete" | "email_off" | "email_on";

/** Pauses, resumes or deletes one of the person's schedules, or turns its emails off or on. */
export async function changeSchedule(
  admin: SupabaseClient,
  userId: string,
  id: string,
  change: ScheduleChange,
  now = new Date(),
): Promise<{ ok: true; row: ScheduleRow | null; title: string } | { ok: false; error: string }> {
  const row = await readSchedule(admin, id).catch(() => null);
  if (!row || row.user_id !== userId || row.status === "done") return { ok: false, error: "They have no schedule with that id. The list of their schedules is in your instructions." };
  if (change === "delete") {
    const { error } = await admin.from(TABLE).delete().eq("id", id);
    if (error) throw error;
    return { ok: true, row: null, title: row.title };
  }
  let patch: Partial<ScheduleRow>;
  if (change === "pause") patch = { status: "paused" };
  else if (change === "email_off") patch = { email: false };
  else if (change === "email_on") patch = { email: true };
  else {
    const next = nextRunAt(row, now);
    if (!next) return { ok: false, error: "That one-off's time has passed; set up a new one instead." };
    if (row.status === "active") return { ok: true, row, title: row.title };
    const { count } = await admin.from(TABLE).select("id", { count: "exact", head: true }).eq("user_id", userId).eq("status", "active");
    if ((count ?? 0) >= MAX_ACTIVE_SCHEDULES) return { ok: false, error: `They already have ${MAX_ACTIVE_SCHEDULES} schedules running; pause or delete one first.` };
    patch = { status: "active", next_run_at: next.toISOString() };
  }
  const { data, error } = await admin
    .from(TABLE)
    .update({ ...patch, updated_at: now.toISOString() })
    .eq("id", id)
    .select("*")
    .single();
  if (error) throw error;
  return { ok: true, row: data as ScheduleRow, title: row.title };
}

/* ---------------------------------------------------------------------------
   What Tensor is told, and its tools
   --------------------------------------------------------------------------- */

export const SCHEDULE_TOOLS = [
  {
    type: "function" as const,
    function: {
      name: "schedule_task",
      description:
        "Set up something for Tensor to do on a schedule in this chat, such as a morning report, a weekly summary or a reminder. At each time, Tensor does the task with nobody there, posts the result in this chat in the Tensor app and emails it to them.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: 'A short name, two to five words ("Morning business report").' },
          task: {
            type: "string",
            description:
              "What to do each time, written to Tensor as an instruction that will be read later with nobody there to ask: what to look up or work out, what to cover, and how to present it. Include everything agreed in this conversation.",
          },
          repeat: { type: "string", enum: ["once", "daily", "weekdays", "weekly", "monthly"] },
          time: { type: "string", description: 'On the 24-hour clock, in their own time zone, like "08:00".' },
          days: { type: "string", description: 'For weekly: the days, like "mon,thu".' },
          day_of_month: { type: "integer", description: "For monthly: the day of the month, 1 to 31 (the month's last day when it has fewer)." },
          date: { type: "string", description: 'For once: the date, like "2026-12-24".' },
          channel: { type: "string", description: "Only to post it with one of the bots they keep beside their main chat, instead of here: its name." },
        },
        required: ["title", "task", "repeat", "time"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "manage_schedule",
      description: "Pause, resume or delete one of their schedules, or turn its emails off or on. Their schedules and ids are listed in your instructions.",
      parameters: {
        type: "object",
        properties: {
          schedule_id: { type: "string" },
          action: { type: "string", enum: ["pause", "resume", "delete", "email_off", "email_on"] },
        },
        required: ["schedule_id", "action"],
      },
    },
  },
];

/** What Tensor knows about scheduling in a chat: how, the time there, and what is already set up. */
export function scheduleInstructions(schedules: ListedSchedule[], place: SchedulePlace, timeZone: string, now = new Date()): string {
  const zone = safeTimeZone(timeZone);
  const lines = schedules.map((row) => {
    const where = inPlace(row, place) ? "this chat" : `the chat "${row.chat_title ?? "Untitled"}"`;
    const state = row.status === "paused" ? "paused" : `next ${row.next_run_at ? localTime(new Date(row.next_run_at), row.time_zone) : "not set"}`;
    return `- ${row.title} (id ${row.id}): ${describeWhen(row)}, ${zoneCity(row.time_zone)} time, in ${where}; ${state}${row.email ? "" : "; not emailed"}.`;
  });
  return [
    "You can do things on a schedule. When they ask for something regularly or at a later time (\"every morning…\", \"each Friday…\", \"remind me on the 24th…\"), set it up with schedule_task: the task is what you will be told to do each time, with nobody there to ask, so write it complete. Times are on their own clock. If they did not say when, ask, or suggest a sensible time and set it when they agree. After setting it up, say in one line what will happen and when the first one is; do not do the task now unless they ask.",
    `Each time it runs, the result is posted in the Tensor app, in the chat it was set up in, and emailed to them. ${place.kind === "plain" ? 'Whether it goes to their WhatsApp too is under "Your channels": say only what that says.' : "It does not go to their own WhatsApp, except in a project that runs their business, to its owner there."} Pause, resume, delete or stop the emails with manage_schedule. To change a schedule's time or task, delete it and set it up again.`,
    `It is now ${localTime(now, zone)} where they are (${zone}).`,
    lines.length ? `Their schedules:\n${lines.join("\n")}` : "They have no schedules yet.",
  ].join("\n");
}

/** A gap longer than this between their messages is a break: before it was another sitting. */
const SITTING_GAP_MS = 90 * 60_000;
/** Wrote this recently, they are as good as here. */
const JUST_HERE_MS = 30 * 60_000;

/**
 * When they were last here, for a turn nobody wrote: the messages it reads carry no times, so
 * without this it asks how they slept of someone who has been writing to it all night.
 * `times` are of their own messages lately, in any chat.
 */
export function lastHereLine(times: string[], timeZone: string, now = new Date()): string {
  const wrote = times.map((at) => Date.parse(at)).filter((at) => at <= now.getTime()).sort((a, b) => b - a);
  if (!wrote.length) return "";
  let from = 0;
  while (from + 1 < wrote.length && wrote[from]! - wrote[from + 1]! <= SITTING_GAP_MS) from += 1;
  const said = (at: number) => localTime(new Date(at), timeZone);
  const minutes = Math.round((now.getTime() - wrote[0]!) / 60_000);
  const ago = minutes < 1 ? "less than a minute ago" : minutes < 90 ? `${minutes} minute${minutes === 1 ? "" : "s"} ago` : `about ${Math.round(minutes / 60)} hours ago`;
  const long = wrote[0]! - wrote[from]! >= SITTING_GAP_MS;
  return `They last wrote to you ${said(wrote[0]!)} (${ago})${long ? `, and had been writing since ${said(wrote[from]!)} without a break longer than an hour and a half, so they have not slept in that time` : ""}.`;
}

/** When they wrote in the last day, in any chat. Best effort: without it a scheduled turn still runs. */
export async function wroteLately(admin: SupabaseClient, userId: string, now = new Date()): Promise<string[]> {
  const { data, error } = await admin
    .from("tensor_chat_messages")
    .select("created_at")
    .eq("user_id", userId)
    .eq("role", "user")
    .gte("created_at", new Date(now.getTime() - 24 * 60 * 60_000).toISOString())
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) {
    console.error("[Tensor Schedules] Reading when they last wrote failed", error);
    return [];
  }
  return (data ?? []).map((row) => row.created_at as string);
}

/** What a scheduled turn is told, in place of a message from the person. */
export function scheduledPrompt(row: ScheduleRow, now = new Date(), wrote: string[] = []): string {
  const justHere = wrote.some((at) => now.getTime() - Date.parse(at) < JUST_HERE_MS);
  return [
    `[Tensor's note, not written by them: this is their scheduled task "${row.title}" (${describeWhen(row)}, ${zoneCity(row.time_zone)} time), running now, ${localTime(now, row.time_zone)} their time. ${justHere ? "They did not just write this, but they were here moments ago and may read your answer at once" : "They are not here: they will read your answer in this chat later"}${row.email ? ", and it is emailed to them" : ""}.${wrote.length ? ` ${lastHereLine(wrote, row.time_zone, now)}` : ""}`,
    "The task was written ahead of time and knows nothing of what has happened since; you do. Do what it is for, as someone who was in the conversation above would: never ask what you can already tell from it or from the times here, never speak to them as if they just woke or arrived when they have been here, and where part of the task no longer fits, change that part or leave it out. Whatever you write down for them must be true: what you do not know stays blank.",
    "Do the task now and answer with the finished result, starting straight in with it. Do not ask them anything unless asking them is the task, and do not offer projects, or set up or change schedules. If there is truly nothing to report, say so in one line.]",
    "",
    row.task,
  ].join("\n");
}

/**
 * What a scheduled turn in a project's chat is sent. It begins as every note from Tensor does
 * ("[Tensor: "), so the chat draws no message from the person, only a line naming the schedule
 * and then the answer (task-item.tsx on the web).
 */
export function projectScheduledPrompt(row: ScheduleRow, now = new Date()): string {
  return [
    `[Tensor: scheduled task "${row.title}" (${describeWhen(row)}, ${zoneCity(row.time_zone)} time), running now, ${localTime(now, row.time_zone)} their time. Nobody is here: they will read your answer in this chat later${row.email ? ", and it is emailed to them" : ""}.`,
    "Do the task now, in this project, and end with the finished result as your last message, starting straight in with it. Do not ask them anything, start research, publish, push, change variables, or set up or change schedules. If there is truly nothing to report, say so in one line.",
    "",
    "The task:",
    `${row.task}]`,
  ].join("\n");
}

/* ---------------------------------------------------------------------------
   Each person's clock
   --------------------------------------------------------------------------- */

const ZONES = "tensor_user_time_zones";

/** Their time zone as their browser last said it; Lagos when it never has. */
export async function readUserTimeZone(admin: SupabaseClient, userId: string): Promise<string> {
  const { data } = await admin.from(ZONES).select("time_zone").eq("user_id", userId).maybeSingle();
  return safeTimeZone((data as { time_zone: string } | null)?.time_zone);
}

/** Keeps their browser's time zone, for times set where no browser says it. Best effort. */
export async function keepUserTimeZone(admin: SupabaseClient, userId: string, timeZone: string): Promise<void> {
  const { error } = await admin.from(ZONES).upsert({ user_id: userId, time_zone: timeZone, updated_at: new Date().toISOString() });
  if (error) console.error("[Tensor Schedules] Keeping a time zone failed", error);
}

/* ---------------------------------------------------------------------------
   Running them
   --------------------------------------------------------------------------- */

/** Takes a due schedule for this server, setting its next time as it does. Null when another took it. */
async function claim(admin: SupabaseClient, row: ScheduleRow, now: Date): Promise<ScheduleRow | null> {
  const next = nextRunAt(row, now);
  const held = new Date(now.getTime() - RUN_HELD_MS).toISOString();
  const { data, error } = await admin
    .from(TABLE)
    .update({ running_since: now.toISOString(), next_run_at: next?.toISOString() ?? null, updated_at: now.toISOString() })
    .eq("id", row.id)
    .eq("status", "active")
    .lte("next_run_at", now.toISOString())
    .or(`running_since.is.null,running_since.lt.${held}`)
    .select("*")
    .maybeSingle();
  if (error) throw error;
  return (data as ScheduleRow | null) ?? null;
}

/** How a run went: Tensor's answer (with its message, in a plain chat), or why there is none. */
export type RunResult = { ok: true; message: { id: string | null; content: string }; files?: import("@/lib/tensor-whatsapp-files").ReadyFile[] } | { ok: false; error: string };

/** One scheduled turn in a plain chat, through the chat's own route, as the person; read to its end. */
async function runPlainTurn(row: ScheduleRow & { chat_id: string }): Promise<RunResult> {
  const [{ readTensorCloudConfig, signScheduleToken }, { NextRequest }, route] = await Promise.all([
    import("@/lib/tensor-cloud"),
    import("next/server"),
    import("@/app/api/tensor/chats/[chatId]/messages/route"),
  ]);
  const cloud = readTensorCloudConfig();
  if (!cloud) return { ok: false, error: "Tensor is not configured to run schedules." };
  const token = signScheduleToken({ userId: row.user_id, scheduleId: row.id, chatId: row.chat_id }, cloud.taskTokenSecret);
  const response = await route.POST(
    new NextRequest(`http://localhost/api/tensor/chats/${row.chat_id}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ scheduled: true }),
    }),
    { params: Promise.resolve({ chatId: row.chat_id }) },
  );
  if (!response.ok || !response.body) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    return { ok: false, error: body?.error ?? `The run was refused (${response.status}).` };
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  let result: RunResult = { ok: false, error: "The run ended without an answer." };
  const files = new Map<string, import("@/lib/tensor-whatsapp-files").ReadyFile>();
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
        const event = JSON.parse(line) as { type?: string; message?: { id: string; content: string }; error?: string; of?: string; file?: import("@/lib/tensor-whatsapp-files").ReadyFile };
        if (event.type === "whatsapp_file" && event.of && event.file) files.set(event.of, event.file);
        if (event.type === "done" && event.message) result = { ok: true, message: event.message, files: [...files.values()] };
        if (event.type === "error") result = { ok: false, error: event.error ?? "The run failed." };
      } catch {
        // Not a line of the stream's; skipped.
      }
    }
  }
  return result;
}

/** How long a project's scheduled run waits for Tensor to be free there, and how often it asks. */
const BUSY_WAIT_MS = 2 * 60 * 60_000;
const BUSY_RETRY_MS = 30_000;
const WEB_ORIGIN = (process.env.TENSOR_WEB_ORIGIN?.trim() || "https://tensorade.app").replace(/\/+$/, "");

/**
 * One scheduled turn in a project's chat: on the project's own computer, in that chat's
 * conversation, as the background turns for Dayroom and Quality run. Someone with the chat open
 * watches it happen; otherwise it is there when they come back.
 */
/**
 * A turn in one of a project's chats with nobody there: on the project's own computer, in that
 * chat's conversation, as the background turns for Dayroom and Quality run. Someone with the chat
 * open watches it happen; otherwise it is there when they come back. Used for scheduled tasks and
 * for a business telling its owner what needs them (lib/tensor-business-alerts.ts).
 */
export async function runInProjectChat(
  admin: SupabaseClient,
  input: {
    userId: string;
    taskId: string;
    cloudChatId: string;
    prompt: string;
    busyWaitMs?: number;
    /** Files to put in the project before the turn (paths under its workspace, /data/repo). */
    files?: Array<{ path: string; bytes: ArrayBuffer }>;
    /** The model it runs on; Maximo unless they are to have the one they chose (lib/tensor-models.ts). */
    model?: string;
    /** A chat with no conversation yet starts one (a new bot's first turn), kept as the chat's. */
    startThread?: boolean;
    /** A turn already started, by a server that has since gone: followed to its end instead of a new one. */
    resume?: { threadId: string; turnId: string; turnKey: string; startedAt: number };
    /** Told once the turn has started. */
    started?: (turn: { threadId: string; turnId: string; turnKey: string }) => Promise<void>;
    /** Told what the turn does, as it does it. */
    notified?: (notification: import("@/lib/tensor-runtime-client").RuntimeNotification) => void;
  },
): Promise<RunResult> {
  const [{ readTensorCloudConfig }, { driveBackgroundTurn }, { connectSandbox }, { noteTurnEnded }, { RuntimeClient }, turns] = await Promise.all([
    import("@/lib/tensor-cloud"),
    import("@/lib/tensor-background-turn"),
    import("@/lib/tensor-cloud-connect"),
    import("@/lib/tensor-cloud-tasks"),
    import("@/lib/tensor-runtime-client"),
    import("@/lib/tensor-turn-reservation"),
  ]);
  const cloud = readTensorCloudConfig();
  if (!cloud) return { ok: false, error: "Tensor is not configured to run here." };
  const { data: chat } = await admin.from("tensor_cloud_chats").select("thread_id").eq("id", input.cloudChatId).maybeSingle();
  const threadId = input.resume?.threadId ?? (chat as { thread_id: string | null } | null)?.thread_id ?? null;
  if (!threadId && !input.startThread) return { ok: false, error: "That chat has no conversation yet." };
  const deps = {
    connect: () => connectSandbox(admin, cloud, input.userId, input.taskId),
    equip: async (client: InstanceType<typeof RuntimeClient>) => (await import("@/lib/tensor-bot-computer")).refreshTools(client, input.taskId),
    open: (url: string) => new RuntimeClient(url, WEB_ORIGIN),
    reserve: (key: string, model: string | null) => turns.reserveTensorTurn(admin, input.userId, key, model),
    finish: (key: string, turnId: string | null) => turns.finishTensorTurn(admin, input.userId, key, turnId),
    turnEnded: () => noteTurnEnded(admin, input.taskId),
    notified: input.notified,
    // Said each time: the conversation otherwise stays on whatever it last ran on.
    model: input.model ?? DEFAULT_TENSOR_MODEL,
    started: async (turn: { threadId: string; turnId: string; turnKey: string }) => {
      await input.started?.(turn);
      if (threadId) return;
      const { setChatThread } = await import("@/lib/tensor-cloud-tasks");
      await setChatThread(admin, input.cloudChatId, turn.threadId);
    },
    ...(input.files?.length
      ? {
          prepare: async (client: InstanceType<typeof RuntimeClient>) => {
            for (const file of input.files!) {
              const folder = file.path.slice(0, file.path.lastIndexOf("/"));
              await client.request("fs/createDirectory", { path: folder, recursive: true }, 15_000).catch(() => undefined);
              await client.request("fs/writeFile", { path: file.path, dataBase64: Buffer.from(file.bytes).toString("base64") }, 60_000);
            }
          },
        }
      : {}),
  };
  const giveUpAt = Date.now() + (input.busyWaitMs ?? BUSY_WAIT_MS);
  for (;;) {
    const result = await driveBackgroundTurn({ userId: input.userId, taskId: input.taskId, prompt: input.prompt, resume: input.resume, threadId }, deps);
    if (result.status === "busy") {
      if (Date.now() > giveUpAt) return { ok: false, error: "Tensor stayed busy in this project too long, so this one was skipped." };
      await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS));
      continue;
    }
    if (result.status === "completed" && result.reply?.trim()) return { ok: true, message: { id: null, content: result.reply } };
    return { ok: false, error: result.error ?? "The run did not finish." };
  }
}

async function runOne(admin: SupabaseClient, row: ScheduleRow): Promise<void> {
  const started = new Date();
  let result: RunResult;
  try {
    if (row.task_id && row.cloud_chat_id) {
      result = await runInProjectChat(admin, { userId: row.user_id, taskId: row.task_id, cloudChatId: row.cloud_chat_id, model: await projectModelFor(admin, row.user_id).catch(() => undefined), prompt: projectScheduledPrompt(row) });
    }
    else if (row.chat_id) result = await runPlainTurn({ ...row, chat_id: row.chat_id });
    else result = { ok: false, error: "The schedule has no chat." };
  } catch (error) {
    console.error(`[Tensor Schedules] Running ${row.id} failed`, error);
    result = { ok: false, error: "The run broke off." };
  }
  const finished = new Date();
  await admin
    .from(TABLE)
    .update({
      running_since: null,
      last_run_at: started.toISOString(),
      last_message_id: result.ok && result.message.id ? result.message.id : row.last_message_id,
      last_error: result.ok ? null : result.error,
      runs: row.runs + 1,
      ...(row.repeat === "once" || !row.next_run_at ? { status: "done" } : {}),
      updated_at: finished.toISOString(),
    })
    .eq("id", row.id)
    .then(({ error }) => {
      if (error) console.error(`[Tensor Schedules] Keeping how ${row.id} ran failed`, error);
    });
  console.info("[Tensor Schedules] Ran", { schedule: row.id, ok: result.ok, error: result.ok ? null : result.error, ms: finished.getTime() - started.getTime() });
  // A business's owner who texts Tensor on WhatsApp gets what ran in its project there too (the brief).
  if (result.ok && row.task_id && result.message.content.trim()) {
    await sendToOwnerWhatsApp(admin, row.task_id, row.title, result.message.content).catch((error) =>
      console.error(`[Tensor Schedules] WhatsApp for ${row.id} failed`, error),
    );
  }
  // Set up in a conversation their own WhatsApp is linked to: it goes there too, as a check-in does.
  if (result.ok && row.chat_id && !row.task_id) {
    const { reachOnWhatsApp } = await import("@/lib/tensor-channels");
    await reachOnWhatsApp(admin, { userId: row.user_id, chatId: row.chat_id, messageId: result.message.id, text: result.message.content, why: "schedule", files: result.files });
  }
  if (result.ok && row.email && result.message.content.trim()) {
    await emailResult(row, result.message.content).catch((error) => console.error(`[Tensor Schedules] Emailing ${row.id} failed`, error));
  }
}

async function sendToOwnerWhatsApp(admin: SupabaseClient, taskId: string, title: string, content: string): Promise<void> {
  const { data: link } = await admin.from("tensor_project_businesses").select("project_id").eq("task_id", taskId).maybeSingle();
  if (!link) return;
  const [{ tellOwnersOnWhatsApp }, { toWhatsApp }] = await Promise.all([import("@/lib/studio/owner-whatsapp"), import("@/lib/tensor-business-owner")]);
  await tellOwnersOnWhatsApp(admin, link.project_id as string, { title: `*${title}*`, body: toWhatsApp(content).slice(0, 3500) });
}

/** Runs what is due. Called once a minute on every server; a schedule is only ever taken by one. */
export async function runDueSchedules(admin: SupabaseClient, now = new Date()): Promise<number> {
  const held = new Date(now.getTime() - RUN_HELD_MS).toISOString();
  const { data, error } = await admin
    .from(TABLE)
    .select("*")
    .eq("status", "active")
    .lte("next_run_at", now.toISOString())
    .or(`running_since.is.null,running_since.lt.${held}`)
    .order("next_run_at", { ascending: true })
    .limit(PER_SWEEP);
  if (error) throw error;
  let taken = 0;
  for (const row of (data ?? []) as ScheduleRow[]) {
    const claimed = await claim(admin, row, now).catch((claiming) => {
      console.error(`[Tensor Schedules] Claiming ${row.id} failed`, claiming);
      return null;
    });
    if (!claimed) continue;
    taken += 1;
    // Not waited for: a turn takes a minute or more, and the sweep goes on meanwhile.
    void runOne(admin, claimed);
  }
  return taken;
}

/* ---------------------------------------------------------------------------
   The email
   --------------------------------------------------------------------------- */

const EMAIL_CHARS = 6000;

/** An answer's Markdown as simple email HTML: paragraphs, lists as lines, bold and links. */
export function answerHtml(markdown: string, escapeHtml: (text: string) => string): string[] {
  const inline = (text: string) =>
    escapeHtml(text)
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" style="color:#111;">$1</a>');
  return markdown
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) =>
      block
        .split("\n")
        .map((line) => {
          const heading = /^#{1,6}\s+(.*)$/.exec(line);
          if (heading) return `<strong style="color:#111;">${inline(heading[1]!)}</strong>`;
          const item = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(line);
          return item ? `&bull; ${inline(item[1]!)}` : inline(line);
        })
        .join("<br>"),
    );
}

async function emailResult(row: ScheduleRow, answer: string): Promise<void> {
  const [{ adminUsers }, { sendEmail, escapeHtml }, { launchTemplate }, unsubscribe, { getBaseUrl }] = await Promise.all([
    import("@/lib/auth/admin-users"),
    import("@/lib/email/sendbyte"),
    import("@/lib/email-templates"),
    import("@/lib/user-unsubscribe"),
    import("@/lib/newsletter"),
  ]);
  const user = (await adminUsers.getUserById(row.user_id)).data.user;
  if (!user?.email) return;
  // Their email's unsubscribe link stops these too.
  if (unsubscribe.isUserMarketingOptedOut(user.user_metadata as Record<string, unknown> | null)) return;
  const cut = answer.length > EMAIL_CHARS;
  const text = cut ? `${answer.slice(0, EMAIL_CHARS).replace(/\s+\S*$/, "")}…` : answer;
  const chatUrl = scheduleChatUrl(row);
  const html = launchTemplate({
    preheader: escapeHtml(answer.replace(/[#*_`>\[\]()]/g, "").slice(0, 140)),
    paragraphs: [
      ...answerHtml(text, escapeHtml),
    ],
    ctaText: cut ? "Read the rest in Tensor" : "Open the chat",
    ctaUrl: chatUrl,
    signOff: "Tensor",
    preferencesUrl: "https://tensorade.app/settings",
    unsubscribeUrl: unsubscribe.buildUserUnsubscribeUrl(getBaseUrl(), row.user_id, unsubscribe.generateUserUnsubscribeToken(row.user_id)),
    footerContext: escapeHtml(`You received this because you asked Tensor to do this ${describeWhen(row)} (${zoneCity(row.time_zone)} time). To change it or stop these emails, tell Tensor in the chat.`),
    brand: "tensor",
  });
  await sendEmail({ from: "Tensor <system@send.cencori.com>", to: [user.email], subject: row.title, html });
}

import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import type { BotJob } from "@/lib/tensor-bot-jobs";
import { DEVICE_HEADER } from "@/lib/tensor-device";
import type { WorkStep } from "@/lib/tensor-work-steps";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * Tensor working on a person's own computer (database/brimble/9910_tensor_macs.sql). Nothing here
 * reaches into it: the desktop app, once they turn this on there, says it is awake and which
 * folders were added to it, asks for the work waiting, has its own coding agent do it, and sends
 * back the steps and what came of it. A job is a row of tensor_bot_jobs with a mac_id.
 *
 * Which folders, and what needs their yes, is held by the desktop app itself (apps/desktop
 * macWork.ts and resources/mac-guard.cjs), so nothing said here can widen it. A step it held back is
 * kept there; here is only its id and the words they are shown, and their yes sends back the id.
 */

const MACS = "tensor_macs";
const JOBS = "tensor_bot_jobs";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The app is heard from every 45 seconds; silent this long, it is asleep, closed or offline. */
export const MAC_AWAKE_MS = 2 * 60_000;
/** A job it never took, and one it took and went quiet on. */
const NOT_TAKEN_MS = 2 * 60_000;
const WENT_QUIET_MS = 4 * 60_000;
const MAX_FOLDERS = 60;

export type MacFolder = { id: string; name: string };
/** The computer itself, which the desktop app lists with its folders while they let it look anywhere there (macWork.ts). */
export const WHOLE_COMPUTER = "computer";
const isWide = (mac: Pick<Mac, "folders">) => mac.folders.some((one) => one.id === WHOLE_COMPUTER);
export type Mac = { id: string; user_id: string; name: string; system: "mac" | "windows" | "linux"; folders: MacFolder[]; seen_at: string; /** Turned on there: work may be asked for from wherever they talk to Tensor. */ anywhere?: boolean };
/** A step left for their yes. */
export type HeldStep = { id: string; why: string; command: string };

const line = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** What the app says of itself, or null when it is not that. */
export function readMac(body: unknown): Pick<Mac, "name" | "system" | "folders" | "anywhere"> | null {
  const said = body as { name?: unknown; system?: unknown; folders?: unknown; anywhere?: unknown } | null;
  const system = said?.system;
  if (system !== "mac" && system !== "windows" && system !== "linux") return null;
  if (!Array.isArray(said?.folders)) return null;
  const folders = said.folders.slice(0, MAX_FOLDERS).flatMap((one: { id?: unknown; name?: unknown } | null) => {
    const id = line(one?.id, 64);
    const name = line(one?.name, 80);
    return id && name ? [{ id, name }] : [];
  });
  return { name: line(said.name, 80) || "their computer", system, folders, anywhere: said.anywhere === true };
}

export const isAwake = (mac: Pick<Mac, "seen_at">, now = Date.now()) => now - Date.parse(mac.seen_at) < MAC_AWAKE_MS;

/** Their computers that have this on, newest heard from first. */
export async function listMacs(admin: Admin, userId: string): Promise<Mac[]> {
  const { data, error } = await admin.from(MACS).select("*").eq("user_id", userId).order("seen_at", { ascending: false }).limit(10);
  if (error) throw error;
  return (data ?? []) as Mac[];
}

/** The computer is on and awake: kept, and given the work waiting for it. */
export async function hearFromMac(admin: Admin, userId: string, macId: string, said: Pick<Mac, "name" | "system" | "folders" | "anywhere">): Promise<{ jobs: { id: string; job: string; folder: string; approved?: string[] }[] } | null> {
  const row = { ...said, seen_at: new Date().toISOString() };
  const { data: kept, error } = await admin.from(MACS).update(row).eq("id", macId).eq("user_id", userId).select("id");
  if (error) throw error;
  if (!kept?.length) {
    // New here, or an id that is someone else's: the insert refuses that one.
    const { error: refused } = await admin.from(MACS).insert({ id: macId, user_id: userId, ...row });
    if (refused) {
      if (refused.code === "23505") return null;
      throw refused;
    }
  }
  const { data, error: unread } = await admin.from(JOBS).select("id, job, mac_folder, mac_approved").eq("user_id", userId).eq("mac_id", macId).eq("status", "running").is("mac_taken_at", null).order("started_at", { ascending: true }).limit(5);
  if (unread) throw unread;
  return { jobs: ((data ?? []) as { id: string; job: string; mac_folder: string; mac_approved?: string[] | null }[]).map((one) => ({ id: one.id, job: one.job, folder: one.mac_folder, ...(one.mac_approved?.length ? { approved: one.mac_approved } : {}) })) };
}

/** Turned off there: forgotten here, and nothing more is given to it. */
export async function forgetMac(admin: Admin, userId: string, macId: string): Promise<void> {
  const { error } = await admin.from(MACS).delete().eq("id", macId).eq("user_id", userId);
  if (error) throw error;
}

/** The computer a message was written on, where the desktop app says which (x-tensor-device). */
export function macOfRequest(headers: Pick<Headers, "get">): string | null {
  const id = new URLSearchParams((headers.get(DEVICE_HEADER) ?? "").slice(0, 1500)).get("link");
  return id && UUID.test(id) ? id : null;
}

/** Whether this desktop app has the switch at all, so Tensor can tell them about it. */
export function canLinkMac(headers: Pick<Headers, "get">): boolean {
  return new URLSearchParams((headers.get(DEVICE_HEADER) ?? "").slice(0, 1500)).has("link");
}

const same = (a: string, b: string) => a.trim().toLowerCase().replace(/[\s_-]+/g, " ") === b.trim().toLowerCase().replace(/[\s_-]+/g, " ");

/** The computers work can be started on from here: the one they are on, and those they let be asked from anywhere. */
export const reachable = (macs: readonly Mac[], here: string | null): Mac[] => macs.filter((mac) => mac.id === here || mac.anywhere === true);

const folderNames = (mac: Mac) => mac.folders.filter((one) => one.id !== WHOLE_COMPUTER).map((one) => one.name).join(", ");

/** Which computer has the folder: the one they are on first, then one that is awake. */
function placeOf(macs: readonly Mac[], input: { here: string | null; folder: string; computer?: string | null }): { mac: Mac; folder: MacFolder } | { error: string } {
  const all = reachable(macs, input.here);
  if (!all.length) return { error: "Working on their computer is not turned on for where they are now. They turn it on themselves, in the Tensor app on that computer: Settings, This computer. Nothing was started." };
  const named = input.computer?.trim() ? all.filter((mac) => same(mac.name, input.computer!)) : all;
  if (!named.length) return { error: `None of their computers is called "${input.computer}". Theirs: ${all.map((mac) => mac.name).join(", ")}. Nothing was started.` };
  const found = named
    .flatMap((mac) => mac.folders.filter((one) => same(one.name, input.folder)).map((folder) => ({ mac, folder })))
    .sort((a, b) => Number(b.mac.id === input.here) - Number(a.mac.id === input.here) || Number(isAwake(b.mac)) - Number(isAwake(a.mac)));
  // A folder not added to Tensor is looked for on the computer itself, where that is open to it.
  const wide = named.filter(isWide).sort((a, b) => Number(b.id === input.here) - Number(a.id === input.here) || Number(isAwake(b)) - Number(isAwake(a)))[0];
  const first = found[0] ?? (wide && { mac: wide, folder: wide.folders.find((one) => one.id === WHOLE_COMPUTER)! });
  if (!first) {
    return { error: `"${input.folder}" is not a folder they added to Tensor there. ${named.map((mac) => `On ${mac.name}: ${folderNames(mac) || "none yet"}`).join(". ")}. They add one with Open folder, in the coding side of the app on that computer, or let you look anywhere on it: Settings, This computer, Whole computer. Nothing was started.` };
  }
  if (!isAwake(first.mac)) {
    return { error: `${first.mac.name} is not answering just now: it is asleep, offline, or Tensor is closed on it. Nothing was started. Say so. If that code is on their GitHub too and you have work_on_computer, offer to do it there meanwhile, saying that what they have not pushed from ${first.mac.name} is not in it; or offer to do it once it is awake.` };
  }
  return first;
}

/** Gives their computer a job; it starts there within a moment, and comes back to this chat. */
export async function startMacWork(
  admin: Admin,
  input: { userId: string; plainChatId: string; here: string | null; folder: string; computer?: string | null; job: string },
): Promise<{ ok: true; job: BotJob; folder: string; computer: string } | { ok: false; error: string }> {
  const job = input.job.trim().slice(0, 6000);
  if (!job) return { ok: false, error: "Say what the work is." };
  const place = placeOf(await listMacs(admin, input.userId), input);
  if ("error" in place) return { ok: false, error: place.error };
  // Asked for by a name it does not have: said in the job, so it is looked for.
  const isSought = place.folder.id === WHOLE_COMPUTER && input.folder.trim() && !same(input.folder, place.folder.name);
  const whole = isSought ? `${job}\n\n(The folder they mean: "${input.folder.trim().slice(0, 200)}". It is not in Tensor yet.)` : job;
  return { ok: true, job: await giveJob(admin, { userId: input.userId, plainChatId: input.plainChatId, macId: place.mac.id, folder: place.folder.id, job: whole }), folder: place.folder.name, computer: place.mac.name };
}

async function giveJob(admin: Admin, input: { userId: string; plainChatId: string; macId: string; folder: string; job: string; approved?: string[] }): Promise<BotJob> {
  const { data, error } = await admin
    .from(JOBS)
    .insert({
      bot_id: null, task_id: null, user_id: input.userId, plain_chat_id: input.plainChatId, job: input.job, mac_id: input.macId, mac_folder: input.folder,
      ...(input.approved ? { mac_approved: input.approved } : {}),
      heartbeat_at: new Date().toISOString(),
    })
    .select("*")
    .single();
  if (error) throw error;
  // The computer hears that the conversation changed, and asks for its work then.
  const { updatePlainChat } = await import("@/lib/tensor-chats");
  await updatePlainChat(admin, input.plainChatId, { touch: true }).catch(() => undefined);
  return data as BotJob;
}

/* ---------------------------------------------------------------------------
   What was held back, and their yes to it
   --------------------------------------------------------------------------- */

/** How long a step waits for their yes. The computer keeps it for a day. */
const WAITS_FOR_YES_MS = 12 * 60 * 60_000;
const MAX_HELD = 10;
const MAX_COMMAND = 2_000;

/** What the computer says it left for their yes. A command is taken whole or not at all: they agree to what they see. */
export function readHeld(value: unknown): HeldStep[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_HELD).flatMap((one: Record<string, unknown> | null) => {
    const id = line(one?.id, 64);
    const why = line(one?.why, 200);
    const command = typeof one?.command === "string" ? one.command.trim() : "";
    return UUID.test(id) && command && command.length <= MAX_COMMAND ? [{ id, why, command }] : [];
  });
}

/** The latest work from this conversation that still waits for their yes. */
async function heldWork(admin: Admin, userId: string, chatId: string, jobId?: string): Promise<BotJob | null> {
  let query = admin.from(JOBS).select("*").eq("user_id", userId).eq("plain_chat_id", chatId).eq("status", "done").not("mac_held", "is", null).gte("finished_at", new Date(Date.now() - WAITS_FOR_YES_MS).toISOString());
  if (jobId) query = query.eq("id", jobId);
  const { data, error } = await query.order("finished_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  return (data as BotJob | null) ?? null;
}

/** What is waiting, to ask them about it again. */
export async function heldSteps(admin: Admin, userId: string, chatId: string, jobId?: string): Promise<HeldStep[]> {
  return (await heldWork(admin, userId, chatId, jobId))?.mac_held ?? [];
}

/** What a job still waits for their yes to, as its card shows it. */
export const waitingOn = (job: Pick<BotJob, "status" | "finished_at" | "mac_held">, now = Date.now()): HeldStep[] =>
  job.status === "done" && job.mac_held?.length && job.finished_at && now - Date.parse(job.finished_at) < WAITS_FOR_YES_MS ? job.mac_held : [];

/** What a step asks for when the app itself does it: a place to look in, or a folder to add. They are shown that, not a command. */
export function askedPlace(command: string): { does: "look" | "add"; place: string } | null {
  const said = /^cd \. && tensor-(look|add-folder) (['"]?)([^'"]+)\2$/.exec(command.trim());
  return said ? { does: said[1] === "look" ? "look" : "add", place: said[3] } : null;
}

/** Answered on the computer itself (the card in the app there), which needs no leave to be asked from anywhere. */
export async function answerMacWork(admin: Admin, userId: string, macId: string, jobId: string, isYes: boolean): Promise<{ ok: true; next?: string } | { ok: false; error: string }> {
  const { data, error } = await admin.from(JOBS).select("*").eq("id", jobId).eq("user_id", userId).eq("mac_id", macId).maybeSingle();
  if (error) throw error;
  const job = data as BotJob | null;
  if (!job) return { ok: false, error: "That is waiting on another of your computers. Answer it there." };
  if (!waitingOn(job).length) return { ok: false, error: "That was answered already, or it is too old. Ask Tensor to do it again." };
  if (isYes) {
    const done = await goAhead(admin, { userId, chatId: job.plain_chat_id, jobId, fromMac: macId });
    return done.ok ? { ok: true, next: done.next } : done;
  }
  const { error: unkept } = await admin.from(JOBS).update({ mac_held: null }).eq("id", jobId).eq("user_id", userId);
  if (unkept) throw unkept;
  return { ok: true };
}

/** They said yes: the computer does what it held back, once, and carries on from there. */
export async function goAhead(admin: Admin, input: { userId: string; chatId: string; jobId?: string; /** Said on that computer itself. */ fromMac?: string }): Promise<{ ok: true; steps: HeldStep[]; next: string } | { ok: false; error: string }> {
  const before = await heldWork(admin, input.userId, input.chatId, input.jobId);
  const steps = before?.mac_held ?? [];
  if (!before?.mac_id || !steps.length) return { ok: false, error: "Nothing is waiting for their yes: it was done already, or it is too old. Nothing was run. Offer to do the work again." };
  const mac = (await listMacs(admin, input.userId)).find((one) => one.id === before.mac_id);
  const isThere = Boolean(mac) && input.fromMac === mac!.id;
  if (!mac || (!mac.anywhere && !isThere)) return { ok: false, error: "That computer takes a yes only on itself: nothing was run, and it still waits. Tell them to press Allow on the card in the Tensor app there, or to turn on From anywhere there (Settings, This computer)." };
  if (!isThere && !isAwake(mac)) return { ok: false, error: `${mac.name} is asleep, offline, or Tensor is closed on it. Nothing was run, and it still waits for their yes: they can say so again once it is awake.` };
  // Said twice, or from two places at once: only the first takes it.
  const { data: mine, error } = await admin.from(JOBS).update({ mac_held: null }).eq("id", before.id).eq("user_id", input.userId).not("mac_held", "is", null).select("id");
  if (error) throw error;
  if (!mine?.length) return { ok: false, error: "They said yes to that already; it is not run twice." };
  const next = await giveJob(admin, { userId: input.userId, plainChatId: input.chatId, macId: mac.id, folder: before.mac_folder ?? "", job: before.job, approved: steps.map((one) => one.id) });
  return { ok: true, steps, next: next.id };
}

/**
 * They want the work on their computer stopped: it is over here at once, and the computer stops when
 * it next says how it is going, within seconds. Nothing more is said in the chat about it.
 */
export async function stopMacWork(admin: Admin, userId: string, jobId?: string): Promise<number> {
  let stopping = admin.from(JOBS).update({ status: "failed", error: "Stopped, as they asked. Files it had changed by then are still changed.", finished_at: new Date().toISOString() }).eq("user_id", userId).eq("status", "running").not("mac_id", "is", null);
  if (jobId) stopping = stopping.eq("id", jobId);
  const { data, error } = await stopping.select("id");
  if (error) throw error;
  return data?.length ?? 0;
}

const STEPS_KEPT = 80;

/** The steps as the app says them, held to the shapes the chat draws. */
export function readSteps(value: unknown): WorkStep[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-STEPS_KEPT).flatMap((one: Record<string, unknown> | null): WorkStep[] => {
    const id = line(one?.id, 120);
    const status = line(one?.status, 20) || "completed";
    if (!one || !id) return [];
    if (one.type === "agentMessage") {
      const text = typeof one.text === "string" ? one.text.trim().slice(0, 1_500) : "";
      return text ? [{ type: "agentMessage", id, text }] : [];
    }
    if (one.type === "commandExecution") {
      const command = line(one.command, 300);
      return command ? [{ type: "commandExecution", id, command, status, exitCode: typeof one.exitCode === "number" ? one.exitCode : null }] : [];
    }
    if (one.type === "fileChange" && Array.isArray(one.changes)) {
      const changes = one.changes.slice(0, 20).flatMap((change: { path?: unknown; kind?: { type?: unknown } } | null) => {
        const path = line(change?.path, 300);
        return path ? [{ path, kind: { type: line(change?.kind?.type, 10) || "update" } }] : [];
      });
      return changes.length ? [{ type: "fileChange", id, status, changes }] : [];
    }
    return [];
  });
}

/** The computer takes a job (true once), or says how it is going (true while it is still wanted). */
export async function takeMacJob(admin: Admin, userId: string, macId: string, jobId: string): Promise<boolean> {
  const now = new Date().toISOString();
  const { data, error } = await admin.from(JOBS).update({ mac_taken_at: now, heartbeat_at: now }).eq("id", jobId).eq("user_id", userId).eq("mac_id", macId).eq("status", "running").is("mac_taken_at", null).select("id");
  if (error) throw error;
  return Boolean(data?.length);
}

export async function keepMacSteps(admin: Admin, userId: string, macId: string, jobId: string, steps: WorkStep[] | null): Promise<boolean> {
  const { data, error } = await admin.from(JOBS).update({ heartbeat_at: new Date().toISOString(), ...(steps ? { steps } : {}) }).eq("id", jobId).eq("user_id", userId).eq("mac_id", macId).eq("status", "running").select("id");
  if (error) throw error;
  return Boolean(data?.length);
}

type Outcome = { done: string } | { failed: string };

/**
 * It is over: what came of it is kept, and Tensor tells them in the conversation. Settled once, so
 * a computer that says so twice, or after it was given up on, posts nothing more.
 */
export async function finishMacJob(admin: Admin, userId: string, jobId: string, outcome: Outcome, macId?: string, held: HeldStep[] = []): Promise<boolean> {
  const over = {
    ...(held.length && "done" in outcome ? { mac_held: held } : {}),
    finished_at: new Date().toISOString(), ...("done" in outcome ? { status: "done", result: outcome.done.slice(0, 20_000) } : { status: "failed", error: outcome.failed.slice(0, 500) }) };
  let settling = admin.from(JOBS).update(over).eq("id", jobId).eq("user_id", userId).eq("status", "running").not("mac_id", "is", null);
  if (macId) settling = settling.eq("mac_id", macId);
  const { data, error } = await settling.select("*").maybeSingle();
  if (error) throw error;
  const job = data as BotJob | null;
  if (!job) return false;
  const { tellInChat } = await import("@/lib/tensor-project-work");
  const mac = held.length && "done" in outcome ? (await listMacs(admin, userId)).find((one) => one.id === job.mac_id) : undefined;
  const canSayYes = mac?.anywhere === true;
  // An app from before the card has nothing to press: there, as before, they are only told of it.
  const asked = mac && (canSayYes || isWide(mac)) ? held : [];
  const confirm = canSayYes ? await import("@/lib/tensor-actions").then(({ sealAction }) => sealAction(admin, job.plain_chat_id, "computer.go_ahead", { job: job.id }, WAITS_FOR_YES_MS)).catch(() => null) : null;
  await tellInChat(admin, job, outcome, "done" in outcome ? outcome.done : null, asked.length ? { steps: asked, confirm } : null);
  return true;
}

const NOT_TAKEN = "Their computer never picked it up: it is asleep, offline, or Tensor is closed on it. Nothing was changed. Say so, and offer to start it once it is awake.";
const WENT_QUIET = "Their computer stopped answering part way: it went to sleep, lost its connection, or Tensor was closed on it. Files it had changed by then are still changed, and may be half done. Say so, and offer to look and carry on once it is awake; do not say it is still going.";

/** Why a job on their computer is over when nothing said so, or null while it may still be going. */
export function macWorkGone(job: Pick<BotJob, "mac_taken_at" | "heartbeat_at" | "started_at">, now = Date.now()): string | null {
  const heard = Date.parse(job.heartbeat_at ?? job.started_at);
  if (!job.mac_taken_at) return now - heard > NOT_TAKEN_MS ? NOT_TAKEN : null;
  return now - heard > WENT_QUIET_MS ? WENT_QUIET : null;
}

/** Work on a computer that went away is said to have stopped, never left looking busy. Run each minute. */
export async function settleQuietMacWork(admin: Admin, now = Date.now()): Promise<number> {
  const { data, error } = await admin.from(JOBS).select("*").eq("status", "running").not("mac_id", "is", null).lt("heartbeat_at", new Date(now - NOT_TAKEN_MS).toISOString()).order("started_at", { ascending: true }).limit(20);
  if (error) throw error;
  let settled = 0;
  for (const job of (data ?? []) as BotJob[]) {
    const why = macWorkGone(job, now);
    if (why && (await finishMacJob(admin, job.user_id, job.id, { failed: why }))) settled += 1;
  }
  return settled;
}

/** What Tensor knows of their computers as it answers: "" when there is nothing to say. */
export function macLine(macs: readonly Mac[], here: string | null, canLink: boolean, now = Date.now()): string {
  const open = reachable(macs, here);
  if (open.length) {
    const list = open
      .map((mac) => `- ${mac.name}${mac.id === here ? " (the one they are writing on)" : ""}, ${isAwake(mac, now) || mac.id === here ? "awake" : "asleep, offline or closed now: nothing can be started on it until it is awake"}. Folders: ${folderNames(mac) || "none yet; they add one with Open folder, in the coding side of the app there"}`)
      .join("\n");
    const wide = open.filter(isWide);
    const anywhere = wide.length
      ? `\nOn ${wide.map((mac) => mac.name).join(" and ")} you can reach the whole computer too, not only those folders: work_on_mac with the folder "Whole computer". Use it to find, open and look at any file of theirs (something on their desktop, a picture, a download, a folder not listed), to tidy or move files, to open or close apps, and to sleep, restart or shut the computer down. How much it asks is theirs to choose on that computer (Settings, This computer: Ask for approval, Approve for me, Bypass permissions): looking in another folder may wait for their yes too, and it is asked here when it does. Never ask for that yes yourself before you start: give it the job. Their passwords, keys, messages, mail and other browsers stay closed. The same work can see and use the browser inside the Tensor app there, where they may have a page open beside this chat: when they speak of a page they have open, ask why something does not show on it, or want something checked or done on it, give that as work on that computer, in the project's folder when the page is that project's (its code and what the page really shows are then looked at together) and as "Whole computer" otherwise. What it does on a page is asked about on that computer itself, as it happens. When they want work done in a folder that is not listed, give it the job as "Whole computer": it finds the folder, asks to add it to Tensor, and goes on inside it. When they speak of a file or a project that is likely on their computer, look there before you ask them to send it, and before the web.`
      : "";
    return `\n\nThey let you work on their own computer (work_on_mac), in the folders they added to Tensor there${wide.length ? "" : " and nowhere else"}, wherever they are talking to you from now:\n${list}${anywhere}\nWhen they ask about a project listed here (how something in it works, what it does, why it breaks), its own code is the truth: look in the folder, and go to the web only for what is not in it. It has their files as they are, also what they have not pushed. When a folder there and a project or repository are the same code, work in the folder while that computer is awake. To them it is one thing, the project, by its name: say where the work is done only when it matters (the computer is asleep, or something there is not pushed). What was held back there is asked about in this chat; when they say yes, call tensor_do with the confirm you were given (without one, tensor_do computer.go_ahead). When they say to stop the work, tensor_do computer.stop at once.`;
  }
  if (canLink) return "\n\nYou can also work on their own computer (its files, the code in its folders, the computer itself), once they turn it on themselves: Settings, This computer, in this app. It is off now. Tell them only when what they ask for is on their computer, and never say you did such work while it is off.";
  const other = macs[0];
  if (other) return `\n\nThey let you work on their computer ${other.name}, but only when they text you from the Tensor app on it: from where they are now you cannot start that work or see its files. When they ask for it here, say so plainly, and that they can allow it from anywhere on that computer: Settings, This computer.`;
  return "";
}

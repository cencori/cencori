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
 * macWork.ts and resources/mac-guard.cjs), so nothing said here can widen it.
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
export type Mac = { id: string; user_id: string; name: string; system: "mac" | "windows" | "linux"; folders: MacFolder[]; seen_at: string };

const line = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** What the app says of itself, or null when it is not that. */
export function readMac(body: unknown): Pick<Mac, "name" | "system" | "folders"> | null {
  const said = body as { name?: unknown; system?: unknown; folders?: unknown } | null;
  const system = said?.system;
  if (system !== "mac" && system !== "windows" && system !== "linux") return null;
  if (!Array.isArray(said?.folders)) return null;
  const folders = said.folders.slice(0, MAX_FOLDERS).flatMap((one: { id?: unknown; name?: unknown } | null) => {
    const id = line(one?.id, 64);
    const name = line(one?.name, 80);
    return id && name ? [{ id, name }] : [];
  });
  return { name: line(said.name, 80) || "their computer", system, folders };
}

export const isAwake = (mac: Pick<Mac, "seen_at">, now = Date.now()) => now - Date.parse(mac.seen_at) < MAC_AWAKE_MS;

/** Their computers that have this on, newest heard from first. */
export async function listMacs(admin: Admin, userId: string): Promise<Mac[]> {
  const { data, error } = await admin.from(MACS).select("*").eq("user_id", userId).order("seen_at", { ascending: false }).limit(10);
  if (error) throw error;
  return (data ?? []) as Mac[];
}

/** The computer is on and awake: kept, and given the work waiting for it. */
export async function hearFromMac(admin: Admin, userId: string, macId: string, said: Pick<Mac, "name" | "system" | "folders">): Promise<{ jobs: { id: string; job: string; folder: string }[] } | null> {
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
  const { data, error: unread } = await admin.from(JOBS).select("id, job, mac_folder").eq("user_id", userId).eq("mac_id", macId).eq("status", "running").is("mac_taken_at", null).order("started_at", { ascending: true }).limit(5);
  if (unread) throw unread;
  return { jobs: ((data ?? []) as { id: string; job: string; mac_folder: string }[]).map((one) => ({ id: one.id, job: one.job, folder: one.mac_folder })) };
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

/** Gives their computer a job; it starts there within a moment, and comes back to this chat. */
export async function startMacWork(
  admin: Admin,
  input: { userId: string; plainChatId: string; macId: string; folder: string; job: string },
): Promise<{ ok: true; job: BotJob; folder: string } | { ok: false; error: string }> {
  const job = input.job.trim().slice(0, 6000);
  if (!job) return { ok: false, error: "Say what the work is." };
  const mac = (await listMacs(admin, input.userId)).find((one) => one.id === input.macId);
  if (!mac) return { ok: false, error: "Working on this computer is not turned on. They turn it on themselves, in the Tensor app here: Settings, This computer." };
  if (!isAwake(mac)) return { ok: false, error: "This computer is not answering just now. Nothing was started. Say so, and offer to try again in a moment." };
  const folder = mac.folders.find((one) => same(one.name, input.folder));
  if (!folder) {
    const names = mac.folders.map((one) => one.name).join(", ");
    return { ok: false, error: `"${input.folder}" is not a folder they added to Tensor on this computer${names ? `. Theirs are: ${names}` : ", and none is added yet"}. They can add it with Open folder, in the coding side of the app. Nothing was started.` };
  }
  const { data, error } = await admin
    .from(JOBS)
    .insert({ bot_id: null, task_id: null, user_id: input.userId, plain_chat_id: input.plainChatId, job, mac_id: mac.id, mac_folder: folder.id, heartbeat_at: new Date().toISOString() })
    .select("*")
    .single();
  if (error) throw error;
  // The computer hears that the conversation changed, and asks for its work then.
  const { updatePlainChat } = await import("@/lib/tensor-chats");
  await updatePlainChat(admin, input.plainChatId, { touch: true }).catch(() => undefined);
  return { ok: true, job: data as BotJob, folder: folder.name };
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
export async function finishMacJob(admin: Admin, userId: string, jobId: string, outcome: Outcome, macId?: string): Promise<boolean> {
  const over = { finished_at: new Date().toISOString(), ...("done" in outcome ? { status: "done", result: outcome.done.slice(0, 20_000) } : { status: "failed", error: outcome.failed.slice(0, 500) }) };
  let settling = admin.from(JOBS).update(over).eq("id", jobId).eq("user_id", userId).eq("status", "running").not("mac_id", "is", null);
  if (macId) settling = settling.eq("mac_id", macId);
  const { data, error } = await settling.select("*").maybeSingle();
  if (error) throw error;
  const job = data as BotJob | null;
  if (!job) return false;
  const { tellInChat } = await import("@/lib/tensor-project-work");
  await tellInChat(admin, job, outcome, "done" in outcome ? outcome.done : null);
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

/** What Tensor knows of their computer as it answers: "" when there is nothing to say. */
export function macLine(macs: readonly Mac[], here: string | null, canLink: boolean, now = Date.now()): string {
  const this_ = here ? macs.find((mac) => mac.id === here) : undefined;
  if (this_) {
    const folders = this_.folders.map((one) => one.name).join(", ");
    return `\n\nThey are on their own computer, ${this_.name}, and have turned on letting you work on it (work_on_mac), in the folders they added to Tensor there and nowhere else: ${folders || "none yet; they add one with Open folder, in the coding side of the app"}. That is code and files kept on this computer, apart from the projects you make for them.`;
  }
  if (canLink) return "\n\nYou can also work in the folders on their own computer, once they turn it on themselves: Settings, This computer, in this app. It is off now. Tell them only when what they ask for is on their computer, and never say you did such work while it is off.";
  const other = macs[0];
  if (other) return `\n\nThey let you work on their computer ${other.name}, but only from the Tensor app on it: from where they are now you cannot start that work or see its files. ${isAwake(other, now) ? "It is awake now." : "It is asleep, offline or closed now."} When they ask for it here, say so plainly and offer to do it when they text you from it.`;
  return "";
}

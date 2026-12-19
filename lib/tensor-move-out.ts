import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import { SandboxMachines } from "@/lib/tensor-agent37";
import { sandboxMachineRequest, type TensorCloudConfig } from "@/lib/tensor-cloud";
import { isMidTurn, type TensorCloudTask } from "@/lib/tensor-cloud-tasks";
import { MOST_BYTES, PIECE_BYTES, reach, readPacked, run, STAGE, unpackScript } from "@/lib/tensor-computer-move";

type Admin = ReturnType<typeof createAdminClient>;
type Client = import("@/lib/tensor-runtime-client").RuntimeClient;

/*
 * Projects back on computers of their own (2026-12-19). A bot's work used to put each project it
 * worked on in a folder of the bot's computer (projects/<name>, lib/tensor-bot-computer.ts). A
 * project is its own computer: its files at the top of it, its preview, publishing and code all
 * working from there, as anywhere else in Tensor. Work on a project now runs on the project's own
 * computer (lib/tensor-project-work.ts), and every project still in a folder is moved out:
 *
 * a computer is made for the project as a new one would be; its folder on the bot's computer
 * (git history included, without what installs and builds make again) and the conversations of
 * its own chats are packed there, carried in pieces through Cencori, and unpacked at the top of
 * the new computer; checked (the same last commit, at least as many files); then the project
 * points at its own computer and its folder on the bot's computer is removed.
 *
 * Moved by the background sweep, one at a time, and at once when someone opens one still in a
 * folder (lib/tensor-cloud-connect.ts), which waits meanwhile.
 */

const TASKS = "tensor_cloud_tasks";
/** A move that started this long ago and never finished is tried again. */
const RETRY_AFTER_MS = 30 * 60_000;
/** While a move is under way, opening the project waits for it. */
export const MOVING_OUT_HOLDS_MS = 15 * 60_000;
const ORIGIN = (process.env.TENSOR_WEB_ORIGIN?.trim() || "https://tensorade.app").replace(/\/+$/, "");

function quote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** A project's folder as the bot's computer keeps them: nothing else is moved or removed. */
function isProjectFolder(folder: string): boolean {
  return /^projects\/[a-z0-9][a-z0-9-]*$/.test(folder);
}

/** Packs the folder as the top of a computer, with its chats' conversations, in pieces. */
export function packFolderScript(folder: string, threads: string[]): string {
  const sessions = threads.filter((id) => /^[0-9a-zA-Z-]+$/.test(id));
  return [
    "set -e",
    `rm -rf ${STAGE}; mkdir -p ${STAGE}`,
    "cd /data",
    `: > ${STAGE}/sessions`,
    ...sessions.map((id) => `find home/sessions -type f -name ${quote(`*${id}*`)} >> ${STAGE}/sessions 2>/dev/null || true`),
    [
      `tar czf ${STAGE}/all.tgz`,
      "--exclude=node_modules --exclude=.next --exclude=.turbo --exclude=.cache --exclude=__pycache__",
      // The folder becomes the top of the new computer's project.
      `--transform=${quote(`s,^repo/${folder},repo,`)}`,
      `repo/${folder}`,
      `-T ${STAGE}/sessions`,
    ].join(" "),
    `cd ${STAGE}; split -b ${PIECE_BYTES} -d -a 4 all.tgz piece.`,
    `stat -c %s all.tgz; sha256sum all.tgz | cut -d' ' -f1; ls piece.* | tr '\\n' ' '`,
  ].join("; ");
}

/** The last commit and how many files there are, without what the pack leaves out. */
export function countScript(path: string): string {
  return (
    `cd ${quote(path)}; (git rev-parse HEAD 2>/dev/null || echo none); ` +
    "find . \\( -name node_modules -o -name .next -o -name .turbo -o -name .cache -o -name __pycache__ \\) -prune -o -type f -print 2>/dev/null | wc -l"
  );
}

export type MoveOutResult = { ok: true; machineId: string; bytes: number; ms: number } | { ok: false; error: string; skipped?: boolean };

/** Whether opening this project should wait: it is being moved onto its own computer. */
export function isMovingOut(task: { host_task_id?: string | null; moving_since?: string | null }, now = Date.now()): boolean {
  if (!task.host_task_id || !task.moving_since) return false;
  const since = Date.parse(task.moving_since);
  return Number.isFinite(since) && now - since < MOVING_OUT_HOLDS_MS;
}

/** Moves one project out of a bot's computer onto a computer of its own. Claimed first, so two servers never move the same one. */
export async function moveOut(admin: Admin, config: TensorCloudConfig, taskId: string): Promise<MoveOutResult> {
  const startedAt = Date.now();
  const { data: claimed, error: claimError } = await admin
    .from(TASKS)
    .update({ moving_since: new Date(startedAt).toISOString() })
    .eq("id", taskId)
    .not("host_task_id", "is", null)
    .not("folder", "is", null)
    .not("status", "in", "(deleted,failed,spare)")
    .or(`moving_since.is.null,moving_since.lt.${new Date(startedAt - RETRY_AFTER_MS).toISOString()}`)
    .select("*")
    .maybeSingle();
  if (claimError) return { ok: false, error: claimError.message };
  if (!claimed) return { ok: false, error: "Not there to move (moved, moving, or not in a folder).", skipped: true };
  const task = claimed as TensorCloudTask & { host_task_id: string; folder: string };
  const log = (step: string, extra: Record<string, unknown> = {}) =>
    console.info("[Tensor Move Out]", { task: task.id, step, seconds: Math.round((Date.now() - startedAt) / 1000), ...extra });
  const machines = new SandboxMachines(config, task.user_id);
  let made: string | null = null;
  let volume: string | null = null;
  let from: Client | null = null;
  let to: Client | null = null;
  try {
    if (!isProjectFolder(task.folder)) throw new Error(`Its folder (${task.folder}) is not one a project is kept in.`);

    // Its own computer, made as a new project's would be.
    const disk = await machines.createVolume(task.id);
    if (!disk.ok) throw new Error(`Its computer's disk could not be made (${disk.status}): ${disk.error}`);
    volume = disk.value.id;
    const created = await machines.create(
      sandboxMachineRequest({ taskId: task.id, userId: task.user_id, volumeId: volume, repositoryUrl: null, repositoryRef: null }, config),
    );
    if (!created.ok) throw new Error(`Its computer could not be made (${created.status}): ${created.error}`);
    made = created.value.id;
    log("made", { machine: made });

    // The bot's computer, woken if it sleeps, and the new one, both reached as Cencori.
    const { connectSandbox } = await import("@/lib/tensor-cloud-connect");
    const { RuntimeClient } = await import("@/lib/tensor-runtime-client");
    const host = await connectSandbox(admin, config, task.user_id, task.host_task_id);
    if (!host.ok) throw new Error(`The computer it is on could not be reached: ${host.error}`);
    from = new RuntimeClient(host.url, ORIGIN);
    [, to] = await Promise.all([from.ready, reach(config, task, made)]);
    log("reached");

    // Its chats' conversations come too, so they go on where they were.
    const { data: chats } = await admin.from("tensor_cloud_chats").select("thread_id").eq("task_id", task.id).not("thread_id", "is", null);
    const threads = ((chats ?? []) as Array<{ thread_id: string }>).map((chat) => chat.thread_id);
    const packed = await run(from, packFolderScript(task.folder, threads), { timeoutMs: 900_000 });
    const pack = packed.exitCode === 0 ? readPacked(packed.stdout) : null;
    if (!pack) throw new Error(`Its files could not be packed: ${(packed.stderr || packed.stdout).slice(-300)}`);
    if (pack.bytes > MOST_BYTES) throw new Error(`Its files are ${Math.round(pack.bytes / 1e6)} MB packed, more than a move carries.`);
    log("packed", { bytes: pack.bytes, pieces: pack.pieces.length, threads: threads.length });
    const staged = await run(to, `rm -rf ${STAGE}; mkdir -p ${STAGE}`, { full: true });
    if (staged.exitCode !== 0) throw new Error(`Its computer could not take the files: ${staged.stderr.slice(-300)}`);
    for (const piece of pack.pieces) {
      const read = await from.request<{ dataBase64: string }>("fs/readFile", { path: `${STAGE}/${piece}` }, 300_000);
      await to.request("fs/writeFile", { path: `${STAGE}/${piece}`, dataBase64: read.dataBase64 }, 300_000);
    }
    const unpacked = await run(to, unpackScript(pack.sha256), { full: true, timeoutMs: 900_000 });
    if (unpacked.exitCode !== 0) throw new Error(`Its files could not be unpacked: ${(unpacked.stderr || unpacked.stdout).slice(-300)}`);

    // Everything there: the same last commit, and no fewer files (a new computer has a few of its own).
    const [there, here] = await Promise.all([run(from, countScript(`/data/repo/${task.folder}`)), run(to, countScript("/data/repo"))]);
    const [thereHead, thereFiles] = there.stdout.trim().split("\n");
    const [hereHead, hereFiles] = here.stdout.trim().split("\n");
    if (thereHead !== hereHead || Number(hereFiles) < Number(thereFiles)) {
      throw new Error(`The files did not all arrive: ${there.stdout.trim().replace(/\n/g, " / ")} there, ${here.stdout.trim().replace(/\n/g, " / ")} here.`);
    }
    void run(from, `rm -rf ${STAGE}`).catch(() => undefined);
    log("checked", { files: hereFiles });

    // The project is its own computer now, unless something changed it meanwhile. A machine it had
    // before it went into the folder is removed a week on (lib/tensor-computer-move.ts).
    const { data: switched, error: switchError } = await admin
      .from(TASKS)
      .update({
        host_task_id: null,
        folder: null,
        machine_id: made,
        volume_id: volume,
        region: created.value.region,
        status: "stopped",
        running_for: null,
        moving_since: null,
        ...(task.machine_id ? { moved_from_machine_id: task.machine_id, moved_from_volume_id: task.volume_id, moved_at: new Date().toISOString() } : {}),
      })
      .eq("id", task.id)
      .eq("host_task_id", task.host_task_id)
      .select("id")
      .maybeSingle();
    if (switchError || !switched) throw new Error(`The project could not be pointed at its computer: ${switchError?.message ?? "it changed meanwhile"}`);
    const moved = made;
    made = volume = null;
    // Its folder on the bot's computer goes; other bots' copies of it were of the folder.
    await run(from, `rm -rf ${quote(`/data/repo/${task.folder}`)}`).catch(() => undefined);
    await admin.from("tensor_project_copies").delete().eq("project_id", task.id);
    from.close();
    to.close();
    from = to = null;
    await machines.stop(moved).catch(() => undefined);
    log("moved", { machine: moved });
    return { ok: true, machineId: moved, bytes: pack.bytes, ms: Date.now() - startedAt };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[Tensor Move Out] Failed; the project stays in its folder", { task: task.id, error: message });
    from?.close();
    to?.close();
    if (made) {
      const removed = await machines.destroy(made).catch((failure: unknown) => ({ ok: false, error: String(failure) }));
      if (!removed.ok) console.error(`[Tensor Move Out] The unused computer ${made} was not removed`, removed);
    }
    // Its disk, unused, goes too (on Agent37 there is none of its own to remove).
    if (volume) await machines.destroyVolume(volume).catch(() => undefined);
    // Left marked: tried again after RETRY_AFTER_MS, not every minute; opening it is not held.
    await admin
      .from(TASKS)
      .update({ moving_since: new Date(Date.now() - MOVING_OUT_HOLDS_MS).toISOString() })
      .eq("id", task.id);
    return { ok: false, error: message };
  }
}

const underWay = new Map<string, Promise<MoveOutResult>>();

/** Starts moving one out, or joins the move already under way on this server. */
export function moveOutNow(admin: Admin, config: TensorCloudConfig, taskId: string): Promise<MoveOutResult> {
  const going = underWay.get(taskId);
  if (going) return going;
  const move = moveOut(admin, config, taskId).finally(() => underWay.delete(taskId));
  underWay.set(taskId, move);
  return move;
}

/** Once a minute (lib/tensor-background-sweep.ts): one project still in a folder, its computer idle, is moved out. */
export async function moveOutNext(admin: Admin, config: TensorCloudConfig): Promise<MoveOutResult | null> {
  if (underWay.size) return null;
  const { data, error } = await admin
    .from(TASKS)
    .select("id, host_task_id")
    .not("host_task_id", "is", null)
    .not("folder", "is", null)
    .not("status", "in", "(deleted,failed,spare)")
    .or(`moving_since.is.null,moving_since.lt.${new Date(Date.now() - RETRY_AFTER_MS).toISOString()}`)
    .order("updated_at", { ascending: false })
    .limit(20);
  if (error) {
    console.error("[Tensor Move Out] Finding projects to move failed", error.message);
    return null;
  }
  const rows = (data ?? []) as Array<{ id: string; host_task_id: string }>;
  if (!rows.length) return null;
  // Not while Tensor is working on that computer: moving waits for a quiet moment.
  const { data: hosts } = await admin.from(TASKS).select("*").in("id", [...new Set(rows.map((row) => row.host_task_id))]);
  const busy = new Set(((hosts ?? []) as TensorCloudTask[]).filter((host) => isMidTurn(host)).map((host) => host.id));
  const next = rows.find((row) => !busy.has(row.host_task_id));
  return next ? moveOutNow(admin, config, next.id) : null;
}

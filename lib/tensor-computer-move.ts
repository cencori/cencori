import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import { AGENT37_DISK, Agent37Machines, isAgent37Machine, SandboxMachines, SCREEN_SINCE_REVISION } from "@/lib/tensor-agent37";
import { sandboxMachineRequest, signGatewayTicket, type TensorCloudConfig } from "@/lib/tensor-cloud";
import { isMidTurn, type TensorCloudTask } from "@/lib/tensor-cloud-tasks";

type Admin = ReturnType<typeof createAdminClient>;
type Client = import("@/lib/tensor-runtime-client").RuntimeClient;
type Exec = { exitCode: number; stdout: string; stderr: string };

/*
 * Moving computers made on Fly to Agent37 (lib/tensor-agent37.ts), where they sleep with their
 * memory kept and wake in a second instead of booting cold for minutes.
 *
 * A move, for one computer that nobody is using: an Agent37 computer is made for the project as a
 * new one would be; the Fly machine is started; the project's files (its folder, git history
 * included, without what builds and installs make again) and Tensor's own (its conversations,
 * AGENTS.md, skills) are packed there and carried across in pieces through Cencori; unpacked and
 * checked; then the project points at the new computer. The Fly machine is stopped and kept, with
 * its volume, for a week (a way back), then removed by the same sweep.
 *
 * Which computers move is TENSOR_MOVE_TO_AGENT37: "all", or project ids while it is tried; unset,
 * none. Only those whose owners get new computers on Agent37 (TENSOR_AGENT37_USERS) are moved.
 */

/** Nobody has used it for this long: moving it interrupts no one. One named by id: a moment. */
const IDLE_MS = 20 * 60_000;
const IDLE_NAMED_MS = 2 * 60_000;
/** A move that started this long ago and never finished (a server gone, a failure) is tried again. */
const RETRY_AFTER_MS = 6 * 60 * 60_000;
/** While a move is under way, opening the project waits for it (lib/tensor-cloud-connect.ts). */
export const MOVING_HOLDS_MS = 30 * 60_000;
/** The Fly machine and volume kept after a move, then removed. */
const KEEP_OLD_MS = 7 * 24 * 60 * 60_000;
/** A cold Fly machine takes minutes before its runtime answers (measured 2026-12-19: 5 min). */
const REACH_WITHIN_MS = 12 * 60_000;
export const PIECE_BYTES = 8 * 1024 * 1024;
export const MOST_BYTES = 1024 * 1024 * 1024;
export const STAGE = "/tmp/tensor-move";

const ORIGIN = (process.env.TENSOR_WEB_ORIGIN?.trim() || "https://tensorade.app").replace(/\/+$/, "");

/** Which computers may move: all, the projects named, or none. */
export function movesWanted(env: Record<string, string | undefined> = process.env): "all" | string[] {
  const value = env.TENSOR_MOVE_TO_AGENT37?.trim() ?? "";
  if (value === "all") return "all";
  return value
    .split(",")
    .map((one) => one.trim())
    .filter(Boolean);
}

/** Whether opening this project should wait: it is being moved right now. */
export function isMoving(
  task: { moving_since?: string | null; moved_at?: string | null; machine_id: string | null; host_task_id?: string | null },
  now = Date.now(),
): boolean {
  if (!task.moving_since || task.host_task_id) return false;
  const since = Date.parse(task.moving_since);
  return Number.isFinite(since) && now - since < MOVING_HOLDS_MS;
}

/** What is packed: everything of the project and of Tensor's own that cannot be made again. */
export const PACK_SCRIPT = [
  "set -e",
  `rm -rf ${STAGE}; mkdir -p ${STAGE}`,
  "cd /data",
  [
    `tar czf ${STAGE}/all.tgz`,
    // Made again by an install or a build: the preview installs what is missing.
    "--exclude=node_modules --exclude=.next --exclude=.turbo --exclude=.cache --exclude=__pycache__",
    // Tensor's own: its settings are written at every start, its logs and databases are its own on
    // the new computer (they are open there), its scratch is scratch.
    "--exclude=home/config.toml --exclude=home/tmp --exclude='home/*.sqlite' --exclude='home/*.sqlite-*'",
    // The screen's browser keeps its sign-ins; its lock names the old machine and would keep it shut.
    "--exclude='home/screen/chromium/Singleton*'",
    // The desktop's folder (its files and folders) comes too, where the computer has one.
    "repo home $(ls -d desktop 2>/dev/null)",
  ].join(" "),
  `cd ${STAGE}; split -b ${PIECE_BYTES} -d -a 4 all.tgz piece.`,
  `stat -c %s all.tgz; sha256sum all.tgz | cut -d' ' -f1; ls piece.* | tr '\\n' ' '`,
].join("; ");

/**
 * What the files are, to tell that they all arrived: git's last commit, and how many files the
 * project and Tensor's conversations hold, leaving out what the pack leaves out. (Tensor's other
 * files are not counted: a new computer has some of its own.)
 */
export const COUNT_SCRIPT =
  "cd /data; (git -C repo rev-parse HEAD 2>/dev/null || echo none); " +
  "find repo home/sessions \\( -name node_modules -o -name .next -o -name .turbo -o -name .cache -o -name __pycache__ \\) -prune -o -type f -print 2>/dev/null | wc -l";

/** Unpacked over the new computer's (empty) project and Tensor's own folder. */
export function unpackScript(sha256: string): string {
  return [
    "set -e",
    `cd ${STAGE}`,
    "cat piece.* > all.tgz",
    `[ "$(sha256sum all.tgz | cut -d' ' -f1)" = "${sha256}" ] || { echo "The files arrived damaged." >&2; exit 3; }`,
    // A new computer's project is an empty git repository: the one carried takes its place.
    "rm -rf /data/repo/.git",
    "tar xzf all.tgz -C /data",
    `rm -rf ${STAGE}`,
  ].join("; ");
}

/** Reads what the pack said: its size, its checksum and its pieces. */
export function readPacked(stdout: string): { bytes: number; sha256: string; pieces: string[] } | null {
  const [size, sha, pieces] = stdout.trim().split("\n").map((line) => line.trim());
  const bytes = Number(size);
  if (!Number.isFinite(bytes) || !/^[0-9a-f]{64}$/.test(sha ?? "")) return null;
  const names = (pieces ?? "").split(/\s+/).filter((name) => /^piece\.\d{4}$/.test(name));
  return names.length ? { bytes, sha256: sha!, pieces: names } : null;
}

export async function reach(config: TensorCloudConfig, task: TensorCloudTask, machineId: string): Promise<Client> {
  const { RuntimeClient } = await import("@/lib/tensor-runtime-client");
  const deadline = Date.now() + REACH_WITHIN_MS;
  let last = "";
  for (;;) {
    const ticket = signGatewayTicket({ userId: task.user_id, taskId: task.id, machineId }, config.ticketSecret);
    const client = new RuntimeClient(`${config.gatewayUrl}/v1/connect?ticket=${encodeURIComponent(ticket)}`, ORIGIN);
    try {
      await client.ready;
      return client;
    } catch (error) {
      client.close();
      last = error instanceof Error ? error.message : String(error);
    }
    if (Date.now() > deadline) throw new Error(`Computer ${machineId} could not be reached: ${last}`);
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
}

export function run(client: Client, command: string, options: { full?: boolean; timeoutMs?: number } = {}): Promise<Exec> {
  const timeoutMs = options.timeoutMs ?? 300_000;
  return client.request<Exec>(
    "command/exec",
    {
      command: ["sh", "-c", command],
      cwd: "/data",
      timeoutMs,
      // Unpacking writes Tensor's own folder and the project's git history, which the usual
      // sandbox keeps a command from touching.
      ...(options.full ? { sandboxPolicy: { type: "dangerFullAccess" } } : {}),
    },
    timeoutMs + 15_000,
  );
}

/**
 * Whether a Fly machine shut itself down because its repository could not be cloned: git's exit
 * code, from the clone its startup makes while there is no project on its disk (entrypoint.sh in the
 * Tensor repo). Nothing to carry, and it never will start. The old machine is still kept a week.
 */
export function neverCloned(machine: { state: string; events?: unknown }): boolean {
  if (machine.state !== "stopped" || !Array.isArray(machine.events)) return false;
  const events = machine.events as { type?: string; timestamp?: number; request?: { exit_event?: { exit_code?: number; requested_stop?: boolean } } }[];
  const last = events.filter((event) => event.type === "exit").sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))[0];
  return last?.request?.exit_event?.exit_code === 128 && last.request.exit_event.requested_stop !== true;
}

export type MoveResult = { ok: true; machineId: string; bytes: number; ms: number } | { ok: false; error: string; skipped?: boolean };

/**
 * Moves one project's computer from Fly to Agent37. Claimed first, so servers side by side never
 * move the same one; a failure leaves the project where it was (the new computer removed).
 */
export function moveToAgent37(admin: Admin, config: TensorCloudConfig, taskId: string): Promise<MoveResult> {
  return move(admin, config, taskId, false);
}

/**
 * Whether this Agent37 computer was made before computers had a screen (an Agent37 computer keeps
 * the template it was made from; a Fly one takes the new image when it wakes). Unknown: no.
 */
export async function lacksScreen(config: TensorCloudConfig, machineId: string | null): Promise<boolean> {
  if (!config.agent37 || !isAgent37Machine(machineId)) return false;
  const revision = await new Agent37Machines(config.agent37).revision(machineId!);
  return revision.ok && revision.value !== null && revision.value < SCREEN_SINCE_REVISION;
}

/**
 * Moves an Agent37 computer made before screens to a new one, made from today's template: the
 * same move as from Fly (its files carried, checked, then switched), the old one kept a week.
 */
export function renewComputer(admin: Admin, config: TensorCloudConfig, taskId: string): Promise<MoveResult> {
  return move(admin, config, taskId, true);
}

const renewing = new Set<string>();

/** A renewal started now and left to run: opening the computer waits for it (isMoving). */
export function renewComputerNow(admin: Admin, config: TensorCloudConfig, taskId: string): void {
  if (renewing.has(taskId)) return;
  renewing.add(taskId);
  void renewComputer(admin, config, taskId)
    .then((result) => {
      if (!result.ok && !result.skipped) console.error("[Tensor Move] Renewing a computer failed", { task: taskId, error: result.error });
    })
    .catch((failure: unknown) => console.error("[Tensor Move] Renewing a computer failed", failure))
    .finally(() => renewing.delete(taskId));
}

/** Carries a computer's files to another and checks they all arrived. Says how many bytes went. */
async function carry(from: Client, to: Client, log: (step: string, extra?: Record<string, unknown>) => void): Promise<number> {
  // Packed there, carried in pieces, unpacked here.
  const packed = await run(from, PACK_SCRIPT, { timeoutMs: 900_000 });
  const pack = packed.exitCode === 0 ? readPacked(packed.stdout) : null;
  if (!pack) throw new Error(`Its files could not be packed: ${(packed.stderr || packed.stdout).slice(-300)}`);
  if (pack.bytes > MOST_BYTES) throw new Error(`Its files are ${Math.round(pack.bytes / 1e6)} MB packed, more than a move carries.`);
  log("packed", { bytes: pack.bytes, pieces: pack.pieces.length });
  const staged = await run(to, `rm -rf ${STAGE}; mkdir -p ${STAGE}`, { full: true });
  if (staged.exitCode !== 0) throw new Error(`The new computer could not take the files: ${staged.stderr.slice(-300)}`);
  for (const piece of pack.pieces) {
    const read = await from.request<{ dataBase64: string }>("fs/readFile", { path: `${STAGE}/${piece}` }, 300_000);
    await to.request("fs/writeFile", { path: `${STAGE}/${piece}`, dataBase64: read.dataBase64 }, 300_000);
  }
  log("carried");
  const unpacked = await run(to, unpackScript(pack.sha256), { full: true, timeoutMs: 900_000 });
  if (unpacked.exitCode !== 0) throw new Error(`Its files could not be unpacked: ${(unpacked.stderr || unpacked.stdout).slice(-300)}`);

  // Everything there: the same last commit, and as many files.
  const [there, here] = await Promise.all([run(from, COUNT_SCRIPT), run(to, COUNT_SCRIPT)]);
  if (there.stdout.trim() !== here.stdout.trim()) {
    throw new Error(`The files did not all arrive: ${there.stdout.trim().replace(/\n/g, " / ")} there, ${here.stdout.trim().replace(/\n/g, " / ")} here.`);
  }
  void run(from, `rm -rf ${STAGE}`).catch(() => undefined);
  log("checked", { files: here.stdout.trim().replace(/\n/g, " / ") });
  return pack.bytes;
}

async function move(admin: Admin, config: TensorCloudConfig, taskId: string, renew: boolean): Promise<MoveResult> {
  if (!config.agent37) return { ok: false, error: "Agent37 is not set up here.", skipped: true };
  const startedAt = Date.now();
  const stale = new Date(startedAt - RETRY_AFTER_MS).toISOString();
  let claim = admin
    .from("tensor_cloud_tasks")
    .update({ moving_since: new Date(startedAt).toISOString() })
    .eq("id", taskId)
    .not("machine_id", "is", null)
    .in("status", ["ready", "stopped"]);
  // From Fly once; a renewal is from Agent37, however it got there. One asked for again right
  // after a failure may try again (it is asked for by someone opening it, not by a sweep).
  claim = renew ? claim.like("machine_id", "z37%") : claim.is("moved_at", null).not("machine_id", "like", "z37%");
  const recent = new Date(startedAt - MOVING_HOLDS_MS).toISOString();
  const { data: claimed, error: claimError } = await claim
    .or(`moving_since.is.null,moving_since.lt.${renew ? recent : stale}`)
    .select("*")
    .maybeSingle();
  if (claimError) return { ok: false, error: claimError.message };
  if (!claimed) return { ok: false, error: "Not there to move (moved, moving, or not where it is moved from).", skipped: true };
  const task = claimed as TensorCloudTask;
  const oldMachine = task.machine_id!;
  const fly = new SandboxMachines(config);
  const agent37 = new Agent37Machines(config.agent37);
  let made: string | null = null;
  let oldWasStarted = false;
  let from: Client | null = null;
  let to: Client | null = null;
  const log = (step: string, extra: Record<string, unknown> = {}) =>
    console.info("[Tensor Move]", { task: task.id, step, seconds: Math.round((Date.now() - startedAt) / 1000), ...extra });
  try {
    // The new computer first: made in a second or two, as a new project's would be.
    const created = await agent37.create(
      sandboxMachineRequest({ taskId: task.id, userId: task.user_id, volumeId: AGENT37_DISK, repositoryUrl: null, repositoryRef: null }, config),
    );
    if (!created.ok) throw new Error(`The Agent37 computer could not be made (${created.status}): ${created.error}`);
    made = created.value.id;
    log("made", { machine: made });

    // The old machine, started if it sleeps, and both reached through the gateway as Cencori.
    const before = await fly.get(oldMachine);
    if (!before.ok) throw new Error(`The old machine could not be read (${before.status}): ${before.error}`);
    if (before.value.state !== "started") {
      const started = await fly.start(oldMachine);
      if (!started.ok) throw new Error(`The old machine could not be started (${started.status}): ${started.error}`);
      oldWasStarted = true;
    }
    const [old, fresh] = await Promise.allSettled([reach(config, task, oldMachine), reach(config, task, made)]);
    if (old.status === "fulfilled") from = old.value;
    if (fresh.status === "fulfilled") to = fresh.value;
    if (fresh.status === "rejected") throw fresh.reason;
    if (old.status === "rejected") {
      // One that never got its repository holds nothing: the project starts empty on the new one.
      const now = task.repository_url ? await fly.get(oldMachine) : null;
      if (!now?.ok || !neverCloned(now.value)) throw old.reason;
      log("empty", { reason: "its repository was never cloned" });
    } else log("reached");

    const bytes = from && to ? await carry(from, to, log) : 0;

    // The project points at its new computer, unless something else changed its machine meanwhile.
    const { data: switched, error: switchError } = await admin
      .from("tensor_cloud_tasks")
      .update({
        machine_id: made,
        volume_id: AGENT37_DISK,
        region: created.value.region,
        moved_at: new Date().toISOString(),
        moved_from_machine_id: oldMachine,
        moved_from_volume_id: task.volume_id,
        moving_since: null,
      })
      .eq("id", task.id)
      .eq("machine_id", oldMachine)
      .select("id, status")
      .maybeSingle();
    if (switchError || !switched) throw new Error(`The project could not be pointed at its new computer: ${switchError?.message ?? "it changed meanwhile"}`);
    made = null;
    const moved = created.value.id;
    from?.close();
    to?.close();
    from = to = null;
    // The Fly machine goes back to sleep, kept a week; the new one sleeps too if nobody had it open.
    const stopped = await fly.stop(oldMachine);
    if (!stopped.ok) console.error(`[Tensor Move] Stopping the old machine ${oldMachine} failed (${stopped.status}): ${stopped.error}`);
    if ((switched as { status: string }).status !== "ready") await agent37.stop(moved).catch(() => undefined);
    log("moved", { machine: moved });
    return { ok: true, machineId: moved, bytes, ms: Date.now() - startedAt };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[Tensor Move] Failed; the computer stays where it was", { task: task.id, renew, error: message });
    from?.close();
    to?.close();
    if (made) {
      const removed = await agent37.destroy(made).catch((failure: unknown) => ({ ok: false, error: String(failure) }));
      if (!removed.ok) console.error(`[Tensor Move] The unused Agent37 computer ${made} was not removed`, removed);
    }
    if (oldWasStarted && task.status !== "ready") await fly.stop(oldMachine).catch(() => undefined);
    // Left marked: tried again after RETRY_AFTER_MS, not every minute; opening it is not held.
    await admin
      .from("tensor_cloud_tasks")
      .update({ moving_since: new Date(Date.now() - MOVING_HOLDS_MS).toISOString() })
      .eq("id", task.id);
    return { ok: false, error: message };
  }
}

let moving = false;

/**
 * Once a minute (lib/tensor-background-sweep.ts): one computer still on Fly that nobody is using
 * is moved, one at a time on each server; and Fly machines kept a week after their move are removed.
 */
export async function moveComputers(admin: Admin, config: TensorCloudConfig): Promise<MoveResult | null> {
  const wanted = movesWanted();
  const agent37 = config.agent37;
  await removeOldMachines(admin, config);
  if (moving || !agent37 || (wanted !== "all" && wanted.length === 0)) return null;
  const now = Date.now();
  let query = admin
    .from("tensor_cloud_tasks")
    .select("*")
    .not("machine_id", "is", null)
    .not("machine_id", "like", "z37%")
    .in("status", ["ready", "stopped"])
    .is("moved_at", null)
    .is("host_task_id", null)
    .or(`moving_since.is.null,moving_since.lt.${new Date(now - RETRY_AFTER_MS).toISOString()}`)
    .order("last_connected_at", { ascending: false, nullsFirst: false })
    .limit(20);
  if (wanted !== "all") query = query.in("id", wanted);
  if (agent37.users !== "all") query = query.in("user_id", agent37.users);
  const { data, error } = await query;
  if (error) {
    console.error("[Tensor Move] Finding computers to move failed", error.message);
    return null;
  }
  const idle = (task: TensorCloudTask) => {
    const used = task.last_connected_at ? Date.parse(task.last_connected_at) : Number.NaN;
    const wait = wanted === "all" ? IDLE_MS : IDLE_NAMED_MS;
    return !isMidTurn(task, now) && (!Number.isFinite(used) || now - used > wait);
  };
  const next = ((data ?? []) as TensorCloudTask[]).find(idle);
  if (!next) return null;
  moving = true;
  try {
    return await moveToAgent37(admin, config, next.id);
  } finally {
    moving = false;
  }
}

/** Fly machines and volumes kept a week after their computer moved: removed. */
async function removeOldMachines(admin: Admin, config: TensorCloudConfig): Promise<void> {
  const { data } = await admin
    .from("tensor_cloud_tasks")
    .select("id, moved_from_machine_id, moved_from_volume_id")
    .not("moved_from_machine_id", "is", null)
    .lt("moved_at", new Date(Date.now() - KEEP_OLD_MS).toISOString())
    .limit(5);
  const fly = new SandboxMachines(config);
  for (const row of (data ?? []) as { id: string; moved_from_machine_id: string; moved_from_volume_id: string | null }[]) {
    const gone = await fly.destroy(row.moved_from_machine_id);
    if (!gone.ok && gone.status !== 404) {
      console.error(`[Tensor Move] Removing Fly machine ${row.moved_from_machine_id} failed (${gone.status}): ${gone.error}`);
      continue;
    }
    if (row.moved_from_volume_id && row.moved_from_volume_id !== AGENT37_DISK) {
      const volume = await fly.destroyVolume(row.moved_from_volume_id);
      if (!volume.ok && volume.status !== 404) {
        console.error(`[Tensor Move] Removing Fly volume ${row.moved_from_volume_id} failed (${volume.status}): ${volume.error}`);
        continue;
      }
    }
    await admin.from("tensor_cloud_tasks").update({ moved_from_machine_id: null, moved_from_volume_id: null }).eq("id", row.id);
  }
}

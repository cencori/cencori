import { createAdminClient } from "@/lib/supabaseAdmin";
import { authenticateTensorDataRequest, isUuid } from "@/lib/tensor-data";
import { effectiveTensorPlan, getOrCreateTensorBillingAccount } from "@/lib/tensor-billing";
import { projectRole, sharedWith, type TeamRole } from "@/lib/tensor-teams";
import {
  type FlyMachines,
  type FlyResult,
  isTaskToken,
  openVariables,
  readTensorCloudConfig,
  gatewayHttpUrl,
  sandboxMachineRequest,
  sealVariables,
  signDeployTicket,
  siteMachineRequest,
  tensorCloudAccess,
  type TensorCloudAccess,
  type TensorCloudConfig,
  type TensorCloudVariable,
  SCHEDULE_TOKEN_PREFIX,
  BACKGROUND_TOKEN_PREFIX,
  CHECK_IN_TOKEN_PREFIX,
  CHANNEL_TOKEN_PREFIX,
  GROUP_TOKEN_PREFIX,
  verifyBackgroundToken,
  verifyCheckInToken,
  verifyChannelToken,
  verifyGroupToken,
  verifyScheduleToken,
  verifyTaskToken,
  siteTokenSha256,
} from "@/lib/tensor-cloud";
import type { AppHosts } from "@/lib/tensor-app-hosts";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * `spare` is a workspace made ahead of time and not yet anybody's chat: a volume and a machine
 * that exists but has never been started. It is invisible everywhere a person looks.
 */
export type TensorCloudTaskStatus =
  | "creating"
  | "ready"
  | "stopped"
  | "failed"
  | "deleted"
  | "spare";

export type TensorCloudTask = {
  id: string;
  user_id: string;
  /** A project living on a bot's computer: that computer, and the project's folder there (lib/tensor-bot-computer.ts). */
  host_task_id?: string | null;
  folder?: string | null;
  title: string | null;
  project_name: string | null;
  repository_url: string | null;
  repository_ref: string | null;
  machine_id: string | null;
  volume_id: string | null;
  /** The sandbox image the machine was created from; a spare on an old image is replaced. */
  image?: string | null;
  region: string | null;
  status: TensorCloudTaskStatus;
  last_connected_at: string | null;
  /** When the project was archived; null or absent for one in use. */
  archived_at?: string | null;
  /** When the project's machine last made a model call (see isMidTurn). */
  last_model_call_at?: string | null;
  /** When a page last saw a turn end in the project. */
  turn_ended_at?: string | null;
  /** Who opened it, while it runs: a team's member, whose one running project it is. */
  running_for?: string | null;
  /** A bot's own computer, or a project (6800_tensor_computers_apart_from_projects.sql). */
  kind?: "project" | "computer";
  /** When it was last in use: opened, moved onto a computer, worked on (7400_tensor_projects_active.sql). */
  active_at?: string | null;
  /**
   * What it is for: a project (the default), or the hidden workspace of a research run started
   * from a plain chat (lib/tensor-research.ts), which is never listed as a project or a chat.
   */
  purpose?: "project" | "research";
  /** Made through a Tensor API key (lib/tensor-api.ts): its own limits, and published without the badge. */
  api_key_id?: string | null;
  /** The Tensor API partner's own id for whoever the project is for. */
  api_external_id?: string | null;
  /** Its computer being moved from Fly to Agent37, since then (9390, lib/tensor-computer-move.ts). */
  moving_since?: string | null;
  /** When its computer moved to Agent37. */
  moved_at?: string | null;
  created_at: string;
  updated_at: string;
};

const TABLE = "tensor_cloud_tasks";

/**
 * The projects running for this person: the ones they opened, their team's included, and their
 * own opened before teams. Each person has one at a time (the database's
 * tensor_cloud_tasks_one_running_per_person_idx), so opening another puts that one to sleep.
 */
export async function listRunningFor(admin: Admin, userId: string): Promise<TensorCloudTask[]> {
  const { data, error } = await admin
    .from(TABLE)
    .select("*")
    .in("status", ["creating", "ready"])
    // Projects only: a bot's computer runs beside them, and is never stopped to make room for one.
    .eq("kind", "project")
    // Nor are projects made through the Tensor API, which have their own limit (makeRoomForApi).
    .is("api_key_id", null)
    .or(`running_for.eq.${userId},and(running_for.is.null,user_id.eq.${userId})`);
  if (error) throw error;
  return (data ?? []) as TensorCloudTask[];
}

/**
 * How many sandboxes one account may have running at once. A sandbox costs money for every second
 * it runs whether or not the agent is doing anything, and that cost is ours, not the plan's.
 *
 * The database holds this to one (tensor_cloud_tasks_one_running_idx); the routes check it first
 * only to say so kindly. Changing the number means changing that index too.
 */
export const MAX_RUNNING_TASKS = 1;

/** Thrown when a write would give an account a second running sandbox. */
export class RunningTaskLimitError extends Error {
  constructor() {
    super("This account already has a running cloud task.");
    this.name = "RunningTaskLimitError";
  }
}

/** Postgres's unique-violation code: here, only the one-running-task index can raise it. */
function isUniqueViolation(error: { code?: string } | null): boolean {
  return error?.code === "23505";
}
/** How many tasks, running or stopped, an account may keep. Each stopped one still holds a disk. */
export const MAX_KEPT_TASKS = 10;

/**
 * How many projects an account can have going at once: projects in use in the last week. A bot's
 * own computer is the bot's (its bots have their own limit), and a project untouched for a week is
 * inactive and does not count until it is used again.
 */
export const MAX_ACTIVE_PROJECTS = 10;
export const ACTIVE_FOR_MS = 7 * 24 * 60 * 60 * 1000;

/** Whether a project counts toward what they can have going: a project, kept, and used this week. */
export function isActiveProject(row: { status: string; created_at: string; kind?: string | null; active_at?: string | null; updated_at?: string | null }, now = Date.now()): boolean {
  if ((row.kind ?? "project") !== "project" || ["failed", "deleted", "spare"].includes(row.status)) return false;
  const used = Date.parse(row.active_at ?? row.updated_at ?? row.created_at);
  return Number.isFinite(used) && used > now - ACTIVE_FOR_MS;
}

/** Refused, with why, when they already have as many projects going as they can; else null. */
export async function activeProjectLimit(admin: Admin, userId: string): Promise<{ ok: false; error: string; code: string } | null> {
  const going = (await listTasks(admin, userId)).filter((row) => isActiveProject(row));
  if (going.length < MAX_ACTIVE_PROJECTS) return null;
  return {
    ok: false,
    error: `They already have ${MAX_ACTIVE_PROJECTS} projects in use this week. One not worked on for 7 days becomes inactive on its own and stops counting; or they can say which to set aside now (archive it), and this one can start.`,
    code: "active_limit",
  };
}

/** Marks a project in use now: it counts again, and is not set aside for another week. */
export async function touchProject(admin: Admin, taskId: string): Promise<void> {
  const { error } = await admin.from(TABLE).update({ active_at: new Date().toISOString() }).eq("id", taskId);
  if (error) console.error("[Tensor Cloud] Marking a project in use failed", error);
}

/** What this account's plan includes of Tensor in the cloud, read fresh: plans lapse. */
export async function readCloudAccess(admin: Admin, userId: string): Promise<TensorCloudAccess> {
  const account = await getOrCreateTensorBillingAccount(admin, userId);
  return tensorCloudAccess(effectiveTensorPlan(account));
}

/**
 * Brings the rows in line with what Fly says is actually running.
 *
 * A sandbox stops itself when it has been idle (see the entrypoint in the Tensor repo), and
 * nothing tells this database. Until it is told, the row still says `ready`: the account's one
 * running slot stays taken by a machine that is off, and its credential stays good. So before any
 * decision that depends on what is running, each `ready` task is checked against its machine.
 *
 * A machine Fly cannot be asked about is left as it is: an outage must not free the slot.
 */
export async function reconcileTasks(
  admin: Admin,
  fly: Pick<FlyMachines, "get">,
  tasks: TensorCloudTask[],
): Promise<TensorCloudTask[]> {
  return Promise.all(
    tasks.map(async (task) => {
      if (task.status !== "ready" || !task.machine_id) return task;
      const machine = await fly.get(task.machine_id);
      const gone = !machine.ok && machine.status === 404;
      const off = machine.ok && ["stopped", "suspended", "destroyed"].includes(machine.value.state);
      if (!gone && !off) return task;
      const status: TensorCloudTaskStatus = gone || (machine.ok && machine.value.state === "destroyed") ? "failed" : "stopped";
      await updateTask(admin, task.id, { status });
      return { ...task, status };
    }),
  );
}

/**
 * A project, as the site lists it: a workspace someone named. It exists from the moment it is
 * created, before any chat is started in it, and keeps existing when its chats are deleted.
 */
export function projectJson(task: TensorCloudTask) {
  return {
    id: task.id,
    name: task.project_name ?? "",
    repositoryUrl: task.repository_url,
    status: task.status,
    archivedAt: task.archived_at ?? null,
    createdAt: task.created_at,
    updatedAt: task.updated_at,
    // A bot's computer (lib/tensor-bots.ts) is a project underneath, not one of theirs to list.
    ...(task.kind === "computer" ? { kind: "computer" as const } : {}),
  };
}

/** The tasks that are projects a person can see: named, and not failed, deleted or spare. */
export function projectsAmong(tasks: TensorCloudTask[]): TensorCloudTask[] {
  return tasks.filter(
    (task) =>
      Boolean(task.project_name) &&
      task.status !== "failed" &&
      task.status !== "deleted" &&
      task.status !== "spare",
  );
}

/**
 * How long after a project's last model call it is still taken to be working, when nothing has
 * said the turn ended. A turn is model calls with the agent's own work between them (a command, a
 * build), so the gap has to cover the longest of those; it is the same quarter hour after which a
 * machine with nothing happening stops itself.
 */
export const WORKING_WINDOW_MS = 15 * 60_000;

/**
 * Whether Tensor is in the middle of a turn in this project.
 *
 * The project's machine is the only thing that makes model calls with its token, and a turn is
 * model calls from start to finish, so: it called recently, and no page has seen the turn end
 * since. Read from the project itself, not from the account's usage reservation: that says a turn
 * is open somewhere on the account but not where, and other things close it (another device
 * releasing stale reservations, a page settling a turn it only thinks has ended), which is how a
 * turn came to be cut off.
 *
 * It errs towards "working": a turn whose end nobody saw (the tab was closed) keeps its project
 * for the rest of the window. That delays opening another project; the other mistake loses work.
 */
export function isMidTurn(
  task: Pick<TensorCloudTask, "last_model_call_at" | "turn_ended_at">,
  now: number = Date.now(),
): boolean {
  const called = task.last_model_call_at ? Date.parse(task.last_model_call_at) : Number.NaN;
  if (!Number.isFinite(called) || now - called > WORKING_WINDOW_MS) return false;
  const ended = task.turn_ended_at ? Date.parse(task.turn_ended_at) : Number.NaN;
  return !(Number.isFinite(ended) && ended >= called);
}

/** Notes that a project's machine has just asked for a model call. */
export async function noteModelCall(admin: Admin, taskId: string): Promise<void> {
  const { error } = await admin.from(TABLE).update({ last_model_call_at: new Date().toISOString() }).eq("id", taskId);
  if (error) throw error;
}

/** Notes that a turn in a project has been seen to end. */
export async function noteTurnEnded(admin: Admin, taskId: string): Promise<void> {
  const { error } = await admin.from(TABLE).update({ turn_ended_at: new Date().toISOString() }).eq("id", taskId);
  if (error) throw error;
}

/**
 * Frees the account's running slot for the task about to start or wake.
 *
 * People are not shown sandboxes and are not asked to manage them: opening one conversation while
 * another's machine is still up should simply work. So the other machine is put to sleep, which
 * loses nothing (its files and conversation are on its volume) unless Tensor is mid-turn there
 * (isMidTurn). That is the one case this refuses, by returning false: a turn must not be cut off
 * because the person looked at something else.
 *
 * `tasks` must already be reconciled against Fly.
 */
export async function makeRoomFor(
  admin: Admin,
  fly: Pick<FlyMachines, "stop">,
  tasks: TensorCloudTask[],
  exceptTaskId: string | null,
): Promise<boolean> {
  const running = tasks.filter(
    (task) => task.id !== exceptTaskId && (task.status === "ready" || task.status === "creating"),
  );
  if (running.length === 0) return true;
  // Asked of the very machines that would be stopped.
  if (running.some((task) => isMidTurn(task))) return false;

  for (const task of running) {
    // Marked first, so its credential is refused from now on and the slot is free even if the
    // machine is slow to stop; it stops itself when idle in any case.
    await updateTask(admin, task.id, { status: "stopped" });
    if (task.machine_id) {
      const stopped = await fly.stop(task.machine_id);
      if (!stopped.ok) {
        console.error(
          `[Tensor Cloud] Putting sandbox ${task.machine_id} of task ${task.id} to sleep failed (${stopped.status}): ${stopped.error}`,
        );
      }
    }
  }
  return true;
}

/** Projects made through the Tensor API an account may have running at once. */
export const API_RUNNING_MAX = 5;

/**
 * Room for one more running project made through the Tensor API: under the limit, nothing is
 * done; at it, the one used longest ago that is not mid-turn is put to sleep. False when every
 * one is mid-turn (a turn waiting for room is asked again, lib/tensor-background-turn.ts).
 */
export async function makeRoomForApi(
  admin: Admin,
  fly: Pick<FlyMachines, "stop">,
  userId: string,
  exceptTaskId: string | null,
): Promise<boolean> {
  const { data, error } = await admin
    .from(TABLE)
    .select("*")
    .eq("user_id", userId)
    .not("api_key_id", "is", null)
    .in("status", ["creating", "ready"]);
  if (error) throw error;
  const running = ((data ?? []) as TensorCloudTask[]).filter((task) => task.id !== exceptTaskId);
  if (running.length < API_RUNNING_MAX) return true;
  const idle = running
    .filter((task) => !isMidTurn(task))
    .sort((a, b) => Date.parse(a.last_connected_at ?? a.created_at) - Date.parse(b.last_connected_at ?? b.created_at));
  const toStop = idle.slice(0, running.length - API_RUNNING_MAX + 1);
  if (toStop.length < running.length - API_RUNNING_MAX + 1) return false;
  for (const task of toStop) {
    await updateTask(admin, task.id, { status: "stopped" });
    if (task.machine_id) {
      const stopped = await fly.stop(task.machine_id);
      if (!stopped.ok) console.error(`[Tensor Cloud] Putting API sandbox ${task.machine_id} to sleep failed (${stopped.status}): ${stopped.error}`);
    }
  }
  return true;
}

/** What the site is shown of a task. Never the machine: the browser has no use for where it runs. */
export function taskJson(task: TensorCloudTask) {
  return {
    id: task.id,
    title: task.title,
    projectName: task.project_name,
    repositoryUrl: task.repository_url,
    repositoryRef: task.repository_ref,
    status: task.status,
    createdAt: task.created_at,
    updatedAt: task.updated_at,
  };
}

export async function listTasks(admin: Admin, userId: string): Promise<TensorCloudTask[]> {
  const { data, error } = await admin
    .from(TABLE)
    .select("*")
    .eq("user_id", userId)
    .neq("status", "deleted")
    .neq("status", "spare")
    .neq("purpose", "research")
    // Projects made through the Tensor API are the partner's product's, not shown on the website.
    .is("api_key_id", null)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw error;
  return (data ?? []) as TensorCloudTask[];
}

/**
 * A task this person may open, or null: one they cannot is indistinguishable from none. Their own,
 * or one of a team they are in (lib/tensor-teams.ts). The task's user_id stays its owner's: what
 * the project runs as, pays with and connects through.
 */
export async function readTask(
  admin: Admin,
  userId: string,
  taskId: unknown,
): Promise<TensorCloudTask | null> {
  return (await readTaskWithRole(admin, userId, taskId))?.task ?? null;
}

/** As readTask, with this person's role in the team that owns it ("owner" for their own). */
export async function readTaskWithRole(
  admin: Admin,
  userId: string,
  taskId: unknown,
): Promise<{ task: TensorCloudTask; role: TeamRole } | null> {
  if (!isUuid(taskId)) return null;
  const { data, error } = await admin
    .from(TABLE)
    .select("*")
    .eq("id", taskId)
    .neq("status", "deleted")
    .maybeSingle();
  if (error) throw error;
  const task = (data as TensorCloudTask | null) ?? null;
  if (!task) return null;
  // Their own, without asking who it is shared with: the usual case, and the quick one.
  if (task.user_id === userId) return { role: "owner", task };
  const role = await projectRole(admin, task, userId);
  return role ? { role, task } : null;
}

/**
 * Every task this person may open: their own and those shared with them, newest first. Limits
 * that belong to an account (how many it keeps, what it runs) count only its own: listTasks.
 */
export async function listAccessibleTasks(admin: Admin, userId: string): Promise<TensorCloudTask[]> {
  const shared = (await sharedWith(admin, userId)).map((one) => one.taskId);
  const own = admin
    .from(TABLE)
    .select("*")
    .eq("user_id", userId)
    .neq("status", "deleted")
    .neq("status", "spare")
    .neq("purpose", "research")
    .is("api_key_id", null)
    .order("created_at", { ascending: false })
    .limit(200);
  const others = shared.length
    ? admin.from(TABLE).select("*").in("id", shared).neq("status", "deleted")
    : Promise.resolve({ data: [], error: null });
  const [mine, theirs] = await Promise.all([own, others]);
  if (mine.error) throw mine.error;
  if (theirs.error) throw theirs.error;
  return [...((mine.data ?? []) as TensorCloudTask[]), ...((theirs.data ?? []) as TensorCloudTask[])].sort((a, b) =>
    b.created_at.localeCompare(a.created_at),
  );
}

export async function insertTask(
  admin: Admin,
  input: {
    userId: string;
    title: string | null;
    projectName: string | null;
    repositoryUrl: string | null;
    repositoryRef: string | null;
    /** A team member making a project in the team: the project's running slot is theirs. */
    runningFor?: string | null;
    /** A bot's own computer rather than a project (6800_tensor_computers_apart_from_projects.sql). */
    kind?: "project" | "computer";
    /** Made through this Tensor API key. */
    apiKeyId?: string | null;
  },
): Promise<TensorCloudTask> {
  const { data, error } = await admin
    .from(TABLE)
    .insert({
      user_id: input.userId,
      ...(input.kind === "computer" ? { kind: "computer" } : {}),
      ...(input.apiKeyId ? { api_key_id: input.apiKeyId } : {}),
      ...(input.runningFor && input.runningFor !== input.userId ? { running_for: input.runningFor } : {}),
      title: input.title,
      project_name: input.projectName,
      repository_url: input.repositoryUrl,
      repository_ref: input.repositoryRef,
    })
    .select("*")
    .single();
  if (isUniqueViolation(error)) throw new RunningTaskLimitError();
  if (error) throw error;
  return data as TensorCloudTask;
}

export async function updateTask(
  admin: Admin,
  taskId: string,
  patch: Partial<Pick<
    TensorCloudTask,
    "machine_id" | "volume_id" | "region" | "status" | "last_connected_at" | "project_name" | "archived_at" | "running_for"
  >>,
): Promise<void> {
  const { error } = await admin
    .from(TABLE)
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", taskId);
  if (isUniqueViolation(error)) throw new RunningTaskLimitError();
  if (error) throw error;
}

/* ---------------------------------------------------------------------------
   Spares

   Making a workspace takes many seconds: a volume, a machine, an image to unpack. Nobody should
   watch that happen after pressing send. So each account that can use the web keeps one spare:
   made in the background, never started, costing only its small disk. A new chat claims it and
   starts it (about two seconds), and the next spare is made behind it.
   --------------------------------------------------------------------------- */

async function readSpare(admin: Admin, userId: string): Promise<TensorCloudTask | null> {
  const { data, error } = await admin
    .from(TABLE)
    .select("*")
    .eq("user_id", userId)
    .eq("status", "spare")
    .maybeSingle();
  if (error) throw error;
  return (data as TensorCloudTask | null) ?? null;
}

/**
 * Makes sure the account has a usable spare. Meant to run after a response has been sent.
 *
 * A spare that was only half made, or was made from an image that is no longer the current one,
 * is destroyed and replaced. Two calls at once cannot both make one: the row comes first, and the
 * database allows an account a single spare.
 */
export async function ensureSpare(
  admin: Admin,
  fly: Pick<FlyMachines, "create" | "createVolume" | "destroy" | "destroyVolume">,
  config: TensorCloudConfig,
  userId: string,
): Promise<void> {
  const existing = await readSpare(admin, userId);
  if (existing?.machine_id && existing.image === config.sandboxImage) return;
  if (existing) {
    // Mid-creation by another request, most likely: give it time before calling it abandoned.
    if (Date.now() - new Date(existing.created_at).getTime() < 2 * 60 * 1000) return;
    await destroyTask(admin, fly, existing);
  }

  const { data, error } = await admin
    .from(TABLE)
    .insert({ user_id: userId, status: "spare", image: config.sandboxImage })
    .select("*")
    .single();
  if (isUniqueViolation(error)) return;
  if (error) throw error;
  const spare = data as TensorCloudTask;

  const volume = await fly.createVolume(spare.id);
  if (!volume.ok) {
    console.error(`[Tensor Cloud] Creating a spare volume failed (${volume.status}): ${volume.error}`);
    await destroyTask(admin, fly, spare);
    return;
  }
  await updateTask(admin, spare.id, { volume_id: volume.value.id });

  const machine = await fly.create(
    sandboxMachineRequest(
      {
        taskId: spare.id,
        userId,
        volumeId: volume.value.id,
        repositoryUrl: null,
        repositoryRef: null,
        launch: false,
      },
      config,
    ),
  );
  if (!machine.ok) {
    console.error(`[Tensor Cloud] Creating a spare sandbox failed (${machine.status}): ${machine.error}`);
    await destroyTask(admin, fly, { ...spare, volume_id: volume.value.id });
    return;
  }
  await updateTask(admin, spare.id, { machine_id: machine.value.id, region: machine.value.region });
}

/**
 * Starts the account's spare, if it has one: called when someone begins to type, so that the
 * machine is up by the time they send. An unused one stops itself when idle, like any other.
 */
export async function warmSpare(
  admin: Admin,
  fly: Pick<FlyMachines, "start">,
  config: TensorCloudConfig,
  userId: string,
): Promise<boolean> {
  const spare = await readSpare(admin, userId);
  if (!spare?.machine_id || spare.image !== config.sandboxImage) return false;
  const started = await fly.start(spare.machine_id);
  return started.ok;
}

/**
 * Turns the account's spare into a chat's workspace, or returns null when there is none to use.
 *
 * The update names the status it expects, so two chats started at once cannot both take the same
 * spare: one gets the row, the other gets null and has a workspace made the slow way.
 */
export async function claimSpare(
  admin: Admin,
  config: TensorCloudConfig,
  input: { userId: string; title: string | null; projectName: string | null },
): Promise<TensorCloudTask | null> {
  const now = new Date().toISOString();
  const { data, error } = await admin
    .from(TABLE)
    .update({
      status: "ready",
      title: input.title,
      project_name: input.projectName,
      created_at: now,
      updated_at: now,
    })
    .eq("user_id", input.userId)
    .eq("status", "spare")
    .eq("image", config.sandboxImage)
    .not("machine_id", "is", null)
    .select("*")
    .maybeSingle();
  if (isUniqueViolation(error)) throw new RunningTaskLimitError();
  if (error) throw error;
  return (data as TensorCloudTask | null) ?? null;
}

/* ---------------------------------------------------------------------------
   Chats

   A task is the workspace; a chat is one conversation in it. A plain chat is a task with a single
   chat. A project is a task with a name, and can hold several: they share its files, and each is
   its own thread in the agent runtime.
   --------------------------------------------------------------------------- */

const CHATS = "tensor_cloud_chats";

/** How many chats one project may hold. Each is cheap, but the list has to stay usable. */
export const MAX_CHATS_PER_TASK = 50;

export type TensorCloudChat = {
  id: string;
  task_id: string;
  user_id: string;
  title: string | null;
  thread_id: string | null;
  /** When the chat was archived; null or absent for one in use. */
  archived_at?: string | null;
  created_at: string;
  updated_at: string;
};

/** What the site is shown of a chat: the conversation, and the workspace it is in. */
export function chatJson(chat: TensorCloudChat, task: TensorCloudTask) {
  return {
    id: chat.id,
    taskId: task.id,
    title: chat.title,
    threadId: chat.thread_id,
    archivedAt: chat.archived_at ?? null,
    projectName: task.project_name,
    // On a bot's computer: its folder there, where its files, preview and publishing are.
    projectFolder: task.host_task_id && task.folder ? task.folder : null,
    repositoryUrl: task.repository_url,
    status: task.status,
    createdAt: chat.created_at,
    updatedAt: chat.updated_at,
  };
}

/** The runtime's thread ids are UUIDs; anything else is not one and is never stored. */
export function isThreadId(value: unknown): value is string {
  return isUuid(value);
}

export async function insertChat(
  admin: Admin,
  input: { id?: string; taskId: string; userId: string; title: string | null },
): Promise<TensorCloudChat> {
  const { data, error } = await admin
    .from(CHATS)
    .insert({
      ...(input.id ? { id: input.id } : {}),
      task_id: input.taskId,
      user_id: input.userId,
      title: input.title,
    })
    .select("*")
    .single();
  if (error) throw error;
  return data as TensorCloudChat;
}

/**
 * The account's chats, newest first, each with its task; chats of failed tasks are left out.
 *
 * A task with no chat at all gets its first one here, under the task's own id. That is every
 * task made before chats were rows of their own that the migration could not see, and it is what
 * keeps the address of an existing chat working.
 */
export async function listChats(
  admin: Admin,
  userId: string,
  tasks: TensorCloudTask[],
): Promise<Array<{ chat: TensorCloudChat; task: TensorCloudTask }>> {
  const live = tasks.filter(
    (task) => task.status !== "failed" && task.status !== "deleted" && task.status !== "spare",
  );
  if (live.length === 0) return [];
  const byId = new Map(live.map((task) => [task.id, task]));

  const { data, error } = await admin
    .from(CHATS)
    .select("*")
    .eq("user_id", userId)
    .in("task_id", [...byId.keys()])
    .order("updated_at", { ascending: false })
    .limit(MAX_KEPT_TASKS * MAX_CHATS_PER_TASK);
  if (error) throw error;
  const chats = (data ?? []) as TensorCloudChat[];

  // A bot's own conversation is always listed, however long since it was used: the newest chats
  // above are capped, and a bot opened from the rail must never read as a chat that does not exist.
  try {
    const listed = new Set(chats.map((chat) => chat.id));
    const { data: homes } = await admin.from("tensor_bots").select("chat_id, archived_at").eq("user_id", userId);
    const missing = ((homes ?? []) as Array<{ chat_id: string | null; archived_at: string | null }>)
      .filter((row) => row.chat_id && !row.archived_at && !listed.has(row.chat_id))
      .map((row) => row.chat_id as string);
    if (missing.length) {
      const { data: more } = await admin.from(CHATS).select("*").eq("user_id", userId).in("id", missing);
      chats.push(...((more ?? []) as TensorCloudChat[]).filter((chat) => byId.has(chat.task_id)));
    }
  } catch (error) {
    // Best effort: the list stands without them.
    console.error("[Tensor Cloud] Listing bots' conversations failed", error);
  }

  const covered = new Set(chats.map((chat) => chat.task_id));
  for (const task of live) {
    // A team's project this person has not chatted in yet has no chat of theirs, and gets none
    // here: the first chat under the task's own id is its owner's.
    if (covered.has(task.id) || task.user_id !== userId) continue;
    const { data: made, error: failed } = await admin
      .from(CHATS)
      .upsert(
        {
          id: task.id,
          task_id: task.id,
          user_id: userId,
          title: task.title,
          created_at: task.created_at,
          updated_at: task.updated_at,
        },
        { onConflict: "id" },
      )
      .select("*")
      .single();
    if (failed) throw failed;
    chats.push(made as TensorCloudChat);
  }

  return chats
    .sort((left, right) => right.updated_at.localeCompare(left.updated_at))
    .map((chat) => ({ chat, task: byId.get(chat.task_id) as TensorCloudTask }));
}

/** One of this account's chats, or null: another account's chat is indistinguishable from none. */
export async function readChat(
  admin: Admin,
  userId: string,
  chatId: unknown,
): Promise<TensorCloudChat | null> {
  if (!isUuid(chatId)) return null;
  const { data, error } = await admin
    .from(CHATS)
    .select("*")
    .eq("id", chatId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return (data as TensorCloudChat | null) ?? null;
}

export async function countChats(admin: Admin, taskId: string): Promise<number> {
  const { count, error } = await admin
    .from(CHATS)
    .select("id", { count: "exact", head: true })
    .eq("task_id", taskId);
  if (error) throw error;
  return count ?? 0;
}

/**
 * Records which runtime thread a chat is, the first time it is known.
 *
 * Set once: the page reports it after the chat's first message creates the thread, and a chat
 * never becomes a different conversation afterwards. A second report is ignored, not an error.
 */
export async function setChatThread(admin: Admin, chatId: string, threadId: string): Promise<void> {
  const { error } = await admin
    .from(CHATS)
    .update({ thread_id: threadId, updated_at: new Date().toISOString() })
    .eq("id", chatId)
    .is("thread_id", null);
  if (error) throw error;
}

/** Puts a chat away, or brings it back. Nothing in it changes; only whether it is listed. */
export async function setChatArchived(admin: Admin, chatId: string, archived: boolean): Promise<void> {
  const { error } = await admin
    .from(CHATS)
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .eq("id", chatId);
  if (error) throw error;
}

/** Gives a chat a new name. Only what it is called changes, not when it was last used. */
export async function setChatTitle(admin: Admin, chatId: string, title: string): Promise<void> {
  const { error } = await admin.from(CHATS).update({ title }).eq("id", chatId);
  if (error) throw error;
}

/** Moves a chat to the top of the list: something just happened in it. */
export async function touchChat(admin: Admin, chatId: string): Promise<void> {
  const { error } = await admin
    .from(CHATS)
    .update({ updated_at: new Date().toISOString() })
    .eq("id", chatId);
  if (error) throw error;
}

export async function deleteChatRow(admin: Admin, chatId: string): Promise<void> {
  const { error } = await admin.from(CHATS).delete().eq("id", chatId);
  if (error) throw error;
}

/** Every chat of a task. Tasks are marked deleted, not removed, so their chats go explicitly. */
export async function deleteChatsOfTask(admin: Admin, taskId: string): Promise<void> {
  const { error } = await admin.from(CHATS).delete().eq("task_id", taskId);
  if (error) throw error;
}

/* ---------------------------------------------------------------------------
   Deployments: the address a project is published at
   --------------------------------------------------------------------------- */

const DEPLOYMENTS = "tensor_cloud_deployments";

export type TensorCloudDeployment = {
  task_id: string;
  user_id: string;
  name: string;
  created_at: string;
  updated_at: string;
  published_at: string | null;
  /** What is being served under the name: files the gateway keeps, or a program on a machine. */
  kind: "static" | "app";
  /** The machine a published app runs on, and its disk. Null for a project that has none. */
  machine_id: string | null;
  volume_id: string | null;
  /** When the owner's plan stopped including this app, and when they were warned it will go. */
  paused_at?: string | null;
  pause_warned_at?: string | null;
  /** While its app is being moved to a shared machine, and what it left on Fly (lib/tensor-site-move.ts). */
  moving_since?: string | null;
  moved_at?: string | null;
  moved_from_machine_id?: string | null;
  moved_from_volume_id?: string | null;
};

export function deploymentJson(deployment: TensorCloudDeployment) {
  return {
    name: deployment.name,
    kind: deployment.kind ?? "static",
    publishedAt: deployment.published_at,
    updatedAt: deployment.updated_at,
    // A paused app: since when, and when it will be deleted if nothing changes.
    pausedAt: deployment.paused_at ?? null,
    deletesAt: deployment.kind === "app" && deployment.paused_at ? pauseDeletesAt(deployment.paused_at) : null,
  };
}

export async function readDeployment(admin: Admin, taskId: string): Promise<TensorCloudDeployment | null> {
  const { data, error } = await admin.from(DEPLOYMENTS).select("*").eq("task_id", taskId).maybeSingle();
  if (error) throw error;
  return (data as TensorCloudDeployment | null) ?? null;
}

/** The project holding a site's name, when it is one of this person's: its id and name. */
export async function siteNameHolder(admin: Admin, name: string, userId: string): Promise<{ id: string; name: string } | null> {
  const { data } = await admin.from(DEPLOYMENTS).select("task_id, user_id").eq("name", name).maybeSingle();
  const row = data as { task_id: string; user_id: string } | null;
  if (!row || row.user_id !== userId) return null;
  const { data: task } = await admin.from(TABLE).select("id, project_name").eq("id", row.task_id).maybeSingle();
  const found = task as { id: string; project_name: string | null } | null;
  return found ? { id: found.id, name: found.project_name ?? "Untitled project" } : null;
}

/** Whether a name is free, or already this project's own. */
export async function siteNameAvailable(admin: Admin, name: string, taskId: string): Promise<boolean> {
  const { data, error } = await admin.from(DEPLOYMENTS).select("task_id").eq("name", name).maybeSingle();
  if (error) throw error;
  return !data || (data as { task_id: string }).task_id === taskId;
}

/**
 * Gives a project a name, or changes the one it has. "taken" when another project holds it: the
 * database's own rule (one row per name) decides, so two claims at once cannot both win.
 */
export async function claimSiteName(
  admin: Admin,
  task: Pick<TensorCloudTask, "id" | "user_id">,
  name: string,
): Promise<TensorCloudDeployment | "taken"> {
  const { data, error } = await admin
    .from(DEPLOYMENTS)
    .upsert(
      { task_id: task.id, user_id: task.user_id, name, updated_at: new Date().toISOString() },
      { onConflict: "task_id" },
    )
    .select("*")
    .single();
  // 23505: a unique rule was broken, and the only one a claim can break is the name's.
  if (error) {
    if ((error as { code?: string }).code === "23505") return "taken";
    throw error;
  }
  return data as TensorCloudDeployment;
}

/** Records that what is served under a project's name has just been replaced, and as what. */
export async function markPublished(
  admin: Admin,
  taskId: string,
  kind: "static" | "app" = "static",
): Promise<TensorCloudDeployment | null> {
  const now = new Date().toISOString();
  const { data, error } = await admin
    .from(DEPLOYMENTS)
    .update({ published_at: now, updated_at: now, kind })
    .eq("task_id", taskId)
    .select("*")
    .maybeSingle();
  if (error) throw error;
  return (data as TensorCloudDeployment | null) ?? null;
}

/** How many machines for published apps an account holds, not counting one project's own. */
export async function countSiteMachines(admin: Admin, userId: string, exceptTaskId: string): Promise<number> {
  const { count, error } = await admin
    .from(DEPLOYMENTS)
    .select("task_id", { count: "exact", head: true })
    .eq("user_id", userId)
    .not("machine_id", "is", null)
    .neq("task_id", exceptTaskId);
  if (error) throw error;
  return count ?? 0;
}

type SitesFly = Pick<FlyMachines, "create" | "createSiteVolume" | "destroy" | "destroyVolume" | "get" | "update"> & { hosts?: AppHosts | null };
type SitesRemover = Pick<FlyMachines, "destroy" | "destroyVolume"> & { hosts?: Pick<AppHosts, "remove"> | null };

/** A deployment on a shared machine (lib/tensor-app-hosts.ts), which is never destroyed for one app. */
const onSharedMachine = (machineId: string | null | undefined): machineId is string => typeof machineId === "string" && machineId.startsWith("z37");
/** Stands in for a disk of its own: an app's disk on a shared machine comes and goes with its place there. */
const SHARED_DISK = "agent37-disk";

/**
 * The machine a project's app is published to, made the first time it is needed. A machine that
 * is on record but that Fly no longer has (it was removed by hand, or its host was lost) is made
 * again on the disk it had, so the app's data survives it.
 *
 * An app that has no machine is given a place on a shared one, where Agent37 is set up.
 */
export async function ensureSiteMachine(
  admin: Admin,
  fly: SitesFly,
  config: TensorCloudConfig,
  deployment: TensorCloudDeployment,
  /** The size of disk the owner's plan gives an app. Only used when the disk is first made. */
  volumeGb: number,
): Promise<{ ok: true; machineId: string } | { ok: false; error: string }> {
  const app = { taskId: deployment.task_id, tokenSha256: siteTokenSha256(config.sandboxTokenSecret, deployment.task_id), diskGb: volumeGb };
  if (onSharedMachine(deployment.machine_id)) {
    if (!fly.hosts) return { ok: false, error: "This app is on Agent37, which is not set up here." };
    const kept = await fly.hosts.keep(deployment.machine_id, app);
    return kept.ok ? { ok: true, machineId: deployment.machine_id } : { ok: false, error: kept.error };
  }
  if (deployment.machine_id) {
    const found = await fly.get(deployment.machine_id);
    if (found.ok) {
      // A machine made from an older image is moved to the current one, on the same disk: what
      // runs an app (cloud/site) changes, and an app published before must keep up with it.
      if (deployment.volume_id && found.value.config?.image && found.value.config.image !== config.sitesImage) {
        const moved = await fly.update(
          deployment.machine_id,
          siteMachineRequest({ taskId: deployment.task_id, userId: deployment.user_id, volumeId: deployment.volume_id }, config),
        );
        if (!moved.ok) return { ok: false, error: moved.error };
      }
      return { ok: true, machineId: deployment.machine_id };
    }
    // Anything but "there is no such machine" is Fly being unreachable: not a reason to make another.
    if (found.status !== 404) return { ok: false, error: found.error };
  }
  if (fly.hosts) {
    const placed = await fly.hosts.place(app);
    if (!placed.ok) return { ok: false, error: placed.error };
    const { error } = await admin
      .from(DEPLOYMENTS)
      .update({
        machine_id: placed.value,
        volume_id: SHARED_DISK,
        updated_at: new Date().toISOString(),
        // A disk whose machine is gone from Fly is kept a week, as one that moved is, then removed.
        ...(deployment.volume_id ? { moved_from_volume_id: deployment.volume_id, moved_at: new Date().toISOString() } : {}),
      })
      .eq("task_id", deployment.task_id);
    if (error) throw error;
    return { ok: true, machineId: placed.value };
  }

  let volumeId = deployment.volume_id;
  if (!volumeId) {
    const volume = await fly.createSiteVolume(deployment.task_id, volumeGb);
    if (!volume.ok) return { ok: false, error: volume.error };
    volumeId = volume.value.id;
    // Written down at once: a disk that is paid for must never be one nobody remembers.
    const { error } = await admin.from(DEPLOYMENTS).update({ volume_id: volumeId }).eq("task_id", deployment.task_id);
    if (error) throw error;
  }
  const machine = await fly.create(
    siteMachineRequest({ taskId: deployment.task_id, userId: deployment.user_id, volumeId }, config),
  );
  if (!machine.ok) return { ok: false, error: machine.error };
  const { error } = await admin
    .from(DEPLOYMENTS)
    .update({ machine_id: machine.value.id, updated_at: new Date().toISOString() })
    .eq("task_id", deployment.task_id);
  if (error) throw error;
  return { ok: true, machineId: machine.value.id };
}

/**
 * Hands a published app's machine the project's environment variables, through the gateway,
 * which wakes it if it is asleep. The app is restarted with them. True when the machine took them.
 */
export async function giveSiteVariables(
  config: TensorCloudConfig,
  deployment: Pick<TensorCloudDeployment, "task_id" | "user_id" | "name">,
  machineId: string,
  variables: TensorCloudVariable[],
  fetcher: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const ticket = signDeployTicket(
    { userId: deployment.user_id, taskId: deployment.task_id, name: deployment.name, action: "env", machineId },
    config.ticketSecret,
  );
  try {
    const response = await fetcher(`${gatewayHttpUrl(config.gatewayUrl)}/v1/sites/env?ticket=${encodeURIComponent(ticket)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ variables }),
      signal: AbortSignal.timeout(60_000),
    });
    if (response.ok) return { ok: true };
    const said = (await response.json().catch(() => ({}))) as { error?: unknown };
    return { ok: false, error: typeof said.error === "string" ? said.error : `Tensor Cloud answered ${response.status}.` };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Tensor Cloud could not be reached." };
  }
}

/** What a published app has used this month, against what its plan allows, as the gateway counts it. */
export type SiteUsage = {
  month: string;
  bytes: number;
  awakeSeconds: number;
  limits: { monthlyBytes: number; monthlyAwakeSeconds: number; uploadBytes: number; appBytes: number };
  paused: boolean;
  /** Pages browsers asked for this month: the site's visits. Absent from an older gateway. */
  visits?: number;
};

export type SiteVisibility = "public" | "password";

/** Who may see a project's site: as last set, anyone when it never was. */
export async function readSiteVisibility(admin: Admin, taskId: string): Promise<SiteVisibility> {
  const { data, error } = await admin.from("tensor_cloud_site_access").select("mode").eq("task_id", taskId).maybeSingle();
  if (error) throw error;
  return data?.mode === "password" ? "password" : "public";
}

/**
 * Makes a project's site public, or protects it with a password. The gateway is told first (it
 * keeps the password, hashed); the choice is kept here once it has taken it. The ticket names the
 * site's address when it has one; the gateway keeps the setting by project, so it holds from
 * before the first publish and through a change of address.
 */
export async function setSiteVisibility(
  admin: Admin,
  config: TensorCloudConfig,
  task: { id: string; user_id: string },
  name: string,
  mode: SiteVisibility,
  password: string | null,
  fetcher: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const ticket = signDeployTicket({ userId: task.user_id, taskId: task.id, name, action: "access" }, config.ticketSecret);
  try {
    const response = await fetcher(`${gatewayHttpUrl(config.gatewayUrl)}/v1/sites/access?ticket=${encodeURIComponent(ticket)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(mode === "password" ? { mode, password } : { mode }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const said = (await response.json().catch(() => ({}))) as { error?: unknown };
      return { ok: false, status: response.status === 400 ? 400 : 503, error: typeof said.error === "string" ? said.error : "The setting could not be saved." };
    }
  } catch {
    return { ok: false, status: 503, error: "Publishing could not be reached. Try again." };
  }
  const { error } = await admin
    .from("tensor_cloud_site_access")
    .upsert({ task_id: task.id, user_id: task.user_id, mode, updated_at: new Date().toISOString() }, { onConflict: "task_id" });
  if (error) throw error;
  return { ok: true };
}

/**
 * Which of an account's published apps its plan includes now: the ones published first, as many
 * as the plan allows. The rest are paused until the plan includes them again.
 */
export async function includedApps(admin: Admin, userId: string, allowed: number): Promise<Set<string>> {
  const { data, error } = await admin
    .from(DEPLOYMENTS)
    .select("task_id")
    .eq("user_id", userId)
    .eq("kind", "app")
    .not("machine_id", "is", null)
    .not("published_at", "is", null)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return new Set(((data ?? []) as { task_id: string }[]).slice(0, Math.max(0, allowed)).map((row) => row.task_id));
}

/**
 * Brings a published app in line with its owner's plan as it is now, through the gateway: its
 * allowances, or paused when the plan does not include it. Says what it has used this month.
 */
export async function applySitePlan(
  config: TensorCloudConfig,
  deployment: Pick<TensorCloudDeployment, "task_id" | "user_id" | "name">,
  allowance: TensorCloudAccess["site"] | null,
  fetcher: typeof fetch = fetch,
): Promise<{ ok: true; usage: SiteUsage } | { ok: false; error: string }> {
  const ticket = signDeployTicket(
    {
      userId: deployment.user_id,
      taskId: deployment.task_id,
      name: deployment.name,
      action: "plan",
      ...(allowance ? { limits: allowance } : { paused: true }),
    },
    config.ticketSecret,
  );
  try {
    const response = await fetcher(`${gatewayHttpUrl(config.gatewayUrl)}/v1/sites/plan?ticket=${encodeURIComponent(ticket)}`, {
      method: "POST",
      signal: AbortSignal.timeout(20_000),
    });
    const said = (await response.json().catch(() => ({}))) as { usage?: SiteUsage; error?: unknown };
    if (response.ok && said.usage) return { ok: true, usage: said.usage };
    return { ok: false, error: typeof said.error === "string" ? said.error : `Tensor Cloud answered ${response.status}.` };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Tensor Cloud could not be reached." };
  }
}

/** How long a published app may stay paused before it is deleted, and when its owner is warned. */
export const PAUSE_DELETE_DAYS = 30;
export const PAUSE_WARN_DAYS = 23;
const DAY_MS = 24 * 60 * 60 * 1000;

/** When a paused app will be deleted, if nothing changes. */
export function pauseDeletesAt(pausedAt: string): string {
  return new Date(new Date(pausedAt).getTime() + PAUSE_DELETE_DAYS * DAY_MS).toISOString();
}

type PublishedRow = Pick<TensorCloudDeployment, "task_id" | "user_id" | "name" | "kind" | "machine_id" | "volume_id" | "paused_at" | "pause_warned_at">;

/** Everything an account has published: sites of files and apps. */
async function publishedOf(admin: Admin, userId: string): Promise<PublishedRow[]> {
  const { data, error } = await admin
    .from(DEPLOYMENTS)
    .select("task_id, user_id, name, kind, machine_id, volume_id, paused_at, pause_warned_at")
    .eq("user_id", userId)
    .not("published_at", "is", null);
  if (error) throw error;
  return (data ?? []) as PublishedRow[];
}

/** What a plan allows one published thing now: its allowance, or null when it is to be paused. */
export async function planFor(
  admin: Admin,
  userId: string,
  deployment: Pick<TensorCloudDeployment, "task_id" | "kind" | "machine_id">,
  access?: TensorCloudAccess,
): Promise<TensorCloudAccess["site"] | null> {
  const plan = access ?? (await readCloudAccess(admin, userId));
  if (!plan.tasks || !plan.site) return null;
  // A site of files is included by any plan that publishes. An app, only if it is one of the
  // ones the plan has room for: those published first.
  if (deployment.kind !== "app" || !deployment.machine_id) return plan.site;
  return (await includedApps(admin, userId, plan.backendApps)).has(deployment.task_id) ? plan.site : null;
}

/** Notes where a published app is in being paused: begun, warned, or over (it is served again). */
async function notePause(admin: Admin, taskId: string, change: { paused_at?: string | null; pause_warned_at?: string | null }): Promise<void> {
  const { error } = await admin.from(DEPLOYMENTS).update(change).eq("task_id", taskId);
  if (error) throw error;
}

/**
 * Takes a published app down for good: its machine, its disk and its data, its name, and what
 * the gateway held of it. For an app paused past its grace period. True when it is all gone.
 */
export async function deleteSite(admin: Admin, config: TensorCloudConfig, deployment: PublishedRow, fetcher: typeof fetch = fetch): Promise<boolean> {
  const { sitesFly } = await import("@/lib/tensor-cloud");
  if ((deployment.machine_id || deployment.volume_id) && !(await destroySiteMachine(admin, sitesFly(config), deployment))) return false;
  const ticket = signDeployTicket({ userId: deployment.user_id, taskId: deployment.task_id, name: deployment.name, action: "remove" }, config.ticketSecret);
  await fetcher(`${gatewayHttpUrl(config.gatewayUrl)}/v1/sites?ticket=${encodeURIComponent(ticket)}`, {
    method: "DELETE",
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  await deleteDeployment(admin, deployment.task_id);
  return true;
}

/** Tells an account's owner, by email, that a paused app is about to be deleted. Best effort. */
async function warnOfDeletion(deployment: PublishedRow, domain: string): Promise<boolean> {
  const [{ adminUsers }, { sendEmail }, { tensorSiteDeletionEmail }, unsubscribe, { getBaseUrl }] = await Promise.all([
    import("@/lib/auth/admin-users"),
    import("@/lib/email/sendbyte"),
    import("@/lib/email/tensor-site-deletion"),
    import("@/lib/user-unsubscribe"),
    import("@/lib/newsletter"),
  ]);
  const user = (await adminUsers.getUserById(deployment.user_id)).data.user;
  if (!user?.email || !deployment.paused_at) return false;
  const fullName = (user.user_metadata as { full_name?: unknown } | null)?.full_name;
  const baseUrl = getBaseUrl();
  const email = tensorSiteDeletionEmail({
    firstName: typeof fullName === "string" ? fullName.split(/\s+/)[0] || null : null,
    address: `${deployment.name}.${domain}`,
    when: new Date(pauseDeletesAt(deployment.paused_at)).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }),
    preferencesUrl: "https://tensorade.app/settings",
    unsubscribeUrl: unsubscribe.buildUserUnsubscribeUrl(baseUrl, deployment.user_id, unsubscribe.generateUserUnsubscribeToken(deployment.user_id)),
  });
  return sendEmail({ from: "Tensor <system@send.cencori.com>", to: [user.email], subject: email.subject, html: email.html });
}

/**
 * Applies one account's plan to everything it has published, and carries paused apps through
 * their grace period: noted when paused, warned a week before, deleted after 30 days, and the
 * clock stopped if the plan includes them again. Sites of files are paused but never deleted:
 * they cost nothing to keep.
 */
export async function applyPlanToApps(
  admin: Admin,
  config: TensorCloudConfig,
  userId: string,
  now: number = Date.now(),
): Promise<{ applied: number; paused: number; warned: number; deleted: number; failed: number }> {
  const access = await readCloudAccess(admin, userId);
  const included = await includedApps(admin, userId, access.tasks && access.site ? access.backendApps : 0);
  const totals = { applied: 0, paused: 0, warned: 0, deleted: 0, failed: 0 };
  let domain: string | null = null;
  for (const deployment of await publishedOf(admin, userId)) {
    const isApp = deployment.kind === "app" && Boolean(deployment.machine_id);
    const keep = access.tasks && access.site && (!isApp || included.has(deployment.task_id)) ? access.site : null;
    try {
      if (isApp && !keep && deployment.paused_at && now - new Date(deployment.paused_at).getTime() >= PAUSE_DELETE_DAYS * DAY_MS) {
        if (await deleteSite(admin, config, deployment)) totals.deleted += 1;
        else totals.failed += 1;
        continue;
      }
      const result = await applySitePlan(config, deployment, keep);
      if (!result.ok) {
        totals.failed += 1;
        console.error(`[Tensor Cloud] Applying the plan to what task ${deployment.task_id} published failed: ${result.error}`);
        continue;
      }
      if (!result.usage.paused) {
        totals.applied += 1;
        if (deployment.paused_at || deployment.pause_warned_at) await notePause(admin, deployment.task_id, { paused_at: null, pause_warned_at: null });
        continue;
      }
      totals.paused += 1;
      if (!isApp) continue;
      if (!deployment.paused_at) {
        await notePause(admin, deployment.task_id, { paused_at: new Date(now).toISOString() });
        continue;
      }
      if (!deployment.pause_warned_at && now - new Date(deployment.paused_at).getTime() >= PAUSE_WARN_DAYS * DAY_MS) {
        domain ??= await sitesDomainOf(config);
        // Recorded only once it went: a warning that could not be sent is tried again tomorrow.
        if (await warnOfDeletion(deployment, domain)) {
          await notePause(admin, deployment.task_id, { pause_warned_at: new Date(now).toISOString() });
          totals.warned += 1;
        }
      }
    } catch (error) {
      totals.failed += 1;
      console.error(`[Tensor Cloud] Carrying what task ${deployment.task_id} published through its plan failed`, error);
    }
  }
  return totals;
}

/** The domain sites are served under, as the gateway says. */
export async function sitesDomainOf(config: TensorCloudConfig): Promise<string> {
  try {
    const answer = await fetch(`${gatewayHttpUrl(config.gatewayUrl)}/v1/sites`, { signal: AbortSignal.timeout(15_000) });
    return ((await answer.json()) as { domain?: string }).domain || "cencori.app";
  } catch {
    return "cencori.app";
  }
}

/** Every account that has something published, for the daily pass that keeps them in line with plans. */
export async function accountsWithApps(admin: Admin): Promise<string[]> {
  const { data, error } = await admin.from(DEPLOYMENTS).select("user_id").not("published_at", "is", null);
  if (error) throw error;
  return [...new Set(((data ?? []) as { user_id: string }[]).map((row) => row.user_id))];
}

/**
 * Destroys a published app's machine and its disk, with the app's live data. True when nothing
 * of it is left on Fly; what could not be removed is logged, and stays on record to try again.
 */
export async function destroySiteMachine(
  admin: Admin,
  fly: SitesRemover,
  deployment: Pick<TensorCloudDeployment, "task_id" | "machine_id" | "volume_id">,
): Promise<boolean> {
  if (onSharedMachine(deployment.machine_id)) {
    const removed = fly.hosts ? await fly.hosts.remove(deployment.machine_id, deployment.task_id) : { ok: false as const, status: 0, error: "Agent37 is not set up here." };
    if (!removed.ok) {
      console.error(`[Tensor Cloud] Removing the app of task ${deployment.task_id} from ${deployment.machine_id} failed (${removed.status}): ${removed.error}`);
      return false;
    }
    // What it left on Fly when it moved, if that is still kept, goes with it: nothing else remembers it.
    const { data } = await admin.from(DEPLOYMENTS).select("task_id, moved_from_machine_id, moved_from_volume_id").eq("task_id", deployment.task_id).maybeSingle();
    if (data) {
      const { removeLeftOnFly } = await import("@/lib/tensor-site-move");
      if (!(await removeLeftOnFly(fly, data as Pick<TensorCloudDeployment, "task_id" | "moved_from_machine_id" | "moved_from_volume_id">))) return false;
    }
    await admin
      .from(DEPLOYMENTS)
      .update({ machine_id: null, volume_id: null, moved_from_machine_id: null, moved_from_volume_id: null })
      .eq("task_id", deployment.task_id);
    return true;
  }
  let gone = true;
  if (deployment.machine_id) {
    const destroyed = await fly.destroy(deployment.machine_id);
    if (!destroyed.ok && destroyed.status !== 404) {
      gone = false;
      console.error(
        `[Tensor Cloud] Destroying site machine ${deployment.machine_id} of task ${deployment.task_id} failed (${destroyed.status}): ${destroyed.error}`,
      );
    }
  }
  if (deployment.volume_id && gone) {
    // A volume is not free to remove the instant its machine is destroyed; one more try covers it.
    let removed = await fly.destroyVolume(deployment.volume_id);
    if (!removed.ok && removed.status !== 404) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      removed = await fly.destroyVolume(deployment.volume_id);
    }
    if (!removed.ok && removed.status !== 404) {
      gone = false;
      console.error(
        `[Tensor Cloud] Destroying site volume ${deployment.volume_id} of task ${deployment.task_id} failed (${removed.status}): ${removed.error}`,
      );
    }
  }
  if (gone) {
    await admin
      .from(DEPLOYMENTS)
      .update({ machine_id: null, volume_id: null })
      .eq("task_id", deployment.task_id);
  }
  return gone;
}

/** How long a first publish may still be under way: building, then sending the app. */
const PUBLISH_IN_PROGRESS_MS = 20 * 60_000;

/**
 * Lets go of app machines that were set up for a first publish that never finished (it was
 * interrupted, or the page gave up waiting), in this account's other projects. Such a machine has
 * nothing published on it, so nothing is lost, but it held one of the plan's app places: the plan
 * said "Unpublish one" when nothing was published. One more recent than a publish can take is left
 * alone, as it may still be on its way.
 */
export async function releaseUnpublishedSiteMachines(
  admin: Admin,
  fly: SitesRemover,
  userId: string,
  exceptTaskId: string,
): Promise<number> {
  const before = new Date(Date.now() - PUBLISH_IN_PROGRESS_MS).toISOString();
  const { data, error } = await admin
    .from(DEPLOYMENTS)
    .select("task_id, machine_id, volume_id")
    .eq("user_id", userId)
    .is("published_at", null)
    .not("machine_id", "is", null)
    .neq("task_id", exceptTaskId)
    .lt("updated_at", before);
  if (error) throw error;
  let released = 0;
  for (const deployment of (data ?? []) as Pick<TensorCloudDeployment, "task_id" | "machine_id" | "volume_id">[]) {
    if (await destroySiteMachine(admin, fly, deployment)) released += 1;
  }
  return released;
}

/** Lets a project's name go. The copy being served is the gateway's to remove. */
export async function deleteDeployment(admin: Admin, taskId: string): Promise<void> {
  const { error } = await admin.from(DEPLOYMENTS).delete().eq("task_id", taskId);
  if (error) throw error;
}

/* ---------------------------------------------------------------------------
   A project's environment variables
   --------------------------------------------------------------------------- */

const VARIABLES = "tensor_cloud_variables";

/** A project's variables, in the order they were saved. None is an empty list. */
export async function readVariables(admin: Admin, config: TensorCloudConfig, taskId: string): Promise<TensorCloudVariable[]> {
  const { data, error } = await admin.from(VARIABLES).select("sealed").eq("task_id", taskId).maybeSingle();
  if (error) throw error;
  if (!data) return [];
  const opened = openVariables((data as { sealed: string }).sealed, config.taskTokenSecret, taskId);
  // A row that cannot be opened is not an empty set: saying so would let the next save wipe it.
  if (!opened) throw new Error(`The variables of task ${taskId} could not be opened.`);
  return opened;
}

/** Replaces a project's variables with a set that normalizeVariables has passed. */
export async function writeVariables(
  admin: Admin,
  config: TensorCloudConfig,
  task: Pick<TensorCloudTask, "id" | "user_id">,
  variables: TensorCloudVariable[],
): Promise<void> {
  const { error } = await admin.from(VARIABLES).upsert(
    {
      task_id: task.id,
      user_id: task.user_id,
      sealed: sealVariables(variables, config.taskTokenSecret, task.id),
      count: variables.length,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "task_id" },
  );
  if (error) throw error;
}

/** Forgets a project's variables. */
export async function deleteVariables(admin: Admin, taskId: string): Promise<void> {
  const { error } = await admin.from(VARIABLES).delete().eq("task_id", taskId);
  if (error) throw error;
}

/**
 * Deletes a task: its row is marked, its credential dies with that, and its machine and volume
 * are destroyed with whatever was in them.
 *
 * The row is marked first: from that moment the sandbox's credential is refused, so even if
 * destroying the machine fails, what is left running can no longer spend anything.
 */
export async function destroyTask(
  admin: Admin,
  fly: Pick<FlyMachines, "destroy" | "destroyVolume">,
  task: TensorCloudTask,
  /** Fly for the sites app: a project published as an app has a machine there too. */
  sites?: SitesRemover,
): Promise<void> {
  await updateTask(admin, task.id, { status: "deleted" });
  await deleteChatsOfTask(admin, task.id);
  // The task's row is kept, marked, so its secrets have to be removed by name. A database that
  // does not have the table yet (a deploy that is part way) is not a reason to keep the task.
  await deleteVariables(admin, task.id).catch((error) => {
    console.error(`[Tensor Cloud] Deleting the variables of task ${task.id} failed`, error);
  });
  // The repository it pushed to is forgotten the same way, and for the same reason.
  await admin
    .from("tensor_cloud_git")
    .delete()
    .eq("task_id", task.id)
    .then(({ error }) => {
      if (error) console.error(`[Tensor Cloud] Disconnecting the repository of task ${task.id} failed`, error);
    });
  // Its published app, if it has one, stops being billed with it. A row whose machine could not
  // be destroyed is kept, so what is still running is still on record.
  const deployment = sites ? await readDeployment(admin, task.id) : null;
  const siteGone =
    !deployment || !sites || (!deployment.machine_id && !deployment.volume_id)
      ? true
      : await destroySiteMachine(admin, sites, deployment);
  // Its name is let go with it, so the address is free for another project.
  if (siteGone) await deleteDeployment(admin, task.id);

  let machineGone = true;
  if (task.machine_id) {
    const destroyed = await fly.destroy(task.machine_id);
    // Already gone is the outcome that was asked for.
    if (!destroyed.ok && destroyed.status !== 404) {
      machineGone = false;
      console.error(
        `[Tensor Cloud] Destroying sandbox ${task.machine_id} of task ${task.id} failed (${destroyed.status}): ${destroyed.error}`,
      );
    }
  }
  // A volume cannot be removed while a machine still holds it, and it is billed until it is.
  // What is logged here is what a clean-up job has to pick up; there is not one yet.
  if (task.volume_id && machineGone) {
    const removed = await fly.destroyVolume(task.volume_id);
    if (!removed.ok && removed.status !== 404) {
      console.error(
        `[Tensor Cloud] Destroying volume ${task.volume_id} of task ${task.id} failed (${removed.status}): ${removed.error}`,
      );
    }
  }
}

/**
 * The account a sandbox's model call acts for, or null.
 *
 * The token's signature says Cencori issued it; the row says it is still good. Both are needed:
 * a sandbox keeps its token for as long as its disk exists, so the task's status is the only
 * thing that can take the credential away.
 *
 * Returns undefined when the bearer is not a task token at all, so the caller falls through to
 * the ordinary session check.
 */
/**
 * Starts a stopped sandbox, first moving it to the current image when it was made from an older
 * one: the same disk and the same settings, only what runs the task is new (memory, for one, came
 * with an image), so a project made before keeps up. A move that fails starts it as it was.
 */
export async function startSandbox(
  fly: Pick<FlyMachines, "get" | "update" | "start">,
  image: string,
  machineId: string,
): Promise<FlyResult<unknown>> {
  const found = await fly.get(machineId);
  const current = found.ok ? (found.value as { config?: Record<string, unknown> }).config : undefined;
  if (current && typeof current.image === "string" && current.image !== image) {
    const moved = await fly.update(machineId, { config: { ...current, image }, skipLaunch: true });
    if (!moved.ok) {
      console.error(`[Tensor Cloud] Moving sandbox ${machineId} to ${image} failed (${moved.status}): ${moved.error}`);
    }
  }
  return fly.start(machineId);
}

export async function authenticateTensorCloudTask(
  admin: Admin,
  authorization: string | null,
): Promise<{ userId: string; taskId: string } | null | undefined> {
  if (!authorization?.startsWith("Bearer ")) return undefined;
  const token = authorization.slice(7).trim();
  if (!isTaskToken(token)) return undefined;

  const config = readTensorCloudConfig();
  if (!config) return null;
  const claims = verifyTaskToken(token, config.taskTokenSecret);
  if (!claims || !isUuid(claims.taskId)) return null;

  const { data, error } = await admin
    .from(TABLE)
    .select("user_id, status")
    .eq("id", claims.taskId)
    .maybeSingle();
  if (error || !data) return null;
  if (data.status !== "ready" || data.user_id !== claims.userId) return null;
  return { userId: claims.userId, taskId: claims.taskId };
}

/**
 * Who a model call is for: a signed-in user, or a cloud task acting for one.
 *
 * Both end as an account id, which is all the inference proxy needs: the plan check and the usage
 * reservation that follow are the account's either way. A sandbox therefore gets no model call the
 * account could not have made from the desktop app, and none at all between turns.
 */
export async function authenticateTensorInferenceRequest(
  authorization: string | null,
): Promise<{ admin: Admin; user: { id: string }; taskId?: string } | null> {
  const bearer = authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  // A scheduled task's turn, run inside this server for the person who set it up (lib/tensor-schedules.ts).
  // Also a message from a bot's channel (its owner on WhatsApp) and a bot's turn in a group of
  // bots: run inside this server the same way, as their owner (lib/tensor-bot-channels.ts,
  // lib/tensor-bot-groups.ts).
  const serverRun =
    bearer.startsWith(SCHEDULE_TOKEN_PREFIX) || bearer.startsWith(CHANNEL_TOKEN_PREFIX) || bearer.startsWith(GROUP_TOKEN_PREFIX) || bearer.startsWith(BACKGROUND_TOKEN_PREFIX) || bearer.startsWith(CHECK_IN_TOKEN_PREFIX);
  const config = serverRun ? readTensorCloudConfig() : null;
  const ran = config
    ? (verifyScheduleToken(authorization, config.taskTokenSecret) ??
      verifyChannelToken(authorization, config.taskTokenSecret) ??
      verifyGroupToken(authorization, config.taskTokenSecret) ??
      verifyBackgroundToken(authorization, config.taskTokenSecret) ??
      // Tensor texting first (lib/tensor-check-ins.ts).
      verifyCheckInToken(authorization, config.taskTokenSecret))
    : null;
  if (ran) return { admin: createAdminClient(), user: { id: ran.userId } };
  if (serverRun) return null;
  if (!isTaskToken(bearer)) return authenticateTensorDataRequest(authorization);

  const admin = createAdminClient();
  const task = await authenticateTensorCloudTask(admin, authorization);
  if (!task) return null;
  // What says the project is working (isMidTurn). Not waited for: a model call is not held up,
  // or failed, over a note about itself.
  void noteModelCall(admin, task.taskId).catch((error) => {
    console.error(`[Tensor Cloud] Noting a model call of task ${task.taskId} failed`, error);
  });
  return { admin, user: { id: task.userId }, taskId: task.taskId };
}

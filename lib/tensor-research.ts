import "server-only";

import { randomUUID } from "node:crypto";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import { sandboxMachineRequest, signGatewayTicket, type TensorCloudConfig } from "@/lib/tensor-cloud";
import type { SandboxConnection } from "@/lib/tensor-cloud-connect";
import {
  destroyTask,
  noteTurnEnded,
  readCloudAccess,
  reconcileTasks,
  startSandbox,
  updateTask,
  type TensorCloudTask,
} from "@/lib/tensor-cloud-tasks";
import { driveBackgroundTurn, type BackgroundTurnDeps, type BackgroundTurnResult } from "@/lib/tensor-background-turn";
import { addPlainMessage, saveTrace, updatePlainChat } from "@/lib/tensor-chats";
import { reportSummary } from "@/lib/tensor-research-summary";
import { RuntimeClient } from "@/lib/tensor-runtime-client";
import { finishTensorTurn, reserveTensorTurn } from "@/lib/tensor-turn-reservation";
import {
  buildResearchPrompt,
  emptyStats,
  stepFromNotification,
  readMismatch,
  type ResearchFormat,
  type ResearchStats,
  type ResearchStep,
} from "@/lib/tensor-research-steps";
import { SandboxMachines } from "@/lib/tensor-agent37";

/**
 * Research inside a plain chat (database/brimble/4200_tensor_chat_research.sql).
 *
 * A plain chat has no sandbox, and a research run needs one: fifty-odd steps over ten minutes or
 * more, Tensor's scholarly tools, files for its source ledger. So when the person says yes to
 * going deeper, the run gets a sandbox of its own that nobody sees, with the same runtime, tools
 * and method as a project's chat. Its progress comes back to the chat as it happens (the card the
 * page polls), and its report is posted in the chat as Tensor's answer, with the source ledger and
 * BibTeX to download. Then the sandbox is destroyed.
 *
 * The run is a turn Cencori follows with no page open (lib/tensor-background-turn.ts), so closing
 * the tab does not stop it, and a server that restarts mid-run hands it to another (the sweep).
 * It is reserved as a task, like a project's turn: it is one.
 */

type Admin = ReturnType<typeof createAdminClient>;

const TABLE = "tensor_chat_research_runs";
const TASKS = "tensor_cloud_tasks";
/** Where the run keeps its files on its machine. */
const RESEARCH_DIR = "/data/repo/research";
/** The site's own origin, as a page there would send: the gateway lets only it connect. */
const ORIGIN = (process.env.TENSOR_WEB_ORIGIN?.trim() || "https://tensorade.app").replace(/\/+$/, "");
/** Longest a run is followed before it is stopped. */
const RUN_TIMEOUT_MS = 45 * 60_000;
/** How long a run waits while Tensor is busy for the account elsewhere, and how often it asks. */
const BUSY_WAIT_MS = 2 * 60 * 60_000;
const BUSY_RETRY_MS = 30_000;
/** Steps kept on the row: the card shows the latest. */
const MAX_STEPS = 60;
/** Largest file kept from a run. A report longer than this is cut, and says so. */
const MAX_FILE_CHARS = 400_000;

export type ResearchStatus = "queued" | "waiting" | "starting" | "researching" | "completed" | "failed" | "stopped";
const OPEN: ResearchStatus[] = ["queued", "waiting", "starting", "researching"];

export type ResearchRunRow = {
  id: string;
  /** The plain chat it was asked for in, or (cloud_chat_id) the project chat. */
  chat_id: string | null;
  cloud_chat_id: string | null;
  /** Or the conversation elsewhere it was asked for in (a Dayroom or Quality thread), told when it is done. */
  elsewhere: string | null;
  user_id: string;
  question: string;
  brief: string;
  /** The research brief, or the academic version (asked for by name). */
  format: ResearchFormat;
  follows_run_id: string | null;
  /** The run this one writes the academic version of: free, and no new searching. */
  rewrites_run_id: string | null;
  /** Not counted against the month's runs: the first academic version of a piece of research. */
  free: boolean;
  status: ResearchStatus;
  steps: ResearchStep[];
  stats: ResearchStats;
  task_id: string | null;
  thread_id: string | null;
  turn_id: string | null;
  turn_key: string | null;
  report: string | null;
  sources: string | null;
  bibliography: string | null;
  report_message_id: string | null;
  error: string | null;
  stop_requested: boolean;
  created_at: string;
  heartbeat_at: string;
  started_at: string | null;
  finished_at: string | null;
};

/** What the page is shown of a run: never its machine, conversation or reservation. */
export function researchRunJson(row: ResearchRunRow, basedOn: string | null = null) {
  return {
    id: row.id,
    chatId: row.chat_id ?? row.cloud_chat_id,
    projectChat: row.cloud_chat_id !== null,
    question: row.question,
    format: row.format ?? "brief",
    /** For the academic version of earlier research: that research's question. */
    basedOn,
    status: row.status,
    steps: (row.steps ?? []).slice(-MAX_STEPS),
    stats: { ...emptyStats(), ...(row.stats ?? {}) },
    error: row.error,
    stopRequested: row.stop_requested,
    reportMessageId: row.report_message_id,
    files: {
      report: Boolean(row.report),
      sources: Boolean(row.sources),
      bibliography: Boolean(row.bibliography),
    },
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

export type ResearchFile = "report" | "sources" | "bibliography";
export const RESEARCH_FILES: Record<ResearchFile, { name: string; type: string }> = {
  report: { name: "report.md", type: "text/markdown; charset=utf-8" },
  sources: { name: "sources.md", type: "text/markdown; charset=utf-8" },
  bibliography: { name: "references.bib", type: "application/x-bibtex; charset=utf-8" },
};

async function updateRun(admin: Admin, id: string, patch: Partial<ResearchRunRow>): Promise<void> {
  const { error } = await admin.from(TABLE).update(patch).eq("id", id);
  if (error) throw error;
}

export async function readResearchRun(admin: Admin, userId: string, runId: string): Promise<ResearchRunRow | null> {
  const { data, error } = await admin.from(TABLE).select("*").eq("id", runId).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return (data as ResearchRunRow | null) ?? null;
}

/**
 * A chat research is asked for in: a plain chat (tensor_chats), a project's (tensor_cloud_chats),
 * or a conversation elsewhere (lib/tensor-research-elsewhere.ts), its id like "dayroom:...".
 */
export type ResearchChat = { kind: "plain" | "project" | "elsewhere"; id: string };

/** A chat, a bare id being a plain chat's, as it was before projects had research. */
export function researchChat(chat: ResearchChat | string): ResearchChat {
  return typeof chat === "string" ? { kind: "plain", id: chat } : chat;
}

/** The column a chat's runs are kept under. */
function chatColumn(chat: ResearchChat): "chat_id" | "cloud_chat_id" | "elsewhere" {
  return chat.kind === "plain" ? "chat_id" : chat.kind === "project" ? "cloud_chat_id" : "elsewhere";
}

/** The run under way in a chat, if there is one. */
export async function openResearchRun(admin: Admin, chatId: ResearchChat | string): Promise<ResearchRunRow | null> {
  const chat = researchChat(chatId);
  const { data, error } = await admin
    .from(TABLE)
    .select("*")
    .eq(chatColumn(chat), chat.id)
    .in("status", OPEN)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return (data as ResearchRunRow | null) ?? null;
}

/**
 * Records a run asked for in a chat. A chat that has had research before carries on from its
 * latest finished run: its sources are put in the new run's workspace before it starts.
 */
export async function createResearchRun(
  admin: Admin,
  input: {
    userId: string;
    chat: ResearchChat | string;
    question: string;
    brief: string;
    format?: ResearchFormat;
    rewritesRunId?: string | null;
    free?: boolean;
  },
): Promise<ResearchRunRow> {
  const chat = researchChat(input.chat);
  const { data: earlier } = await admin
    .from(TABLE)
    .select("id")
    .eq(chatColumn(chat), chat.id)
    .eq("status", "completed")
    .not("sources", "is", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const { data, error } = await admin
    .from(TABLE)
    .insert({
      brief: input.brief,
      [chatColumn(chat)]: chat.id,
      format: input.format ?? "brief",
      follows_run_id: input.rewritesRunId ?? (earlier as { id: string } | null)?.id ?? null,
      rewrites_run_id: input.rewritesRunId ?? null,
      free: input.free ?? false,
      question: input.question,
      stats: emptyStats(),
      user_id: input.userId,
    })
    .select("*")
    .single();
  if (error) throw error;
  return data as ResearchRunRow;
}

/** Asks a run to stop; the server following it interrupts the turn on its next heartbeat. */
export async function requestResearchStop(admin: Admin, userId: string, runId: string): Promise<ResearchRunRow | null> {
  const { data, error } = await admin
    .from(TABLE)
    .update({ stop_requested: true })
    .eq("id", runId)
    .eq("user_id", userId)
    .in("status", OPEN)
    .select("*")
    .maybeSingle();
  if (error) throw error;
  return (data as ResearchRunRow | null) ?? null;
}

// ---------------------------------------------------------------------------------------------
// The hidden workspace

async function readWorkspace(admin: Admin, taskId: string): Promise<TensorCloudTask | null> {
  const { data, error } = await admin.from(TASKS).select("*").eq("id", taskId).neq("status", "deleted").maybeSingle();
  if (error) throw error;
  return (data as TensorCloudTask | null) ?? null;
}

/**
 * Makes the run's sandbox: a task with purpose "research", so it is never listed or counted as a
 * project, and running for itself, so it never takes or stops the person's running project.
 */
async function makeWorkspace(admin: Admin, fly: SandboxMachines, cloud: TensorCloudConfig, run: ResearchRunRow): Promise<TensorCloudTask> {
  const id = randomUUID();
  const { data, error } = await admin
    .from(TASKS)
    .insert({
      id,
      project_name: null,
      purpose: "research",
      running_for: id,
      title: `Research: ${run.question}`.slice(0, 120),
      user_id: run.user_id,
    })
    .select("*")
    .single();
  if (error) throw error;
  const task = data as TensorCloudTask;

  const volume = await fly.createVolume(task.id);
  if (!volume.ok) {
    await updateTask(admin, task.id, { status: "failed" });
    throw new Error(`Creating the research volume failed (${volume.status}): ${volume.error}`);
  }
  await updateTask(admin, task.id, { volume_id: volume.value.id });
  const created = await fly.create(
    sandboxMachineRequest(
      { repositoryRef: null, repositoryUrl: null, taskId: task.id, userId: run.user_id, volumeId: volume.value.id },
      cloud,
    ),
  );
  if (!created.ok) {
    await destroyTask(admin, fly, { ...task, volume_id: volume.value.id }).catch(() => undefined);
    throw new Error(`Creating the research sandbox failed (${created.status}): ${created.error}`);
  }
  await updateTask(admin, task.id, { machine_id: created.value.id, region: created.value.region, status: "ready" });
  return { ...task, machine_id: created.value.id, region: created.value.region, status: "ready", volume_id: volume.value.id };
}

/** A ticket to the run's sandbox, starting it first if it stopped itself (a long wait, say). */
async function connectWorkspace(
  admin: Admin,
  fly: SandboxMachines,
  cloud: TensorCloudConfig,
  userId: string,
  taskId: string,
): Promise<SandboxConnection> {
  const found = await readWorkspace(admin, taskId);
  if (!found) return { error: "The research workspace is gone.", ok: false, status: 404 };
  const [task] = (await reconcileTasks(admin, fly, [found])) as [TensorCloudTask];
  if (!task.machine_id || task.status === "failed") return { error: "The research workspace could not be opened.", ok: false, status: 409 };
  if (task.status === "stopped") {
    await updateTask(admin, task.id, { running_for: task.id, status: "ready" });
    const started = await startSandbox(fly, cloud.sandboxImage, task.machine_id);
    if (!started.ok) {
      await updateTask(admin, task.id, { status: "stopped" });
      return { error: "Tensor could not start the research workspace.", ok: false, status: 503 };
    }
  }
  const ready = await fly.waitFor(task.machine_id, "started");
  if (!ready.ok) return { error: "The research workspace is still starting.", ok: false, status: 503 };
  const ticket = signGatewayTicket({ machineId: task.machine_id, taskId: task.id, userId }, cloud.ticketSecret);
  return { ok: true, url: `${cloud.gatewayUrl}/v1/connect?ticket=${encodeURIComponent(ticket)}` };
}

const decode = (base64: string) => Buffer.from(base64, "base64").toString("utf8");
const encode = (text: string) => Buffer.from(text, "utf8").toString("base64");

async function readRunFile(client: RuntimeClient, name: string): Promise<string | null> {
  const file = await client
    .request<{ dataBase64: string }>("fs/readFile", { path: `${RESEARCH_DIR}/${name}` }, 30_000)
    .catch(() => null);
  if (!file?.dataBase64) return null;
  const text = decode(file.dataBase64).trim();
  if (!text) return null;
  return text.length > MAX_FILE_CHARS ? `${text.slice(0, MAX_FILE_CHARS)}\n\n[Cut here: the file was longer than Tensor keeps.]` : text;
}

// ---------------------------------------------------------------------------------------------
// Running

/**
 * Runs a research run to its end: makes its workspace, runs the turn (or follows one a server
 * that went away had started), keeps its progress, posts its report in the chat, and destroys the
 * workspace. Whatever happens, the row ends in a finished state and the reservation is closed.
 */
export async function runResearch(
  admin: Admin,
  cloud: TensorCloudConfig,
  start: ResearchRunRow,
  overrides: Partial<BackgroundTurnDeps> = {},
): Promise<ResearchRunRow> {
  const fly = new SandboxMachines(cloud, start.user_id);
  const run: ResearchRunRow = { ...start, stats: { ...emptyStats(), ...(start.stats ?? {}) }, steps: start.steps ?? [] };
  const stop = new AbortController();
  let dirty = false;
  const outputs: { report: string | null; sources: string | null; bibliography: string | null } = {
    bibliography: run.bibliography,
    report: run.report,
    sources: run.sources,
  };

  const flush = async () => {
    if (!dirty) return;
    dirty = false;
    await updateRun(admin, run.id, { heartbeat_at: new Date().toISOString(), stats: run.stats, steps: run.steps.slice(-MAX_STEPS) });
  };
  const flusher = setInterval(() => void flush().catch(() => undefined), 2_000);
  const note = (text: string, kind: ResearchStep["kind"] = "note") => {
    run.steps = [...run.steps, { at: new Date().toISOString(), kind, text }].slice(-MAX_STEPS);
    dirty = true;
  };
  const setStatus = async (status: ResearchStatus, patch: Partial<ResearchRunRow> = {}) => {
    run.status = status;
    Object.assign(run, patch);
    await updateRun(admin, run.id, { heartbeat_at: new Date().toISOString(), status, ...patch });
  };
  /** Keeps the row fresh, and notices a Stop pressed on the page. */
  const alive = async () => {
    const { data } = await admin
      .from(TABLE)
      .update({ heartbeat_at: new Date().toISOString() })
      .eq("id", run.id)
      .select("stop_requested")
      .maybeSingle();
    if ((data as { stop_requested?: boolean } | null)?.stop_requested && !stop.signal.aborted) stop.abort();
  };

  let result: BackgroundTurnResult | null = null;
  let failure: string | null = null;
  let task: TensorCloudTask | null = run.task_id ? await readWorkspace(admin, run.task_id).catch(() => null) : null;
  try {
    const resume =
      run.status === "researching" && run.thread_id && run.turn_id && run.turn_key && task
        ? { startedAt: Date.parse(run.started_at ?? run.created_at), threadId: run.thread_id, turnId: run.turn_id, turnKey: run.turn_key }
        : undefined;

    if (!resume && !(await readCloudAccess(admin, run.user_id)).tasks) {
      throw new Error("Deep research runs in Tensor's cloud, which is part of the paid plans.");
    }
    /**
     * The workspace is made on the first connect, which comes only once the turn's usage is
     * reserved: while the account is busy elsewhere, no machine stands waiting.
     */
    const workspace = async (): Promise<TensorCloudTask> => {
      if (task) return task;
      await setStatus("starting");
      note("Setting up a workspace for the research", "plan");
      task = await makeWorkspace(admin, fly, cloud, run);
      await setStatus("starting", { task_id: task.id });
      return task;
    };

    // A follow-up starts with what the run before it found.
    const earlier = !resume && run.follows_run_id ? await readEarlierRun(admin, run.follows_run_id) : null;
    const prompt = buildResearchPrompt({
      brief: run.brief,
      earlier: Boolean(earlier),
      earlierStats: earlier?.stats ?? null,
      format: run.format,
      question: run.question,
      rewrite: Boolean(run.rewrites_run_id),
    });

    const deps: BackgroundTurnDeps = {
      alive,
      collect: async (client) => {
        const [report, sources, bibliography] = await Promise.all([
          readRunFile(client, "report.md"),
          readRunFile(client, "sources.md"),
          readRunFile(client, "references.bib"),
        ]);
        outputs.report = report ?? outputs.report;
        outputs.sources = sources ?? outputs.sources;
        outputs.bibliography = bibliography ?? outputs.bibliography;
      },
      connect: async () => connectWorkspace(admin, fly, cloud, run.user_id, (await workspace()).id),
      finish: (key, turnId) => finishTensorTurn(admin, run.user_id, key, turnId),
      notified: (notification) => {
        const found = stepFromNotification(notification);
        if (!found) return;
        if (found.step) run.steps = [...run.steps, found.step].slice(-MAX_STEPS);
        if (found.count) run.stats = { ...run.stats, [found.count.stat]: run.stats[found.count.stat] + found.count.by };
        dirty = true;
      },
      open: (url) => new RuntimeClient(url, ORIGIN),
      prepare: earlier
        ? async (client) => {
            const files: Array<[string, string | null]> = [
              ["sources.md", earlier.sources],
              ["references.bib", earlier.bibliography],
              ["previous-report.md", earlier.report],
            ];
            await client.request("fs/createDirectory", { path: RESEARCH_DIR, recursive: true }, 15_000).catch(() => undefined);
            for (const [name, text] of files) {
              if (!text) continue;
              await client.request("fs/writeFile", { dataBase64: encode(text), path: `${RESEARCH_DIR}/${name}` }, 30_000);
            }
            note("Picked up the sources from the last research in this chat", "plan");
          }
        : undefined,
      reserve: (key, model) => reserveTensorTurn(admin, run.user_id, key, model),
      started: ({ threadId, turnId, turnKey }) =>
        setStatus("researching", { started_at: new Date().toISOString(), thread_id: threadId, turn_id: turnId, turn_key: turnKey }),
      stop: stop.signal,
      turnEnded: async () => {
        if (task) await noteTurnEnded(admin, task.id);
      },
      turnTimeoutMs: RUN_TIMEOUT_MS,
      ...overrides,
    };

    const giveUpAt = Date.parse(run.created_at) + BUSY_WAIT_MS;
    for (;;) {
      result = await driveBackgroundTurn({ prompt, resume, taskId: task?.id ?? run.id, threadId: null, userId: run.user_id }, deps);
      if (result.status !== "busy" || Date.now() > giveUpAt || stop.signal.aborted) break;
      if (run.status !== "waiting") {
        await setStatus("waiting");
        note("Waiting for Tensor to finish what it is doing in one of your projects", "note");
      }
      await sleep(overrides.reconnectDelayMs ?? BUSY_RETRY_MS);
      await alive().catch(() => undefined);
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : "The research could not run.";
    console.error(`[Tensor Research] Run ${run.id} failed`, error);
  } finally {
    clearInterval(flusher);
    await flush().catch(() => undefined);
  }

  // A rewrite asked about research it does not have stops with a reason instead of a report: it is
  // not posted, and the card says what happened.
  const mismatch = run.rewrites_run_id ? readMismatch(outputs.report) : null;
  if (mismatch) outputs.report = null;

  // How it ended, and the report, if there is one, in the chat as Tensor's answer.
  const stopped = stop.signal.aborted;
  const status: ResearchStatus = outputs.report && !stopped
    ? "completed"
    : stopped
      ? "stopped"
      : result?.status === "completed" && outputs.report
        ? "completed"
        : "failed";
  const error =
    status === "completed"
      ? null
      : stopped
        ? null
        : mismatch
          ? `Not written: ${mismatch.replace(/\.$/, "")}. That needs research of its own; ask Tensor to research it.`
          : failure ??
          (result?.status === "busy"
            ? "Tensor stayed busy in another project for too long. Ask again when it is free."
            : result?.error ?? (result?.status === "completed" ? "The research finished without writing its report." : "The research did not finish."));

  let reportMessageId: string | null = run.report_message_id;
  const report = outputs.report;
  // A plain chat gets the report as an answer of its own (shown by its card); a project's chat
  // shows it from the card of the run, which reads it from here.
  if (report && !reportMessageId && run.chat_id) {
    try {
      // The chat gets the bottom line and a card; the whole report opens beside the chat.
      const summary = reportSummary(report);
      const message = await addPlainMessage(admin, {
        chatId: run.chat_id!,
        content: summary,
        model: "maximo-atlas-1.5",
        role: "assistant",
        status: status === "completed" ? "complete" : "stopped",
        userId: run.user_id,
      });
      reportMessageId = message.id;
      await saveTrace(admin, {
        chatId: run.chat_id!,
        messageId: message.id,
        parts: [
          { text: summary, type: "text" },
          { input: { question: run.question, runId: run.id }, name: "research_report", status: "done", type: "action" },
        ],
      });
      await updatePlainChat(admin, run.chat_id!, { touch: true });
    } catch (posting) {
      console.error(`[Tensor Research] Posting the report of run ${run.id} failed`, posting);
    }
  }

  await updateRun(admin, run.id, {
    bibliography: outputs.bibliography,
    error,
    finished_at: new Date().toISOString(),
    report: outputs.report,
    report_message_id: reportMessageId,
    sources: outputs.sources,
    stats: run.stats,
    status,
    steps: run.steps.slice(-MAX_STEPS),
    turn_key: null,
  }).catch((saving) => console.error(`[Tensor Research] Keeping how run ${run.id} ended failed`, saving));

  // Asked for in a Dayroom or Quality thread: its bottom line goes there.
  if (run.elsewhere && (status === "completed" || status === "failed")) {
    const ended = { ...run, error, report: outputs.report, status };
    await import("@/lib/tensor-research-elsewhere")
      .then(({ announceResearch }) => announceResearch(admin, cloud, ended))
      .catch((telling) => console.error(`[Tensor Research] Telling the thread of run ${run.id} failed`, telling));
  }

  // The workspace has given up what it made; nothing else is kept on it.
  if (task) {
    await destroyTask(admin, fly, task).catch((destroying) =>
      console.error(`[Tensor Research] Destroying the workspace of run ${run.id} failed`, destroying),
    );
  }
  return { ...run, error, report: outputs.report, report_message_id: reportMessageId, status };
}

async function readEarlierRun(admin: Admin, runId: string): Promise<Pick<ResearchRunRow, "report" | "sources" | "bibliography" | "stats"> | null> {
  const { data } = await admin.from(TABLE).select("report, sources, bibliography, stats").eq("id", runId).maybeSingle();
  return (data as Pick<ResearchRunRow, "report" | "sources" | "bibliography" | "stats"> | null) ?? null;
}

/**
 * Research finished in the chat, newest first, for Tensor to name the one a rewrite is of. Writing
 * the academic version of one is not counted as a run: it is research already paid for, in
 * another form.
 */
export async function finishedResearch(
  admin: Admin,
  chatId: ResearchChat | string,
  limit = 6,
): Promise<{ runId: string; question: string; academicFree: boolean }[]> {
  const chat = researchChat(chatId);
  const { data, error } = await admin
    .from(TABLE)
    .select("id, question")
    .eq(chatColumn(chat), chat.id)
    .eq("status", "completed")
    .not("sources", "is", null)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  const rows = (data ?? []) as { id: string; question: string }[];
  // Whether each still has its free academic version to come: none written of it yet (not failed).
  const ids = rows.map((row) => row.id);
  const { data: rewrites } = ids.length
    ? await admin.from(TABLE).select("rewrites_run_id").in("rewrites_run_id", ids).eq("free", true).neq("status", "failed")
    : { data: [] };
  const done = new Set(((rewrites ?? []) as { rewrites_run_id: string }[]).map((row) => row.rewrites_run_id));
  return rows.map((row) => ({ runId: row.id, question: row.question, academicFree: !done.has(row.id) }));
}

/**
 * Keeps the person's edit to a finished report (the report panel's editor). The run's report is
 * what the downloads, the panel and the chat's next research read, so they all take the edit; the
 * hidden summary Tensor remembers the report by is written again from it. Only a report that
 * exists can be edited, and only within the size a run may keep.
 */
export async function saveEditedReport(
  admin: Admin,
  run: ResearchRunRow,
  report: string,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (!run.report || (run.status !== "completed" && run.status !== "stopped")) {
    return { ok: false, status: 409, error: "Only a finished report can be edited." };
  }
  if (report.length > MAX_FILE_CHARS) return { ok: false, status: 413, error: "That report is too long to keep." };
  if (!report.trim()) return { ok: false, status: 400, error: "A report cannot be left empty." };
  await updateRun(admin, run.id, { report });
  if (run.report_message_id) {
    await admin
      .from("tensor_chat_messages")
      .update({ content: reportSummary(report) })
      .eq("id", run.report_message_id)
      .then(({ error }) => {
        if (error) console.error(`[Tensor Research] Refreshing the summary of run ${run.id} failed`, error);
      });
  }
  return { ok: true };
}

/** The question of the research a rewrite is written from, for its card: the question alone. */
export async function researchQuestion(admin: Admin, userId: string, runId: string | null): Promise<string | null> {
  if (!runId) return null;
  const { data } = await admin.from(TABLE).select("question").eq("id", runId).eq("user_id", userId).maybeSingle();
  return (data as { question: string } | null)?.question ?? null;
}

/** Whether a piece of research already has its free academic version (one not failed). */
export async function hasFreeRewrite(admin: Admin, runId: string): Promise<boolean> {
  const { data, error } = await admin
    .from(TABLE)
    .select("id")
    .eq("rewrites_run_id", runId)
    .eq("free", true)
    .neq("status", "failed")
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

/** A run of this chat's that an academic version can be written from, or null. */
export async function finishedResearchIn(admin: Admin, chatId: ResearchChat | string, runId: string): Promise<{ id: string; question: string } | null> {
  const chat = researchChat(chatId);
  const { data, error } = await admin
    .from(TABLE)
    .select("id, question")
    .eq("id", runId)
    .eq(chatColumn(chat), chat.id)
    .eq("status", "completed")
    .not("sources", "is", null)
    .maybeSingle();
  if (error) throw error;
  return (data as { id: string; question: string } | null) ?? null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A run with nobody following it: its heartbeat has been quiet this long. */
const ORPHANED_AFTER_MS = 5 * 60_000;

/**
 * Takes over runs whose server went away (a deploy or restart): one whose turn had started is
 * followed to its end; one that had not is run. A row is claimed by freshening its heartbeat only
 * if it is still quiet, so two servers never take the same one.
 */
export async function adoptOrphanedResearch(
  admin: Admin,
  cloud: TensorCloudConfig,
  run: (row: ResearchRunRow) => Promise<unknown> = (row) => runResearch(admin, cloud, row),
): Promise<number> {
  const quiet = new Date(Date.now() - ORPHANED_AFTER_MS).toISOString();
  const { data, error } = await admin
    .from(TABLE)
    .select("*")
    .in("status", OPEN)
    .lt("heartbeat_at", quiet)
    .order("created_at", { ascending: true })
    .limit(10);
  if (error) throw error;
  let adopted = 0;
  for (const row of (data ?? []) as ResearchRunRow[]) {
    const { data: claimed } = await admin
      .from(TABLE)
      .update({ heartbeat_at: new Date().toISOString() })
      .eq("id", row.id)
      .in("status", OPEN)
      .lt("heartbeat_at", quiet)
      .select("id");
    if (!claimed || claimed.length === 0) continue;
    adopted += 1;
    void run(row).catch((failure) => console.error("[Tensor Research] An adopted run failed", failure));
  }
  return adopted;
}

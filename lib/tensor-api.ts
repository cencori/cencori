import "server-only";

import { createAdminClient } from "@/lib/supabaseAdmin";
import { checkCustomRateLimit } from "@/lib/rate-limit";
import { readApiKeyById, resolveApiKey, webhookSecretOf, type ApiKeyRow } from "@/lib/tensor-api-keys";
import { queueBackgroundTurn, runBackgroundTurn, type BackgroundTurnRow } from "@/lib/tensor-background-turn";
import type { TensorCloudConfig } from "@/lib/tensor-cloud";
import type { TensorCloudTask } from "@/lib/tensor-cloud-tasks";

/**
 * The Tensor API: someone else's product has Tensor build sites for its own users. With a key
 * (lib/tensor-api-keys.ts) it makes projects in the key's account, sends them messages (each a
 * turn run on the project's machine with nobody's browser open, lib/tensor-background-turn.ts),
 * publishes them, sets their variables and takes their code. Everything is billed to the account,
 * as the same work on the website is. Projects made this way are the partner's: they are not
 * listed on the website, have their own limits (MAX_API_PROJECTS, API_RUNNING_MAX) and are
 * published without Tensor's badge.
 */

type Admin = ReturnType<typeof createAdminClient>;

/** Projects an account may keep through the API. A sleeping one costs only its disk. */
export const MAX_API_PROJECTS = 200;
/** Requests a key may make a minute. */
const REQUESTS_PER_MINUTE = 120;
/** The longest message a turn takes. */
export const MAX_PROMPT = 20_000;
/** The largest download of a project's files. */
const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;

const WORKSPACE = "/data/repo";
const TOOL = "/data/home/tools/tensor.mjs";
const TURNS = "tensor_cloud_background_turns";

const BUSY = "Tensor is working in as many of this account's API projects as it can at once. Try again when one has finished.";

export type ApiSession = { admin: Admin; key: ApiKeyRow; userId: string };

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
  }
}

export function apiJson(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

export function apiFailure(error: unknown): Response {
  if (error instanceof ApiError) return apiJson({ error: { code: error.code, message: error.message } }, error.status);
  console.error("[Tensor API] Request failed", error);
  return apiJson({ error: { code: "unavailable", message: "Tensor could not do that right now. Try again shortly." } }, 503);
}

/** The key a request carries, held to its rate. */
export async function authenticateApi(request: Request): Promise<ApiSession> {
  const admin = createAdminClient();
  const key = await resolveApiKey(admin, request.headers.get("authorization"));
  if (!key) throw new ApiError("Send a Tensor API key as Authorization: Bearer tak_…", 401, "unauthenticated");
  const limited = await checkCustomRateLimit(`tensor_api:${key.id}`, REQUESTS_PER_MINUTE, 60).catch(() => ({ allowed: true }));
  if (!limited.allowed) throw new ApiError(`At most ${REQUESTS_PER_MINUTE} requests a minute per key.`, 429, "rate_limited");
  return { admin, key, userId: key.user_id };
}

export async function cloudConfig(): Promise<TensorCloudConfig> {
  const { readTensorCloudConfig } = await import("@/lib/tensor-cloud");
  const config = readTensorCloudConfig();
  if (!config) throw new ApiError("Tensor projects are not available here.", 503, "unavailable");
  return config;
}

// ---------------------------------------------------------------------------------------------
// Projects

/** One of the account's API projects (made through any of its keys), or a 404. */
export async function readApiProject(session: ApiSession, id: string): Promise<TensorCloudTask> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError("That project does not exist.", 404, "not_found");
  const { data, error } = await session.admin
    .from("tensor_cloud_tasks")
    .select("*")
    .eq("id", id)
    .eq("user_id", session.userId)
    .not("api_key_id", "is", null)
    .neq("status", "deleted")
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new ApiError("That project does not exist.", 404, "not_found");
  return data as TensorCloudTask;
}

const STATUS: Record<string, string> = { creating: "creating", ready: "awake", stopped: "asleep", failed: "failed" };

/** A project as the API shows it: never the machine. */
export async function projectJson(admin: Admin, config: TensorCloudConfig, task: TensorCloudTask) {
  const { readDeployment, sitesDomainOf } = await import("@/lib/tensor-cloud-tasks");
  const deployment = await readDeployment(admin, task.id).catch(() => null);
  const domain = deployment?.published_at ? await sitesDomainOf(config) : null;
  return {
    id: task.id,
    name: task.project_name,
    status: STATUS[task.status] ?? task.status,
    repository_url: task.repository_url,
    created_at: task.created_at,
    updated_at: task.updated_at,
    site: deployment?.published_at
      ? {
          url: `https://${deployment.name}.${domain}`,
          kind: deployment.kind === "app" ? "app" : "static",
          published_at: deployment.published_at,
        }
      : null,
  };
}

export async function listApiProjects(session: ApiSession, opts: { limit: number; before: string | null }): Promise<TensorCloudTask[]> {
  let query = session.admin
    .from("tensor_cloud_tasks")
    .select("*")
    .eq("user_id", session.userId)
    .not("api_key_id", "is", null)
    .neq("status", "deleted")
    .order("created_at", { ascending: false })
    .limit(opts.limit);
  if (opts.before) query = query.lt("created_at", opts.before);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as TensorCloudTask[];
}

export async function createApiProject(session: ApiSession, body: Record<string, unknown>): Promise<TensorCloudTask> {
  const config = await cloudConfig();
  const { normalizeProjectName, normalizeRepositoryRef, normalizeRepositoryUrl } = await import("@/lib/tensor-cloud");
  const { readCloudAccess, RunningTaskLimitError } = await import("@/lib/tensor-cloud-tasks");
  const { createProject } = await import("@/lib/tensor-cloud-projects");

  const given = (value: unknown) => value !== undefined && value !== null && value !== "";
  const repositoryUrl = given(body.repository_url) ? normalizeRepositoryUrl(body.repository_url) : null;
  if (given(body.repository_url) && !repositoryUrl) {
    throw new ApiError("repository_url must be a public GitHub repository, like https://github.com/owner/name.", 400, "bad_repository");
  }
  const repositoryRef = repositoryUrl && given(body.repository_ref) ? normalizeRepositoryRef(body.repository_ref) : null;
  if (repositoryUrl && given(body.repository_ref) && !repositoryRef) throw new ApiError("repository_ref is not a valid branch name.", 400, "bad_repository");
  const name =
    normalizeProjectName(body.name) ?? (repositoryUrl ? repositoryUrl.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "") : null);
  if (!name) throw new ApiError("Give the project a name.", 400, "name_required");

  const access = await readCloudAccess(session.admin, session.userId);
  if (!access.tasks) throw new ApiError("The account's plan does not include Tensor projects. Choose a paid plan on tensorade.app.", 402, "plan_required");
  const { count, error } = await session.admin
    .from("tensor_cloud_tasks")
    .select("id", { count: "exact", head: true })
    .eq("user_id", session.userId)
    .not("api_key_id", "is", null)
    .not("status", "in", "(deleted,failed)");
  if (error) throw error;
  if ((count ?? 0) >= MAX_API_PROJECTS) {
    throw new ApiError(`An account can keep ${MAX_API_PROJECTS} projects made through the API. Delete one to make another.`, 409, "project_limit");
  }
  try {
    const made = await createProject(session.admin, config, {
      owner: session.userId,
      viewer: session.userId,
      title: null,
      projectName: name,
      repositoryUrl,
      repositoryRef,
      apiKeyId: session.key.id,
    });
    if (!made.ok) {
      if (made.code === "running_limit") throw new ApiError(BUSY, 409, "busy");
      throw new ApiError(made.error, made.status, made.code ?? "unavailable");
    }
    return made.task;
  } catch (error) {
    if (error instanceof RunningTaskLimitError) throw new ApiError(BUSY, 409, "busy");
    throw error;
  }
}

export async function deleteApiProject(session: ApiSession, task: TensorCloudTask): Promise<void> {
  const config = await cloudConfig();
  const { sitesFly } = await import("@/lib/tensor-cloud");
  const { destroyTask } = await import("@/lib/tensor-cloud-tasks");
  const { SandboxMachines } = await import("@/lib/tensor-agent37");
  await destroyTask(session.admin, new SandboxMachines(config), task, sitesFly(config));
}

// ---------------------------------------------------------------------------------------------
// Turns

const TURN_STATUS: Record<BackgroundTurnRow["status"], string> = {
  queued: "queued",
  busy: "queued",
  running: "running",
  completed: "completed",
  failed: "failed",
  interrupted: "failed",
};

export function turnJson(row: BackgroundTurnRow) {
  // A row still "busy" after its run ended waited too long for room.
  const status = row.finished_at && (row.status === "busy" || row.status === "queued") ? "failed" : TURN_STATUS[row.status];
  return {
    id: row.id,
    project_id: row.task_id,
    status,
    message: row.prompt,
    reply: row.reply,
    error: status === "failed" ? (row.error ?? "The turn did not finish.") : null,
    created_at: row.created_at,
    started_at: row.started_at,
    finished_at: row.finished_at,
  };
}

/** One of the account's API turns, or a 404. */
export async function readApiTurn(session: ApiSession, id: string): Promise<BackgroundTurnRow> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError("That turn does not exist.", 404, "not_found");
  const { data, error } = await session.admin.from(TURNS).select("*").eq("id", id).eq("user_id", session.userId).eq("source", "api").maybeSingle();
  if (error) throw error;
  if (!data) throw new ApiError("That turn does not exist.", 404, "not_found");
  return data as BackgroundTurnRow;
}

export async function listApiTurns(session: ApiSession, taskId: string, limit: number): Promise<BackgroundTurnRow[]> {
  const { data, error } = await session.admin
    .from(TURNS)
    .select("*")
    .eq("task_id", taskId)
    .eq("user_id", session.userId)
    .eq("source", "api")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as BackgroundTurnRow[];
}

/** Queues a message as a turn in the project. The caller runs it after answering (runApiTurn). */
export async function queueApiTurn(session: ApiSession, task: TensorCloudTask, body: Record<string, unknown>): Promise<BackgroundTurnRow> {
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message) throw new ApiError("Send the message to Tensor as message.", 400, "message_required");
  if (message.length > MAX_PROMPT) throw new ApiError(`A message can be up to ${MAX_PROMPT} characters.`, 400, "message_too_long");
  if (task.status === "failed") throw new ApiError("This project could not be set up. Delete it and make another.", 409, "project_failed");
  // One turn at a time in a project: the next waits for this one.
  const { data: open } = await session.admin
    .from(TURNS)
    .select("id")
    .eq("task_id", task.id)
    .in("status", ["queued", "running", "busy"])
    .is("finished_at", null)
    .limit(1);
  if ((open ?? []).length > 0) throw new ApiError("Tensor is still working on this project's last message. Wait for it to finish.", 409, "turn_in_progress");
  return queueBackgroundTurn(session.admin, { userId: session.userId, taskId: task.id, prompt: message, source: "api", apiKeyId: session.key.id });
}

/**
 * Runs an API turn to its end, then tells the key's webhook. The project's guide and its `tensor`
 * command are written onto its machine first: an API project is never opened in a page, which is
 * what puts them there for the website's projects.
 */
export async function runApiTurn(admin: Admin, cloud: TensorCloudConfig, row: BackgroundTurnRow): Promise<void> {
  const { refreshTools } = await import("@/lib/tensor-bot-computer");
  await runBackgroundTurn(admin, cloud, row, {
    prepare: async (client) => {
      await refreshTools(client, row.task_id);
      return apiPrompt(row.prompt);
    },
  });
  const { data } = await admin.from(TURNS).select("*").eq("id", row.id).maybeSingle();
  if (data) await notifyTurn(admin, data as BackgroundTurnRow);
}

/**
 * The turn's prompt: the message as it came, with what Tensor needs to know about where it came
 * from. Nobody can answer a question during the turn, and publishing is the caller's to ask for.
 */
export function apiPrompt(message: string): string {
  return [
    "This message comes through the Tensor API, from another product building this project for one of its users. Nobody can answer questions while you work: make sensible choices, and say in your last message what you assumed. Do not publish the project unless this message asks you to; the product publishes it when it is ready.",
    "",
    message,
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------
// Webhooks

/** Tells the key's webhook how a turn ended, signed; tried three times. */
export async function notifyTurn(admin: Admin, row: BackgroundTurnRow): Promise<void> {
  if (!row.api_key_id) return;
  const key = await readApiKeyById(admin, row.api_key_id);
  const secret = key ? webhookSecretOf(key) : null;
  if (!key?.webhook_url || !secret || key.revoked_at) return;
  const turn = turnJson(row);
  const { createHmac, randomUUID } = await import("node:crypto");
  const body = JSON.stringify({
    id: `evt_${randomUUID().replace(/-/g, "")}`,
    type: turn.status === "completed" ? "turn.completed" : "turn.failed",
    created_at: new Date().toISOString(),
    data: { turn },
  });
  const { safeOutboundFetch } = await import("@/lib/security/outbound-url");
  for (const wait of [0, 10_000, 60_000]) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
    try {
      const response = await safeOutboundFetch(key.webhook_url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": "Tensor-Webhooks/1", "Tensor-Signature": `t=${timestamp},v1=${signature}` },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      await response.body?.cancel().catch(() => undefined);
      if (response.ok) return;
    } catch {
      // Tried again below.
    }
  }
  console.error(`[Tensor API] The webhook of key ${key.id} did not take turn ${row.id}`);
}

// ---------------------------------------------------------------------------------------------
// On the project's machine: publishing, files

type Exec = { exitCode: number; stdout: string; stderr: string };

async function onMachine<T>(session: ApiSession, task: TensorCloudTask, work: (client: import("@/lib/tensor-runtime-client").RuntimeClient) => Promise<T>): Promise<T> {
  const config = await cloudConfig();
  const { connectSandbox } = await import("@/lib/tensor-cloud-connect");
  const { RuntimeClient } = await import("@/lib/tensor-runtime-client");
  const connection = await connectSandbox(session.admin, config, session.userId, task.id);
  if (!connection.ok) {
    if (connection.code === "running_limit") throw new ApiError(BUSY, 409, "busy");
    throw new ApiError(connection.error, connection.status, connection.code ?? "unavailable");
  }
  const origin = (process.env.TENSOR_WEB_ORIGIN?.trim() || "https://tensorade.app").replace(/\/+$/, "");
  const client = new RuntimeClient(connection.url, origin);
  try {
    await client.ready;
    return await work(client);
  } finally {
    client.close();
  }
}

function run(client: import("@/lib/tensor-runtime-client").RuntimeClient, command: string[], timeoutMs: number): Promise<Exec> {
  return client.request<Exec>("command/exec", { command, cwd: WORKSPACE, timeoutMs }, timeoutMs + 15_000);
}

/** Publishes the project at <name>.cencori.app, with the very command Tensor itself publishes with. */
export async function publishApiProject(session: ApiSession, task: TensorCloudTask, body: Record<string, unknown>): Promise<void> {
  const name = typeof body.name === "string" ? body.name.trim().toLowerCase() : "";
  if (name && !/^[a-z0-9-]{3,40}$/.test(name)) throw new ApiError("name must be 3 to 40 letters, digits or dashes.", 400, "bad_name");
  const ran = await onMachine(session, task, async (client) => {
    const { refreshTools } = await import("@/lib/tensor-bot-computer");
    await refreshTools(client, task.id);
    return run(client, ["node", TOOL, "publish", ...(name ? ["--name", name] : [])], 10 * 60_000);
  });
  if (ran.exitCode !== 0) {
    const said = `${ran.stderr}\n${ran.stdout}`.trim().split("\n").filter(Boolean).slice(-6).join("\n");
    throw new ApiError(said || "Publishing did not finish.", 422, /taken/i.test(said) ? "name_taken" : "publish_failed");
  }
}

/** The project's files, without what builds make again, as a .tar.gz. */
export async function downloadApiProject(session: ApiSession, task: TensorCloudTask): Promise<Buffer> {
  return onMachine(session, task, async (client) => {
    const archive = "/tmp/tensor-api-download.tgz";
    const made = await run(
      client,
      [
        "sh",
        "-c",
        `tar czf ${archive} --exclude=./node_modules --exclude=./.next --exclude=./dist --exclude=./build --exclude=./.cache -C ${WORKSPACE} . && stat -c %s ${archive}`,
      ],
      5 * 60_000,
    );
    if (made.exitCode !== 0) throw new ApiError("The project's files could not be packed.", 503, "unavailable");
    if (Number(made.stdout.trim()) > MAX_DOWNLOAD_BYTES) {
      await run(client, ["rm", "-f", archive], 30_000).catch(() => undefined);
      throw new ApiError("The project is too big to download this way.", 413, "too_large");
    }
    const read = await client.request<{ dataBase64: string }>("fs/readFile", { path: archive }, 120_000);
    await run(client, ["rm", "-f", archive], 30_000).catch(() => undefined);
    return Buffer.from(read.dataBase64, "base64");
  });
}

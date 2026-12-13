import "server-only";

import { createAdminClient } from "@/lib/supabaseAdmin";
import { checkCustomRateLimit } from "@/lib/rate-limit";
import { DomainError } from "@/lib/tensor-api-domains";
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
  if (error instanceof ApiError || error instanceof DomainError) {
    return apiJson({ error: { code: error.code, message: error.message } }, error.status);
  }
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
  const { listDomains, domainJson } = await import("@/lib/tensor-api-domains");
  const domains = await listDomains(admin, task.id).catch(() => []);
  return {
    id: task.id,
    name: task.project_name,
    external_id: task.api_external_id ?? null,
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
    domains: domains.map(domainJson),
  };
}

export async function listApiProjects(
  session: ApiSession,
  opts: { limit: number; before: string | null; externalId?: string | null },
): Promise<TensorCloudTask[]> {
  let query = session.admin
    .from("tensor_cloud_tasks")
    .select("*")
    .eq("user_id", session.userId)
    .not("api_key_id", "is", null)
    .neq("status", "deleted")
    .order("created_at", { ascending: false })
    .limit(opts.limit);
  if (opts.before) query = query.lt("created_at", opts.before);
  if (opts.externalId) query = query.eq("api_external_id", opts.externalId);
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
  const externalId = normalizeExternalId(body.external_id);
  if (given(body.external_id) && !externalId) throw new ApiError("external_id must be text of up to 200 characters.", 400, "bad_external_id");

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
    if (!externalId) return made.task;
    const { error: named } = await session.admin.from("tensor_cloud_tasks").update({ api_external_id: externalId }).eq("id", made.task.id);
    if (named) throw named;
    return { ...made.task, api_external_id: externalId };
  } catch (error) {
    if (error instanceof RunningTaskLimitError) throw new ApiError(BUSY, 409, "busy");
    throw error;
  }
}

/** The partner's own id for whoever a project is for: free text, kept to group usage by. */
export function normalizeExternalId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  return id && id.length <= 200 && !/[\u0000-\u001f]/.test(id) ? id : null;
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
  // Files sent with it (a logo, photos) are put in the project first, and the message says where.
  let prompt = message;
  if (body.attachments !== undefined) {
    if (!Array.isArray(body.attachments)) throw new ApiError("attachments must be a list of files.", 400, "bad_file");
    const files = await readUploadList(body.attachments);
    if (files.length) {
      const paths = await uploadApiFiles(session, task, files);
      prompt = `${message}\n\nFiles sent with this message, now in the project:\n${paths.map((path) => `- ${path}`).join("\n")}`;
    }
  }
  return queueBackgroundTurn(session.admin, { userId: session.userId, taskId: task.id, prompt, source: "api", apiKeyId: session.key.id });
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
  }  // Its own domains go with it: the gateway learns them for the site as it is now published.
  const { syncDomains } = await import("@/lib/tensor-api-domains");
  await syncDomains(session.admin, await cloudConfig(), task.id).catch((error) => console.error("[Tensor API] Domains after publishing", error));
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

/**
 * Takes the project's site down, keeping the project: its machine and files stay, its address is
 * let go, and its domains wait (kept, served again when it is published again). An app's server and
 * its data go first, as on the website.
 */
export async function unpublishApiProject(session: ApiSession, task: TensorCloudTask): Promise<void> {
  const config = await cloudConfig();
  const { gatewayHttpUrl, signDeployTicket, sitesFly } = await import("@/lib/tensor-cloud");
  const { deleteDeployment, destroySiteMachine, readDeployment } = await import("@/lib/tensor-cloud-tasks");
  const deployment = await readDeployment(session.admin, task.id);
  if (!deployment) return;
  if ((deployment.machine_id || deployment.volume_id) && !(await destroySiteMachine(session.admin, sitesFly(config), deployment))) {
    throw new ApiError("Tensor could not take this app down. Try again shortly.", 503, "unavailable");
  }
  await deleteDeployment(session.admin, task.id);
  const ticket = signDeployTicket({ userId: task.user_id, taskId: task.id, name: deployment.name, action: "remove" }, config.ticketSecret);
  const removed = await fetch(`${gatewayHttpUrl(config.gatewayUrl)}/v1/sites?ticket=${encodeURIComponent(ticket)}`, {
    method: "DELETE",
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!removed?.ok) console.error(`[Tensor API] The gateway did not take down the site of ${task.id}: ${removed?.status ?? "no answer"}`);
}

// ---------------------------------------------------------------------------------------------
// Preview

/**
 * Starts the project's preview on its machine (an app with its own server is installed and started,
 * anything else served as files) and gives its address: a private link, not the published site,
 * that wakes the machine when it is visited. It stops itself after ten minutes without a visit;
 * asking again starts it again, with the project as it is then.
 */
export async function previewApiProject(session: ApiSession, task: TensorCloudTask): Promise<{ url: string }> {
  const config = await cloudConfig();
  const { connectSandbox } = await import("@/lib/tensor-cloud-connect");
  const { readVariables } = await import("@/lib/tensor-cloud-tasks");
  const { LAUNCH_PREVIEW_SCRIPT } = await import("@/lib/tensor-preview-server");
  const connection = await connectSandbox(session.admin, config, session.userId, task.id);
  if (!connection.ok) {
    if (connection.code === "running_limit") throw new ApiError(BUSY, 409, "busy");
    throw new ApiError(connection.error, connection.status, connection.code ?? "unavailable");
  }
  // The connection's address, turned into the gateway's question about the same ticket.
  const asked = new URL(connection.url);
  asked.protocol = asked.protocol === "ws:" ? "http:" : "https:";
  asked.pathname = "/v1/preview";
  asked.searchParams.set("name", String(task.project_name ?? "preview").slice(0, 80));
  const [address, variables] = await Promise.all([
    fetch(asked, { cache: "no-store", signal: AbortSignal.timeout(15_000) }).then(async (response) => {
      const body = (await response.json().catch(() => ({}))) as { host?: unknown };
      if (!response.ok || typeof body.host !== "string" || !/^[a-z0-9.-]+$/.test(body.host)) {
        throw new ApiError("Previews are not available just now.", 503, "unavailable");
      }
      return body.host;
    }),
    readVariables(session.admin, config, task.id).catch(() => [] as { name: string; value: string }[]),
  ]);
  const env = Object.fromEntries(variables.map((one) => [one.name, one.value]));
  const { RuntimeClient } = await import("@/lib/tensor-runtime-client");
  const origin = (process.env.TENSOR_WEB_ORIGIN?.trim() || "https://tensorade.app").replace(/\/+$/, "");
  const client = new RuntimeClient(connection.url, origin);
  try {
    await client.ready;
    const ran = await client.request<Exec>("command/exec", { command: ["node", "-e", LAUNCH_PREVIEW_SCRIPT], cwd: WORKSPACE, env, timeoutMs: 60_000 }, 75_000);
    if (ran.exitCode !== 0) {
      const said = `${ran.stdout}\n${ran.stderr}`.trim().split("\n").filter(Boolean).slice(-8).join("\n");
      throw new ApiError(said ? `The preview did not start:\n${said}` : "The preview did not start.", 422, "preview_failed");
    }
  } finally {
    client.close();
  }
  return { url: `https://${address}` };
}

// ---------------------------------------------------------------------------------------------
// Files sent in: logos, photos

const MAX_UPLOAD_FILES = 20;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_UPLOAD_TOTAL = 40 * 1024 * 1024;
/** Where files sent in are put, in the project, unless a path is given. */
const UPLOADS = "uploads";

export type Upload = { path: string; bytes: Buffer };

/** A path inside the project, or null: relative, no dot-parts, nothing climbing out. */
export function normalizeUploadPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const parts = value.trim().replace(/\\/g, "/").split("/").filter((part) => part && part !== ".");
  if (!parts.length || parts.length > 8 || value.trim().startsWith("/")) return null;
  if (parts.some((part) => part.startsWith(".") || part.length > 120 || !/^[\w\-. @()+,]+$/.test(part))) return null;
  if (parts[0] === "node_modules") return null;
  return parts.join("/");
}

function fileName(value: unknown, fallback: string): string {
  const name = typeof value === "string" ? value.trim().split(/[\\/]/).pop() ?? "" : "";
  return normalizeUploadPath(name) ? name : fallback;
}

/**
 * The files of a request, from JSON (`files: [{ path?, name?, url | data_base64 }]`) or a
 * multipart form (each file field, its path the field's file name under uploads/, or a `path`
 * field naming the folder). A url is fetched from here: public https addresses only.
 */
export async function readUploads(request: Request, key = "files"): Promise<Upload[]> {
  const type = request.headers.get("content-type") ?? "";
  const files: Upload[] = [];
  let total = 0;
  const add = (path: string, bytes: Buffer) => {
    if (bytes.length > MAX_UPLOAD_BYTES) throw new ApiError(`${path} is bigger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`, 413, "file_too_large");
    total += bytes.length;
    if (total > MAX_UPLOAD_TOTAL) throw new ApiError(`At most ${MAX_UPLOAD_TOTAL / 1024 / 1024} MB of files at once.`, 413, "too_large");
    if (files.length >= MAX_UPLOAD_FILES) throw new ApiError(`At most ${MAX_UPLOAD_FILES} files at once.`, 400, "too_many_files");
    files.push({ path, bytes });
  };
  if (type.startsWith("multipart/form-data")) {
    const form = await request.formData().catch(() => null);
    if (!form) throw new ApiError("The form could not be read.", 400, "bad_request");
    const folder = form.get("path");
    const base = typeof folder === "string" && folder.trim() ? normalizeUploadPath(folder) : UPLOADS;
    if (!base) throw new ApiError("path is not a folder inside the project.", 400, "bad_path");
    for (const [, value] of form.entries()) {
      if (typeof value === "string") continue;
      add(`${base}/${fileName(value.name, `file-${files.length + 1}`)}`, Buffer.from(await value.arrayBuffer()));
    }
    return files;
  }
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const list = body?.[key];
  if (!Array.isArray(list)) return files;
  return readUploadList(list);
}

/** As readUploads, for a list already read (a message's attachments). */
export async function readUploadList(list: unknown[]): Promise<Upload[]> {
  if (list.length > MAX_UPLOAD_FILES) throw new ApiError(`At most ${MAX_UPLOAD_FILES} files at once.`, 400, "too_many_files");
  const { fetchPublicHttps } = await import("@/lib/oauth/site-icon");
  const files: Upload[] = [];
  let total = 0;
  for (const [index, entry] of list.entries()) {
    const item = (entry ?? {}) as Record<string, unknown>;
    const fallback = typeof item.url === "string" ? fileName(new URL(item.url, "https://x").pathname, `file-${index + 1}`) : `file-${index + 1}`;
    const path = item.path !== undefined ? normalizeUploadPath(item.path) : `${UPLOADS}/${fileName(item.name, fallback)}`;
    if (!path) throw new ApiError(`files[${index}].path is not a path inside the project.`, 400, "bad_path");
    let bytes: Buffer;
    if (typeof item.data_base64 === "string") {
      bytes = Buffer.from(item.data_base64, "base64");
    } else if (typeof item.url === "string") {
      const fetched = await fetchPublicHttps(item.url, MAX_UPLOAD_BYTES);
      if (!fetched) throw new ApiError(`files[${index}].url could not be fetched (public https addresses, up to 10 MB).`, 422, "fetch_failed");
      bytes = fetched.body;
    } else {
      throw new ApiError(`files[${index}] needs a url or data_base64.`, 400, "bad_file");
    }
    if (bytes.length > MAX_UPLOAD_BYTES) throw new ApiError(`${path} is bigger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`, 413, "file_too_large");
    total += bytes.length;
    if (total > MAX_UPLOAD_TOTAL) throw new ApiError(`At most ${MAX_UPLOAD_TOTAL / 1024 / 1024} MB of files at once.`, 413, "too_large");
    files.push({ path, bytes });
  }
  return files;
}

/** Puts files into the project, replacing any at the same paths. Answers the paths written. */
export async function uploadApiFiles(session: ApiSession, task: TensorCloudTask, files: Upload[]): Promise<string[]> {
  if (!files.length) throw new ApiError("Send at least one file.", 400, "files_required");
  return onMachine(session, task, async (client) => {
    for (const file of files) {
      const full = `${WORKSPACE}/${file.path}`;
      await client.request("fs/createDirectory", { path: full.slice(0, full.lastIndexOf("/")), recursive: true }, 30_000);
      await client.request("fs/writeFile", { path: full, dataBase64: file.bytes.toString("base64") }, 120_000);
    }
    return files.map((file) => file.path);
  });
}

// ---------------------------------------------------------------------------------------------
// Usage

/** What an API project's disk costs a day while it is kept: Agent37's disk price, with the usual markup. */
export const API_DISK_MICROUSD_PER_DAY = 16_426;

export type UsageRow = { task_id: string; api_key_id: string | null; kind: "turns" | "disk"; units: number; cost_microusd: number };

/** What the account's API projects cost between two times, by project, key and kind. */
export async function readApiUsage(admin: Admin, userId: string, from: Date, to: Date): Promise<UsageRow[]> {
  const { data, error } = await admin.rpc("tensor_api_usage", { p_user_id: userId, p_from: from.toISOString(), p_to: to.toISOString() });
  if (error) throw error;
  return ((data ?? []) as UsageRow[]).map((row) => ({ ...row, units: Number(row.units), cost_microusd: Number(row.cost_microusd) }));
}

export type UsageGroup = "key" | "project" | "external_id";

/** Usage summed by what the partner bills by: key, project, or their own id for the project. */
export async function summarizeApiUsage(admin: Admin, userId: string, rows: UsageRow[], by: UsageGroup) {
  const ids = [...new Set(rows.map((row) => row.task_id))];
  const tasks = new Map<string, { name: string | null; external_id: string | null }>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await admin
      .from("tensor_cloud_tasks")
      .select("id, project_name, api_external_id")
      .eq("user_id", userId)
      .in("id", ids.slice(i, i + 200));
    if (error) throw error;
    for (const task of data ?? []) tasks.set(task.id as string, { name: (task.project_name as string) ?? null, external_id: (task.api_external_id as string) ?? null });
  }
  const groups = new Map<string, { turns: number; turns_cost_microusd: number; disk_cost_microusd: number; projects: Set<string> }>();
  for (const row of rows) {
    const task = tasks.get(row.task_id);
    const id = by === "key" ? (row.api_key_id ?? "") : by === "project" ? row.task_id : (task?.external_id ?? "");
    const group = groups.get(id) ?? { turns: 0, turns_cost_microusd: 0, disk_cost_microusd: 0, projects: new Set<string>() };
    if (row.kind === "turns") {
      group.turns += row.units;
      group.turns_cost_microusd += row.cost_microusd;
    } else {
      group.disk_cost_microusd += row.cost_microusd;
    }
    group.projects.add(row.task_id);
    groups.set(id, group);
  }
  const usd = (micro: number) => Math.round(micro) / 1_000_000;
  return [...groups.entries()]
    .map(([id, group]) => ({
      [by === "key" ? "key_id" : by === "project" ? "project_id" : "external_id"]: id || null,
      ...(by === "project" ? { name: tasks.get(id)?.name ?? null, external_id: tasks.get(id)?.external_id ?? null } : {}),
      projects: group.projects.size,
      turns: group.turns,
      cost_usd: usd(group.turns_cost_microusd + group.disk_cost_microusd),
      turns_cost_usd: usd(group.turns_cost_microusd),
      disk_cost_usd: usd(group.disk_cost_microusd),
    }))
    .sort((a, b) => b.cost_usd - a.cost_usd);
}

/**
 * Charges each kept API project's disk for one day (once a day, from the daily cron), to its
 * account's allowance and then credits, as a turn is. Once per project per day, however often run.
 */
export async function chargeApiDisks(admin: Admin, day = new Date()): Promise<{ charged: number; failed: number }> {
  const date = day.toISOString().slice(0, 10);
  const totals = { charged: 0, failed: 0 };
  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const { data, error } = await admin
      .from("tensor_cloud_tasks")
      .select("id, user_id")
      .not("api_key_id", "is", null)
      .not("status", "in", "(deleted,failed)")
      .gt("id", after)
      .order("id", { ascending: true })
      .limit(500);
    if (error) throw error;
    const tasks = (data ?? []) as { id: string; user_id: string }[];
    if (!tasks.length) break;
    for (const task of tasks) {
      const { error: charged } = await admin.rpc("tensor_record_account_charge", {
        p_user_id: task.user_id,
        p_request_id: `api-disk:${task.id}:${date}`,
        p_cost_microusd: API_DISK_MICROUSD_PER_DAY,
        p_metadata: { kind: "api_disk", task_id: task.id, day: date },
      });
      if (charged) {
        totals.failed += 1;
        console.error(`[Tensor API] Charging the disk of ${task.id} failed`, charged);
      } else {
        totals.charged += 1;
      }
    }
    after = tasks[tasks.length - 1].id;
  }
  return totals;
}

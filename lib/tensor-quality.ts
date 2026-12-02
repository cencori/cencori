import "server-only";

import { peopleOf } from "@/lib/tensor-teams";
import { adminUsers } from "@/lib/auth/admin-users";
import type { createAdminClient } from "@/lib/supabaseAdmin";
import { gatewayHttpUrl, signDeployTicket, type TensorCloudConfig } from "@/lib/tensor-cloud";
import { profileJson, readProfileRow } from "@/lib/tensor-profile";

/**
 * Quality (usequality.app): visitor feedback on the apps people publish with Tensor.
 *
 * Tensor is one Quality app with partner access. Its server asks Quality for a token with its own
 * client id and secret (no one signs in to Quality), and speaks for every Tensor team with it, by
 * Tensor's own ids: Quality never hands Tensor ids to keep. Tensor has no teams yet, so each
 * person is a team of one, with the same id; each project is an app, at its published address.
 *
 * Registering an app returns its site id. The gateway adds Quality's script to the project's
 * pages with it (cloud/gateway/src/quality.ts in the Tensor repository), so nothing is written into
 * the project's own code. The app is registered again on every publish, which keeps its address
 * current through a rename.
 *
 * Docs: https://docs.usequality.app/docs/connect/script/cencori
 */

type Admin = ReturnType<typeof createAdminClient>;

export type QualityConfig = { clientId: string; clientSecret: string; apiOrigin: string };
/** Who may comment: the project's team, signed in, or any visitor under a typed name. */
export type QualityMode = "members" | "anyone";
export type QualityLink = { task_id: string; user_id: string; mode: QualityMode; site_id: string | null };

const TABLE = "tensor_cloud_quality";

export function readQualityConfig(): QualityConfig | null {
  const clientId = process.env.QUALITY_CLIENT_ID?.trim();
  const clientSecret = process.env.QUALITY_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  const apiOrigin = (process.env.QUALITY_API_ORIGIN?.trim() || "https://server.usequality.app").replace(/\/+$/, "");
  return { apiOrigin, clientId, clientSecret };
}

// ---------------------------------------------------------------------------------------------
// The partner API

/** One token serves every team for an hour; it is asked for again shortly before then. */
let token: { value: string; expiresAt: number; clientId: string } | null = null;

export class QualityError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function partnerToken(config: QualityConfig, fetcher: typeof fetch, fresh = false): Promise<string> {
  if (!fresh && token && token.clientId === config.clientId && Date.now() < token.expiresAt) return token.value;
  const response = await fetcher(`${config.apiOrigin}/oauth/apps/token`, {
    body: new URLSearchParams({ grant_type: "client_credentials" }),
    headers: {
      authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    method: "POST",
    signal: AbortSignal.timeout(15_000),
  });
  const said = (await response.json().catch(() => ({}))) as { access_token?: unknown; expires_in?: unknown; error?: unknown };
  if (!response.ok || typeof said.access_token !== "string") {
    // Partner access not on yet reads as unauthorized_client: Quality has to switch it on.
    const reason = typeof said.error === "string" ? said.error : `status ${response.status}`;
    throw new QualityError(503, `Quality refused Tensor's credentials (${reason}).`);
  }
  const lifetime = typeof said.expires_in === "number" ? said.expires_in : 3600;
  token = { clientId: config.clientId, expiresAt: Date.now() + Math.max(60, lifetime - 120) * 1000, value: said.access_token };
  return token.value;
}

/** A call to the partner API, with a fresh token once if the cached one was turned down. */
async function partner<T>(
  config: QualityConfig,
  method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  fetcher: typeof fetch = fetch,
): Promise<T> {
  for (const fresh of [false, true]) {
    const response = await fetcher(`${config.apiOrigin}/api/v1/partner${path}`, {
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: {
        authorization: `Bearer ${await partnerToken(config, fetcher, fresh)}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      method,
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 401 && !fresh) continue;
    if (response.status === 204) return undefined as T;
    const said = (await response.json().catch(() => ({}))) as { error?: unknown };
    if (!response.ok) {
      throw new QualityError(
        response.status === 404 ? 404 : response.status === 409 ? 409 : 503,
        typeof said.error === "string" ? said.error : `Quality answered ${response.status}.`,
      );
    }
    return said as T;
  }
  throw new QualityError(503, "Quality refused Tensor's token.");
}

const path = (value: string) => encodeURIComponent(value);

/** The person behind a Tensor account, as Quality shows them: name, email, picture. */
async function person(admin: Admin, userId: string) {
  const [{ data }, row] = await Promise.all([adminUsers.getUserById(userId), readProfileRow(admin, userId)]);
  if (!data.user?.email) throw new QualityError(400, "Your account has no email address for Quality.");
  const profile = profileJson(row, data.user);
  return {
    avatar_url: profile.avatarUrl && profile.avatarUrl.startsWith("https://") ? profile.avatarUrl : undefined,
    email: data.user.email,
    first_name: profile.firstName ?? undefined,
    id: userId,
    last_name: profile.lastName ?? undefined,
  };
}

/** A person's name as Quality shows it in threads, or null when they have none. */
export async function qualityName(admin: Admin, userId: string): Promise<string | null> {
  const [{ data }, row] = await Promise.all([adminUsers.getUserById(userId), readProfileRow(admin, userId)]);
  if (!data.user) return null;
  const profile = profileJson(row, data.user);
  return [profile.firstName, profile.lastName].filter(Boolean).join(" ").trim() || null;
}

/**
 * An owner's team at Quality: the owner, and the people they share a project with Quality on
 * (lib/tensor-teams.ts), so each of them lands on that app signed in, and their comments reach
 * Tensor. Only those projects' people: Quality's team spans all of the owner's apps, so someone
 * shared one project without Quality would otherwise see the threads and get the emails of the
 * ones with it (found 2026-12-01). `including`: a project whose Quality is being turned on now,
 * before its link is kept.
 */
export async function syncQualityTeam(
  admin: Admin,
  config: QualityConfig,
  userId: string,
  fetcher: typeof fetch = fetch,
  including?: string,
) {
  const owner = await person(admin, userId);
  const name = [owner.first_name, owner.last_name].filter(Boolean).join(" ") || owner.email;
  await partner(config, "PUT", `/teams/${path(userId)}`, {
    name,
    owner: { email: owner.email, first_name: owner.first_name, id: owner.id, last_name: owner.last_name },
  }, fetcher);
  // The people on the owner's projects with Quality on, once each: Quality's team is the owner's,
  // across all their apps.
  const { data: linked, error: unread } = await admin.from(TABLE).select("task_id").eq("user_id", userId);
  if (unread) throw unread;
  const withQuality = [...new Set([...((linked ?? []) as Array<{ task_id: string }>).map((row) => row.task_id), ...(including ? [including] : [])])];
  const shared = withQuality.length > 0 ? await peopleOf(admin, userId, withQuality) : [];
  const members = await Promise.all(
    shared.map((one) => ({ role: one.role, user_id: one.userId })).map(async (row) => {
      try {
        return { ...(await person(admin, row.user_id)), role: row.role };
      } catch {
        // Someone with no email address cannot be a Quality member; the rest still are.
        return null;
      }
    }),
  );
  await partner(
    config,
    "PUT",
    `/teams/${path(userId)}/members`,
    { members: [{ ...owner, role: "owner" }, ...members.filter((member) => member !== null)] },
    fetcher,
  );
}

/** Registers (or updates) a project as an app at its address; returns its site id. */
export async function upsertQualityApp(
  config: QualityConfig,
  input: { userId: string; taskId: string; name: string; productionUrl: string; mode: QualityMode },
  fetcher: typeof fetch = fetch,
): Promise<string> {
  const app = await partner<{ site_id?: unknown }>(config, "PUT", `/teams/${path(input.userId)}/projects/${path(input.taskId)}`, {
    name: input.name,
    production_mode: input.mode,
    production_url: input.productionUrl,
  }, fetcher);
  if (typeof app.site_id !== "string") throw new QualityError(503, "Quality did not return a site id.");
  return app.site_id;
}

/** Turns Quality off for a project; its comments stay with Quality. */
export function removeQualityApp(config: QualityConfig, userId: string, taskId: string, fetcher: typeof fetch = fetch) {
  return partner<void>(config, "DELETE", `/teams/${path(userId)}/projects/${path(taskId)}`, undefined, fetcher);
}

/** A project's feedback threads, newest first, as Quality lists them. */
export function qualityThreads(
  config: QualityConfig,
  userId: string,
  taskId: string,
  query: { status?: string; search?: string; limit?: number; cursor?: string },
  fetcher: typeof fetch = fetch,
) {
  const params = new URLSearchParams();
  if (query.status) params.set("status", query.status);
  if (query.search) params.set("search", query.search);
  if (query.cursor) params.set("cursor", query.cursor);
  params.set("limit", String(Math.min(Math.max(query.limit ?? 20, 1), 100)));
  return partner<unknown>(config, "GET", `/teams/${path(userId)}/projects/${path(taskId)}/threads?${params}`, undefined, fetcher);
}

/**
 * One thread with what led up to it: its comments and attachments, and the console messages,
 * failed network calls and clicks from the seconds before. Those last three are best effort: a
 * recording past Quality's retention simply leaves them out.
 */
export async function qualityThread(
  config: QualityConfig,
  userId: string,
  taskId: string,
  threadId: string,
  fetcher: typeof fetch = fetch,
) {
  const base = `/teams/${path(userId)}/projects/${path(taskId)}/threads/${path(threadId)}`;
  const optional = (suffix: string) =>
    partner<unknown>(config, "GET", `${base}/${suffix}`, undefined, fetcher).catch(() => null);
  const [thread, consoleLog, network, actions] = await Promise.all([
    partner<unknown>(config, "GET", base, undefined, fetcher),
    optional("console?limit=20"),
    optional("network?outcome=failed&limit=50"),
    optional("actions?limit=100"),
  ]);
  return { actions, console: consoleLog, network, thread };
}

// ---------------------------------------------------------------------------------------------
// Tensor in the thread (Step 11 of the guide)

/** Tensor's name and picture in threads, set once (scripts/quality-webhook.ts profile). */
export function setQualityProfile(
  config: QualityConfig,
  profile: { name: string; avatarUrl?: string; avatarShape?: "circle" | "square" },
  fetcher: typeof fetch = fetch,
) {
  return partner<{ name?: string; avatar_url?: string; avatar_shape?: string }>(
    config,
    "PUT",
    "/profile",
    {
      name: profile.name,
      ...(profile.avatarUrl === undefined ? {} : { avatar_url: profile.avatarUrl }),
      ...(profile.avatarShape === undefined ? {} : { avatar_shape: profile.avatarShape }),
    },
    fetcher,
  );
}

const threadPath = (userId: string, taskId: string, threadId: string) =>
  `/teams/${path(userId)}/projects/${path(taskId)}/threads/${path(threadId)}`;

/**
 * Replies in a thread as Tensor, under an id Tensor chooses: the same id again is the same reply,
 * so a retry never posts twice, and the reply can be edited later by that id. Markdown is fine.
 */
export function replyInQualityThread(
  config: QualityConfig,
  at: { userId: string; taskId: string; threadId: string },
  reply: { id: string; content: string },
  fetcher: typeof fetch = fetch,
) {
  return partner<{ id?: string }>(config, "POST", `${threadPath(at.userId, at.taskId, at.threadId)}/comments`, {
    content: reply.content.slice(0, 10_000),
    id: reply.id,
  }, fetcher);
}

/** Edits one of Tensor's own replies ("On it" becomes what was done). */
export function editQualityReply(
  config: QualityConfig,
  at: { userId: string; taskId: string; threadId: string },
  reply: { id: string; content: string },
  fetcher: typeof fetch = fetch,
) {
  return partner<{ id?: string }>(
    config,
    "PATCH",
    `${threadPath(at.userId, at.taskId, at.threadId)}/comments/${path(reply.id)}`,
    { content: reply.content.slice(0, 10_000) },
    fetcher,
  );
}

/** Resolves a thread, or opens it again, as Tensor. */
export function setQualityThreadStatus(
  config: QualityConfig,
  at: { userId: string; taskId: string; threadId: string },
  status: "resolved" | "open",
  fetcher: typeof fetch = fetch,
) {
  return partner<unknown>(config, "PATCH", threadPath(at.userId, at.taskId, at.threadId), { status }, fetcher);
}

/** One thread as Quality has it, comments included, without the recording around it. */
export function readQualityThread(config: QualityConfig, at: { userId: string; taskId: string; threadId: string }, fetcher: typeof fetch = fetch) {
  return partner<unknown>(config, "GET", threadPath(at.userId, at.taskId, at.threadId), undefined, fetcher);
}

/** Reacts to a comment as Tensor; a reaction already there is fine. */
export function reactToQualityComment(
  config: QualityConfig,
  at: { userId: string; taskId: string; threadId: string },
  commentId: string,
  emoji: string,
  fetcher: typeof fetch = fetch,
) {
  return partner<void>(config, "POST", `${threadPath(at.userId, at.taskId, at.threadId)}/comments/${path(commentId)}/reactions`, { emoji }, fetcher);
}

// ---------------------------------------------------------------------------------------------
// The gateway, and what is kept here

/** Tells the gateway to add Quality's script to the project's pages (a site id), or stop (null). */
export async function setGatewayQuality(
  config: TensorCloudConfig,
  task: { id: string; user_id: string },
  siteName: string,
  siteId: string | null,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const ticket = signDeployTicket({ action: "quality", name: siteName, taskId: task.id, userId: task.user_id }, config.ticketSecret);
  const response = await fetcher(`${gatewayHttpUrl(config.gatewayUrl)}/v1/sites/quality?ticket=${encodeURIComponent(ticket)}`, {
    body: JSON.stringify({ siteId }),
    headers: { "content-type": "application/json" },
    method: "PUT",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const said = (await response.json().catch(() => ({}))) as { error?: unknown };
    throw new QualityError(503, typeof said.error === "string" ? said.error : "Publishing could not be reached.");
  }
}

export async function readQualityLink(admin: Admin, taskId: string): Promise<QualityLink | null> {
  const { data, error } = await admin.from(TABLE).select("task_id, user_id, mode, site_id").eq("task_id", taskId).maybeSingle();
  if (error) throw error;
  return (data as QualityLink | null) ?? null;
}

async function writeQualityLink(admin: Admin, link: QualityLink): Promise<void> {
  const { error } = await admin.from(TABLE).upsert({ ...link, updated_at: new Date().toISOString() }, { onConflict: "task_id" });
  if (error) throw error;
}

async function deleteQualityLink(admin: Admin, taskId: string): Promise<void> {
  const { error } = await admin.from(TABLE).delete().eq("task_id", taskId);
  if (error) throw error;
}

/** A project's published address, from its site name and the domain sites are served under. */
export function publishedUrl(siteName: string, sitesDomain: string): string {
  return `https://${siteName}.${sitesDomain}`;
}

/**
 * Turns Quality on for a published project (or changes who may comment): its owner's team is
 * brought up to date, the app registered at its address, and the gateway told its site id.
 */
export async function enableQuality(
  admin: Admin,
  cloud: TensorCloudConfig,
  config: QualityConfig,
  input: {
    task: { id: string; user_id: string };
    title: string;
    siteName: string;
    sitesDomain: string;
    mode: QualityMode;
    /** What is kept already: the team is set up and the gateway has the site id, so only the app changes. */
    existing?: QualityLink | null;
  },
  fetcher: typeof fetch = fetch,
): Promise<QualityLink> {
  // Every time, not only the first: it is also how the team is put right after its people change.
  await syncQualityTeam(admin, config, input.task.user_id, fetcher, input.task.id);
  const siteId = await upsertQualityApp(config, {
    mode: input.mode,
    name: input.title,
    productionUrl: publishedUrl(input.siteName, input.sitesDomain),
    taskId: input.task.id,
    userId: input.task.user_id,
  }, fetcher);
  // Quality's site id never changes for an app, so the gateway is told only the first time.
  if (input.existing?.site_id !== siteId) await setGatewayQuality(cloud, input.task, input.siteName, siteId, fetcher);
  const link: QualityLink = { mode: input.mode, site_id: siteId, task_id: input.task.id, user_id: input.task.user_id };
  await writeQualityLink(admin, link);
  return link;
}

/** Turns Quality off: the gateway stops adding the script, Quality hides the app, comments stay. */
export async function disableQuality(
  admin: Admin,
  cloud: TensorCloudConfig,
  config: QualityConfig,
  task: { id: string; user_id: string },
  siteName: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  await setGatewayQuality(cloud, task, siteName, null, fetcher);
  await removeQualityApp(config, task.user_id, task.id, fetcher).catch((error: unknown) => {
    // Already gone at Quality is still off.
    if (!(error instanceof QualityError && error.status === 404)) throw error;
  });
  await deleteQualityLink(admin, task.id);
  // People who were on this project only are no longer on the owner's Quality team.
  await syncQualityTeam(admin, config, task.user_id, fetcher).catch((error: unknown) =>
    console.error("[Tensor Quality] Updating the team after turning Quality off failed", error),
  );
}

/**
 * A link that opens a project's published app with its owner already signed in to Quality, so
 * they never sign in to Quality themselves. Quality makes it for one person, app and site; it
 * works once, for five minutes, and the script takes the token off the address bar on arrival.
 * After that they stay signed in on that site in that browser.
 *
 * If Quality no longer knows the team, the person or the app (404), they are registered again
 * and the link asked for once more.
 */
export async function qualitySignInUrl(
  admin: Admin,
  config: QualityConfig,
  input: {
    link: QualityLink;
    title: string;
    siteName: string;
    sitesDomain: string;
    /** A page of the app to land on, such as "/settings"; the home page when left out. */
    path?: string;
    /** Who is signed in: a member of the project's team; its owner when left out. */
    memberId?: string;
  },
  fetcher: typeof fetch = fetch,
): Promise<string> {
  const home = publishedUrl(input.siteName, input.sitesDomain);
  const page = new URL(input.path && input.path.startsWith("/") ? input.path : "/", home);
  // Only a page of this app: a path such as "//elsewhere.test" must not move the link off it.
  if (page.origin !== new URL(home).origin) page.href = `${home}/`;
  page.hash = "";
  const { link } = input;
  const launch = () =>
    partner<{ url?: unknown }>(
      config,
      "POST",
      `/teams/${path(link.user_id)}/projects/${path(link.task_id)}/members/${path(input.memberId ?? link.user_id)}/embed/launch`,
      { url: page.href },
      fetcher,
    );

  let said: { url?: unknown };
  try {
    said = await launch();
  } catch (error) {
    if (!(error instanceof QualityError && error.status === 404)) throw error;
    await syncQualityTeam(admin, config, link.user_id, fetcher);
    await upsertQualityApp(config, {
      mode: link.mode,
      name: input.title,
      productionUrl: home,
      taskId: link.task_id,
      userId: link.user_id,
    }, fetcher);
    said = await launch();
  }
  if (typeof said.url !== "string" || new URL(said.url).origin !== page.origin) {
    throw new QualityError(503, "Quality did not return a sign-in link for this app.");
  }
  return said.url;
}

/**
 * After a publish: a project with Quality on is registered again at its (perhaps new) address and
 * the gateway reminded of its site id. A failure here never fails the publish.
 */
export async function refreshQualityAfterPublish(
  admin: Admin,
  cloud: TensorCloudConfig,
  input: { task: { id: string; user_id: string }; title: string; siteName: string; sitesDomain: string },
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const config = readQualityConfig();
  if (!config) return;
  const link = await readQualityLink(admin, input.task.id);
  if (!link) return;
  try {
    await enableQuality(admin, cloud, config, { ...input, mode: link.mode }, fetcher);
  } catch (error) {
    console.error(`[Tensor Quality] Keeping Quality on after publishing task ${input.task.id} failed`, error);
  }
}

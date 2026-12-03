import "server-only";

import { createHash } from "node:crypto";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import { openForUser, sealForUser, type TensorCloudConfig } from "@/lib/tensor-cloud";

/**
 * Tensor in Dayroom (database/brimble/4400_tensor_dayroom.sql), through Dayroom's independent-agent
 * API: Tensor is its own member of a workspace, with an Agent badge, in the rooms the workspace's
 * owner approved.
 *
 * Connecting starts on Tensor's site (/integrations/dayroom/start, also where Dayroom's own install
 * link sends people) and comes back to /integrations/dayroom/callback there, which hands the code
 * to Cencori. The Tensor account that connects pays for everyone in the approved rooms (Bola,
 * 2026-12-01). Tensor's client is registered once with Dayroom (scripts/dayroom-agent.ts); its id
 * and secret are DAYROOM_CLIENT_ID and DAYROOM_CLIENT_SECRET.
 *
 * Each installation's access token lasts an hour and is renewed with the client's own credentials
 * (client_credentials), with nobody signed in. New messages in the approved rooms come to
 * /api/tensor/dayroom/webhook, signed with a secret of each installation's own.
 *
 * Docs: https://usedayroom.com/docs#independent-agents
 */

type Admin = ReturnType<typeof createAdminClient>;

export const DAYROOM_ORIGIN = "https://app.usedayroom.com";
const INSTALLATIONS = "tensor_dayroom_installations";
const TOKEN_PURPOSE = "tensor-dayroom-token";
const WEBHOOK_PURPOSE = "tensor-dayroom-webhook";

export type DayroomApp = { clientId: string; clientSecret: string };

export function readDayroomApp(env: Record<string, string | undefined> = process.env): DayroomApp | null {
  const clientId = env.DAYROOM_CLIENT_ID?.trim();
  const clientSecret = env.DAYROOM_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/**
 * Where Dayroom returns someone who approved rooms: the page on Tensor's site they set out from.
 * Registered with Dayroom exactly as https://www.tensorade.app/... (tensorade.app sends there) and
 * http://127.0.0.1:3000/... for local development.
 */
export function dayroomRedirectUri(site: string): string {
  const origin = site === "https://tensorade.app" ? "https://www.tensorade.app" : site;
  return `${origin}/integrations/dayroom/callback`;
}

/** Where Dayroom sends new messages: Cencori's origin, registered as one of the client's return addresses. */
export function dayroomWebhookUrl(env: Record<string, string | undefined> = process.env): string | null {
  const origin = (env.DAYROOM_WEBHOOK_ORIGIN?.trim() || env.NEXT_PUBLIC_APP_URL?.trim() || "https://cencori.com").replace(/\/+$/, "");
  // Dayroom refuses anything but HTTPS on a public host.
  return origin.startsWith("https://") ? `${origin}/api/tensor/dayroom/webhook` : null;
}

export function dayroomAuthorizeUrl(app: DayroomApp, input: { redirectUri: string; state: string; challenge: string }): string {
  const url = new URL(`${DAYROOM_ORIGIN}/agents/authorize`);
  url.searchParams.set("client_id", app.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("code_challenge", input.challenge);
  url.searchParams.set("state", input.state);
  url.searchParams.set("scope", "agent:read agent:write");
  return url.toString();
}

export class DayroomError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** A workspace id or installation id as it may go in a path. */
const ID = /^[A-Za-z0-9_-]{1,128}$/;
export const isDayroomId = (value: unknown): value is string => typeof value === "string" && ID.test(value);

type Grant = { installationId: string; workspaceId: string; accessToken: string; expiresAt: number; scope: string | null };

async function askForToken(workspaceId: string, body: Record<string, string>, fetcher: typeof fetch): Promise<Grant> {
  if (!isDayroomId(workspaceId)) throw new DayroomError(400, "That is not a Dayroom workspace.");
  const response = await fetcher(`${DAYROOM_ORIGIN}/agents/workspaces/${workspaceId}/token`, {
    body: new URLSearchParams(body),
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
    method: "POST",
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!response) throw new DayroomError(503, "Dayroom could not be reached.");
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || typeof json?.access_token !== "string" || !json.access_token) {
    throw new DayroomError(response.status === 200 ? 502 : response.status, "Dayroom did not give Tensor access.");
  }
  const lifetime = typeof json.expires_in === "number" && json.expires_in > 0 ? json.expires_in : 3600;
  return {
    accessToken: json.access_token,
    expiresAt: Math.floor(Date.now() / 1000) + lifetime,
    installationId: String(json.installation_id ?? body.installation_id ?? ""),
    scope: typeof json.scope === "string" ? json.scope : null,
    workspaceId: String(json.workspace_id ?? workspaceId),
  };
}

/** The code Dayroom gave the callback, for the installation's first token. Within two minutes. */
export function exchangeDayroomCode(
  app: DayroomApp,
  input: { workspaceId: string; code: string; redirectUri: string; verifier: string },
  fetcher: typeof fetch = fetch,
): Promise<Grant> {
  return askForToken(
    input.workspaceId,
    {
      client_id: app.clientId,
      client_secret: app.clientSecret,
      code: input.code,
      code_verifier: input.verifier,
      grant_type: "authorization_code",
      redirect_uri: input.redirectUri,
    },
    fetcher,
  );
}

function renewDayroomToken(app: DayroomApp, workspaceId: string, installationId: string, fetcher: typeof fetch): Promise<Grant> {
  return askForToken(
    workspaceId,
    { client_id: app.clientId, client_secret: app.clientSecret, grant_type: "client_credentials", installation_id: installationId },
    fetcher,
  );
}

// ---------------------------------------------------------------------------------------------
// Installations

export type DayroomInstallation = {
  installation_id: string;
  workspace_id: string;
  user_id: string;
  workspace_name: string | null;
  agent_id: string | null;
  scope: string | null;
  sealed_token: string | null;
  sealed_webhook_secret: string | null;
  status: "active" | "revoked";
  created_at: string;
};

export async function readInstallation(admin: Admin, installationId: string): Promise<DayroomInstallation | null> {
  const { data, error } = await admin.from(INSTALLATIONS).select("*").eq("installation_id", installationId).maybeSingle();
  if (error) throw error;
  return (data as DayroomInstallation | null) ?? null;
}

export async function installationsOf(admin: Admin, userId: string): Promise<DayroomInstallation[]> {
  const { data, error } = await admin
    .from(INSTALLATIONS)
    .select("*")
    .eq("user_id", userId)
    .eq("status", "active")
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as DayroomInstallation[];
}

/**
 * Keeps an installation for the account that connected it. A workspace connected again (by the
 * same account or another) moves to whoever connected it last: their plan pays from now on.
 */
export async function saveInstallation(
  admin: Admin,
  config: TensorCloudConfig,
  userId: string,
  grant: Grant,
  me: { agentId: string | null; workspaceName: string | null },
): Promise<void> {
  if (!isDayroomId(grant.installationId)) throw new DayroomError(502, "Dayroom did not say which installation this is.");
  const { error } = await admin.from(INSTALLATIONS).upsert(
    {
      agent_id: me.agentId,
      installation_id: grant.installationId,
      scope: grant.scope,
      sealed_token: sealForUser({ accessToken: grant.accessToken, expiresAt: grant.expiresAt }, config.taskTokenSecret, userId, TOKEN_PURPOSE),
      status: "active",
      updated_at: new Date().toISOString(),
      user_id: userId,
      workspace_id: grant.workspaceId,
      workspace_name: me.workspaceName,
    },
    { onConflict: "installation_id" },
  );
  if (error) throw error;
}

export async function saveWebhookSecret(admin: Admin, config: TensorCloudConfig, installation: DayroomInstallation, secret: string): Promise<void> {
  const { error } = await admin
    .from(INSTALLATIONS)
    .update({ sealed_webhook_secret: sealForUser(secret, config.taskTokenSecret, installation.user_id, WEBHOOK_PURPOSE), updated_at: new Date().toISOString() })
    .eq("installation_id", installation.installation_id);
  if (error) throw error;
}

export function webhookSecretOf(config: TensorCloudConfig, installation: DayroomInstallation): string | null {
  if (!installation.sealed_webhook_secret) return null;
  const secret = openForUser(installation.sealed_webhook_secret, config.taskTokenSecret, installation.user_id, WEBHOOK_PURPOSE);
  return typeof secret === "string" && secret ? secret : null;
}

export async function markRevoked(admin: Admin, installationId: string): Promise<void> {
  const { error } = await admin
    .from(INSTALLATIONS)
    .update({ sealed_token: null, sealed_webhook_secret: null, status: "revoked", updated_at: new Date().toISOString() })
    .eq("installation_id", installationId);
  if (error) throw error;
}

/**
 * A token for an installation that works now, renewed when the one on record has run out. Null
 * when Dayroom no longer gives one (the owner revoked Tensor): the installation is marked so.
 */
export async function dayroomToken(
  admin: Admin,
  config: TensorCloudConfig,
  app: DayroomApp,
  installation: DayroomInstallation,
  fetcher: typeof fetch = fetch,
  /** Renew even if the token on record still works: to learn whether posting was turned on since. */
  fresh = false,
): Promise<string | null> {
  if (installation.status !== "active") return null;
  const kept = installation.sealed_token
    ? (openForUser(installation.sealed_token, config.taskTokenSecret, installation.user_id, TOKEN_PURPOSE) as { accessToken?: string; expiresAt?: number } | null)
    : null;
  if (!fresh && kept?.accessToken && (kept.expiresAt ?? 0) - 120 > Math.floor(Date.now() / 1000)) return kept.accessToken;
  try {
    const grant = await renewDayroomToken(app, installation.workspace_id, installation.installation_id, fetcher);
    const sealed = sealForUser({ accessToken: grant.accessToken, expiresAt: grant.expiresAt }, config.taskTokenSecret, installation.user_id, TOKEN_PURPOSE);
    // The scope as granted now: the owner may have turned posting on or off since.
    // Asked afresh and Dayroom gave no scope: unknown again, until a post says otherwise.
    const scope = grant.scope ?? (fresh ? null : installation.scope);
    await admin
      .from(INSTALLATIONS)
      .update({ scope, sealed_token: sealed, updated_at: new Date().toISOString() })
      .eq("installation_id", installation.installation_id);
    installation.sealed_token = sealed;
    installation.scope = scope;
    return grant.accessToken;
  } catch (error) {
    if (error instanceof DayroomError && (error.status === 400 || error.status === 401)) {
      await markRevoked(admin, installation.installation_id).catch(() => undefined);
      return null;
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// The agent API

/** Where one installation's agent calls go. */
export type DayroomAt = { workspaceId: string; token: string };

async function agent<T>(at: DayroomAt, method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown, fetcher: typeof fetch = fetch): Promise<T> {
  if (!isDayroomId(at.workspaceId)) throw new DayroomError(400, "That is not a Dayroom workspace.");
  const response = await fetcher(`${DAYROOM_ORIGIN}/api/agent/v1/workspaces/${at.workspaceId}${path}`, {
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      accept: "application/json",
      authorization: `Bearer ${at.token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    method,
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!response) throw new DayroomError(503, "Dayroom could not be reached.");
  if (response.status === 204) return undefined as T;
  const json = (await response.json().catch(() => null)) as (T & { error?: unknown; message?: unknown }) | null;
  if (!response.ok) {
    const said = typeof json?.error === "string" ? json.error : typeof json?.message === "string" ? json.message : `Dayroom answered ${response.status}.`;
    throw new DayroomError(response.status, said);
  }
  return json as T;
}

export type DayroomRoom = { id: string; name: string | null };
export type DayroomMe = { agentId: string | null; agentName: string | null; workspaceName: string | null; rooms: DayroomRoom[] };

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : typeof value === "number" ? String(value) : null);

/** Tensor in a workspace, as /me has it, read defensively: its shape may grow. */
export function readMe(json: unknown): DayroomMe {
  const root = json && typeof json === "object" ? (json as Record<string, unknown>) : {};
  const me = (root.agent && typeof root.agent === "object" ? root.agent : root) as Record<string, unknown>;
  const workspace = root.workspace && typeof root.workspace === "object" ? (root.workspace as Record<string, unknown>) : {};
  const listed = Array.isArray(root.rooms) ? root.rooms : Array.isArray(root.approved_rooms) ? root.approved_rooms : [];
  const rooms: DayroomRoom[] = [];
  for (const room of listed as unknown[]) {
    if (room && typeof room === "object") {
      const one = room as Record<string, unknown>;
      const id = text(one.id ?? one.room_id ?? one.conversation_id);
      if (id) rooms.push({ id, name: text(one.name ?? one.title) });
    } else if (text(room)) {
      rooms.push({ id: text(room) as string, name: null });
    }
  }
  return {
    agentId: text(me.id ?? me.agent_id),
    agentName: text(me.name),
    rooms,
    workspaceName: text(workspace.name ?? root.workspace_name),
  };
}

export async function dayroomMe(at: DayroomAt, fetcher: typeof fetch = fetch): Promise<DayroomMe> {
  return readMe(await agent<unknown>(at, "GET", "/me", undefined, fetcher));
}

/** A message in a room, as the agent API and the webhook give it. */
export type DayroomMessage = {
  id: string;
  roomId: string;
  text: string;
  threadRootId: string | null;
  author: { id: string | null; name: string | null; kind: string | null };
  created: number | null;
};

export function readMessage(json: unknown, roomId?: string): DayroomMessage | null {
  const one = json && typeof json === "object" ? (json as Record<string, unknown>) : null;
  if (!one) return null;
  const id = text(one.id);
  const room = text(one.conversation_id ?? one.room_id) ?? roomId ?? null;
  if (!id || !room) return null;
  const author = one.author && typeof one.author === "object" ? (one.author as Record<string, unknown>) : {};
  return {
    author: { id: text(author.id), kind: text(author.kind ?? author.type), name: text(author.name) },
    created: typeof one.created === "number" ? one.created : null,
    id,
    roomId: room,
    text: typeof one.text === "string" ? one.text : "",
    threadRootId: text(one.thread_root_id),
  };
}

/** The room's latest messages (up to 50), oldest first. */
export async function readDayroomRoom(at: DayroomAt, roomId: string, fetcher: typeof fetch = fetch): Promise<DayroomMessage[]> {
  if (!isDayroomId(roomId)) return [];
  const json = await agent<unknown>(at, "GET", `/rooms/${roomId}/messages?limit=50`, undefined, fetcher);
  const root = json && typeof json === "object" ? (json as Record<string, unknown>) : {};
  const listed = Array.isArray(json) ? json : Array.isArray(root.messages) ? root.messages : Array.isArray(root.data) ? root.data : [];
  return (listed as unknown[]).map((one) => readMessage(one, roomId)).filter((one): one is DayroomMessage => Boolean(one));
}

/**
 * The idempotency key for one of Tensor's messages: the same for the same message whatever is
 * retried, 8–90 letters, digits, underscores or hyphens.
 */
export function dayroomKey(...parts: string[]): string {
  return `tensor_${createHash("sha256").update(parts.join(":")).digest("hex").slice(0, 40)}`;
}

/** Posts as Tensor in a room, in a thread when one is given. Dayroom takes up to 4,000 characters. */
export async function postDayroomMessage(
  at: DayroomAt,
  input: { roomId: string; text: string; threadRootId?: string | null; key: string },
  fetcher: typeof fetch = fetch,
): Promise<unknown> {
  if (!isDayroomId(input.roomId)) throw new DayroomError(400, "That is not a Dayroom room.");
  const root = input.threadRootId && /^\d+$/.test(input.threadRootId) ? Number(input.threadRootId) : undefined;
  return agent(
    at,
    "POST",
    `/rooms/${input.roomId}/messages`,
    { idempotency_key: input.key, text: input.text.slice(0, 4000), ...(root !== undefined ? { thread_root_id: root } : {}) },
    fetcher,
  );
}

/** Subscribes an installation's rooms to the webhook; returns its signing secret, shown once. */
export async function registerDayroomWebhook(at: DayroomAt, url: string, fetcher: typeof fetch = fetch): Promise<string> {
  const json = await agent<Record<string, unknown>>(at, "PUT", "/webhook", { url }, fetcher);
  const secret = json?.signing_secret ?? (json?.webhook as Record<string, unknown> | undefined)?.signing_secret;
  if (typeof secret !== "string" || !secret) throw new DayroomError(502, "Dayroom gave no signing secret.");
  return secret;
}

/** Removes Tensor from a workspace. */
export async function disconnectDayroom(at: DayroomAt, fetcher: typeof fetch = fetch): Promise<void> {
  await agent(at, "DELETE", "/installation", undefined, fetcher);
}

/** Notes that an installation may only read (Dayroom refused a post): its settings say so. */
export async function markReadOnly(admin: Admin, installationId: string): Promise<void> {
  await admin.from(INSTALLATIONS).update({ scope: "agent:read", updated_at: new Date().toISOString() }).eq("installation_id", installationId);
}

/** Whether Dayroom refused a post because the owner did not allow posting. */
export const isReadOnly = (error: unknown): boolean => error instanceof DayroomError && error.status === 403;

/**
 * Connecting a workspace again makes a new installation on Dayroom's side, so Tensor would be
 * listed twice there (@tensor, @tensor). Once the new one is saved, the older ones of the same
 * workspace go: removed on Dayroom, marked here, and their rooms' projects carried to the new one.
 */
export async function retireOlderInstallations(
  admin: Admin,
  config: TensorCloudConfig,
  app: DayroomApp,
  keep: { installationId: string; workspaceId: string },
  fetcher: typeof fetch = fetch,
): Promise<number> {
  const { data, error } = await admin
    .from(INSTALLATIONS)
    .select("*")
    .eq("workspace_id", keep.workspaceId)
    .eq("status", "active")
    .neq("installation_id", keep.installationId);
  if (error) throw error;
  const older = (data ?? []) as DayroomInstallation[];
  for (const installation of older) {
    const { data: rooms } = await admin.from("tensor_dayroom_rooms").select("room_id, task_id").eq("installation_id", installation.installation_id).not("task_id", "is", null);
    for (const room of (rooms ?? []) as { room_id: string; task_id: string }[]) {
      // Only where the new installation has the room and no project chosen yet.
      await admin
        .from("tensor_dayroom_rooms")
        .update({ task_id: room.task_id })
        .eq("installation_id", keep.installationId)
        .eq("room_id", room.room_id)
        .is("task_id", null);
    }
    const token = await dayroomToken(admin, config, app, installation, fetcher).catch(() => null);
    if (token) {
      await disconnectDayroom({ token, workspaceId: installation.workspace_id }, fetcher).catch((failure) =>
        console.error("[Tensor Dayroom] Removing an older installation on Dayroom failed", failure),
      );
    }
    await markRevoked(admin, installation.installation_id);
  }
  return older.length;
}

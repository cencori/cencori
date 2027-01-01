/**
 * Apps in Tensor's connector catalog that run their own MCP server (Metrifox first): the catalog row
 * names the server (`connectors.mcp_url`), the person signs in to it with the MCP authorization
 * flow (lib/embedded/mcp-oauth.ts: discovery, Cencori registering itself, PKCE), and its own tools
 * are served beside the managed apps' through the same connectors MCP server.
 *
 * A connection keeps its tokens encrypted on its `tool_connections` row and what refreshing them
 * needs in `metadata.remote`. While sign-in is under way the row is pending and holds the PKCE
 * verifier and a nonce; `state` is `<connection id>.<nonce>`.
 */

import { randomBytes, timingSafeEqual } from "crypto";
import type { createAdminClient } from "@/lib/supabaseAdmin";
import { decryptApiKey, encryptApiKey } from "@/lib/encryption";
import type { ConnectorOperation } from "@/lib/embedded/connector-ops";
import type { DiscoveredTool } from "@/lib/embedded/mcp";
import { isX, X_API, X_TOKEN_ENDPOINT, xApp, xAuthorizeUrl } from "@/lib/tensor-x";

type Admin = ReturnType<typeof createAdminClient>;

/** Refresh this long before the token says it expires. */
const EXPIRY_SKEW_MS = 60_000;
/** A server's tool list is read again after this long. */
const TOOLS_TTL_MS = 5 * 60_000;
/** A sign-in not finished within this long has to be started again. */
const SIGN_IN_TTL_MS = 15 * 60_000;
/** The most tools one server offers Tensor; the rest are left out. */
export const MAX_REMOTE_TOOLS = 100;
/** A tool's input schema larger than this is replaced by an open object. */
const MAX_SCHEMA_CHARS = 20_000;

/**
 * A server a person added themselves (lib/tensor-custom-mcp.ts) rather than one from the catalog:
 * its name, and how it is reached. `oauth` signs in as catalog servers do; `header` sends a key the
 * person typed (kept encrypted in `encrypted_access_ref`) in the named header; `none` sends nothing.
 */
export interface CustomRemote {
  name: string;
  auth: "oauth" | "header" | "none";
  header_name?: string | null;
}

/** What a remote connection keeps in `tool_connections.metadata.remote`. */
export interface RemoteState {
  url: string;
  resource: string;
  token_endpoint: string;
  client_id: string;
  client_secret_encrypted: string | null;
  redirect_uri: string;
  /** Only while signing in. */
  verifier_encrypted?: string | null;
  nonce?: string | null;
  started_at?: string | null;
  return_url?: string | null;
  /** Only for a server the person added themselves; its OAuth fields are empty unless `auth` is oauth. */
  custom?: CustomRemote | null;
}

/** The catalog columns a remote connector needs. */
export interface RemoteConnectorRow {
  id: string;
  slug: string;
  name: string;
  mcp_url?: string | null;
}

export function isRemoteConnector(row: Partial<RemoteConnectorRow> | null | undefined): row is RemoteConnectorRow & { mcp_url: string } {
  return typeof row?.mcp_url === "string" && row.mcp_url.startsWith("https://");
}

export function remoteStateOf(metadata: unknown): RemoteState | null {
  const remote = (metadata as { remote?: unknown } | null)?.remote as Partial<RemoteState> | undefined;
  if (!remote || typeof remote.url !== "string" || typeof remote.token_endpoint !== "string" || typeof remote.client_id !== "string") return null;
  return remote as RemoteState;
}

/** How a remote connection is reached: catalog servers always sign in. */
export function remoteAuthOf(remote: Pick<RemoteState, "custom">): CustomRemote["auth"] {
  return remote.custom?.auth ?? "oauth";
}

/** Where every remote app's sign-in comes back to. */
export function remoteRedirectUri(): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL || "https://cencori.com").replace(/\/$/, "");
  return `${base}/api/tensor/connectors/callback`;
}

/**
 * Starts signing in to a remote app for this user: reuses their row for it that never finished or has ended, or makes one,
 * and returns the app's own sign-in page.
 */
export async function startRemoteConnection(
  admin: Admin,
  opts: { projectId: string; organizationId: string; userId: string; connector: RemoteConnectorRow & { mcp_url: string }; returnUrl: string | null },
): Promise<{ connectionId: string; authorizeUrl: string }> {
  const prepared = await prepareRemoteSignIn({ url: opts.connector.mcp_url, name: opts.connector.name, organizationId: opts.organizationId, returnUrl: opts.returnUrl });
  const { remote } = prepared;

  const owner = { project_id: opts.projectId, owner_type: "user", tenant_id: null, external_user_id: opts.userId };
  const { RENEWABLE } = await import("@/lib/tensor-connectors");
  const { data: ended } = await admin.from("tool_connections").select("id, metadata")
    .eq("project_id", opts.projectId).eq("owner_type", "user").eq("external_user_id", opts.userId).is("tenant_id", null)
    .eq("connector_slug", opts.connector.slug).in("status", RENEWABLE).order("created_at", { ascending: false }).limit(20);
  // Never a server of their own that goes by the same name.
  let connectionId = ((ended ?? []) as Array<{ id: string; metadata: unknown }>).find((row) => !remoteStateOf(row.metadata)?.custom)?.id ?? null;
  if (connectionId) {
    await admin.from("tool_connections").update({ status: "pending", metadata: { remote }, last_error: null, encrypted_access_ref: null, encrypted_refresh_ref: null }).eq("id", connectionId);
  } else {
    const { data, error } = await admin.from("tool_connections").insert({
      ...owner, connector_id: opts.connector.id, connector_slug: opts.connector.slug, status: "pending", metadata: { remote },
    }).select("id").single();
    if (error || !data) throw new Error(error?.message ?? `Could not start connecting ${opts.connector.name}.`);
    connectionId = (data as { id: string }).id;
  }
  return { connectionId, authorizeUrl: prepared.authorizeUrl(connectionId) };
}

/**
 * Everything a sign-in to an MCP server needs before its connection row is written: where its
 * sign-in lives, Cencori registered there, a PKCE pair and a nonce, kept as the state to store.
 * The sign-in page's address needs the row's id, so it is made afterwards.
 */
export async function prepareRemoteSignIn(opts: { url: string; name: string; organizationId: string; returnUrl: string | null; custom?: CustomRemote | null }): Promise<{
  remote: RemoteState;
  /** Null for X, whose sign-in is known (lib/tensor-x.ts). */
  discovery: import("@/lib/embedded/mcp-oauth").McpAuthDiscovery | null;
  authorizeUrl: (connectionId: string) => string;
}> {
  const { discoverMcpAuth, registerMcpClient, pkcePair, mcpAuthorizeUrl } = await import("@/lib/embedded/mcp-oauth");
  if (isX(opts.url) && !opts.custom) return prepareXSignIn(opts, pkcePair());
  const discovery = await discoverMcpAuth(opts.url);
  if (!discovery) throw new Error(`${opts.name} sign-in could not be found.`);
  const redirectUri = remoteRedirectUri();
  const client = await registerMcpClient(discovery.server, redirectUri);
  const { verifier, challenge } = pkcePair();
  const nonce = randomBytes(16).toString("hex");
  const remote: RemoteState = {
    url: opts.url,
    resource: discovery.resource,
    token_endpoint: discovery.server.tokenEndpoint,
    client_id: client.clientId,
    client_secret_encrypted: client.clientSecret ? encryptApiKey(client.clientSecret, opts.organizationId) : null,
    redirect_uri: redirectUri,
    verifier_encrypted: encryptApiKey(verifier, opts.organizationId),
    nonce,
    started_at: new Date().toISOString(),
    return_url: opts.returnUrl,
    ...(opts.custom ? { custom: opts.custom } : {}),
  };
  return {
    remote,
    discovery,
    authorizeUrl: (connectionId) => mcpAuthorizeUrl(discovery, { clientId: client.clientId, redirectUri, challenge, state: `${connectionId}.${nonce}` }),
  };
}

/** X: Cencori's own app there, not one registered on the way (lib/tensor-x.ts). */
function prepareXSignIn(opts: { name: string; organizationId: string; returnUrl: string | null }, pair: { verifier: string; challenge: string }) {
  const app = xApp();
  if (!app) throw new Error(`${opts.name} cannot be connected yet.`);
  const redirectUri = remoteRedirectUri();
  const nonce = randomBytes(16).toString("hex");
  const remote: RemoteState = {
    url: X_API,
    resource: "",
    token_endpoint: X_TOKEN_ENDPOINT,
    client_id: app.clientId,
    client_secret_encrypted: null,
    redirect_uri: redirectUri,
    verifier_encrypted: encryptApiKey(pair.verifier, opts.organizationId),
    nonce,
    started_at: new Date().toISOString(),
    return_url: opts.returnUrl,
  };
  return { remote, discovery: null, authorizeUrl: (connectionId: string) => xAuthorizeUrl({ clientId: app.clientId, redirectUri, challenge: pair.challenge, state: `${connectionId}.${nonce}` }) };
}

/** The app's secret for this sign-in: X's is Cencori's own and lives in the environment, so it can be changed there. */
function secretOf(remote: RemoteState, organizationId: string): string | null {
  if (isX(remote.url) && !remote.custom) return xApp()?.clientSecret ?? null;
  return remote.client_secret_encrypted ? decryptApiKey(remote.client_secret_encrypted, organizationId) : null;
}

export type RemoteFinish =
  | { ok: true; connectionId: string; slug: string; returnUrl: string | null }
  | { ok: false; error: string; connectionId: string | null; returnUrl: string | null };

/** Finishes a sign-in from the app's callback: checks the state, exchanges the code, keeps the tokens. */
export async function finishRemoteConnection(
  admin: Admin,
  organizationId: string,
  params: { state: string; code: string | null; error: string | null },
): Promise<RemoteFinish> {
  const [connectionId, nonce] = params.state.split(".");
  if (!/^[0-9a-f-]{36}$/i.test(connectionId ?? "") || !/^[0-9a-f]{32}$/.test(nonce ?? "")) {
    return { ok: false, error: "This sign-in link is not valid.", connectionId: null, returnUrl: null };
  }
  const { data: row } = await admin.from("tool_connections").select("id, connector_slug, status, metadata").eq("id", connectionId).maybeSingle();
  const remote = remoteStateOf((row as { metadata?: unknown } | null)?.metadata);
  const started = remote?.started_at ? Date.parse(remote.started_at) : 0;
  if (!row || !remote?.nonce || !remote.verifier_encrypted || !sameText(remote.nonce, nonce!) || Date.now() - started > SIGN_IN_TTL_MS) {
    return { ok: false, error: "This sign-in link has expired. Start connecting again.", connectionId: null, returnUrl: null };
  }
  const returnUrl = remote.return_url ?? null;
  const { verifier_encrypted: verifierEncrypted, nonce: _nonce, started_at: _started, return_url: _return, ...kept } = remote;
  void _nonce; void _started; void _return;
  const fail = async (error: string): Promise<RemoteFinish> => {
    // The Connect button it came from still works (lib/tensor-connect-links.ts).
    const { open } = ((row as { metadata?: unknown }).metadata ?? {}) as { open?: unknown };
    await admin.from("tool_connections").update({ status: "error", last_error: error.slice(0, 300), metadata: { ...(open ? { open } : {}), remote: kept } }).eq("id", connectionId);
    return { ok: false, error, connectionId: connectionId!, returnUrl };
  };
  if (params.error) return fail(params.error === "access_denied" ? "Sign-in was cancelled." : `The app refused the sign-in (${params.error}).`);
  if (!params.code) return fail("The app did not send a sign-in code.");

  const { tokenRequest } = await import("@/lib/embedded/mcp-oauth");
  try {
    const tokens = await tokenRequest(remote.token_endpoint, {
      grant_type: "authorization_code",
      code: params.code,
      redirect_uri: remote.redirect_uri,
      client_id: remote.client_id,
      code_verifier: decryptApiKey(verifierEncrypted!, organizationId),
      ...(remote.resource ? { resource: remote.resource } : {}),
    }, secretOf(remote, organizationId));
    await admin.from("tool_connections").update({
      status: "active",
      last_error: null,
      encrypted_access_ref: encryptApiKey(tokens.access_token, organizationId),
      encrypted_refresh_ref: tokens.refresh_token ? encryptApiKey(tokens.refresh_token, organizationId) : null,
      expires_at: tokens.expires_in ? new Date(Date.now() + tokens.expires_in * 1000).toISOString() : null,
      key_hint: new URL(remote.url).host,
      metadata: { remote: kept },
    }).eq("id", connectionId);
  } catch (error) {
    return fail(`Sign-in did not complete: ${error instanceof Error ? error.message : "the app refused the code"}.`);
  }
  return { ok: true, connectionId: connectionId!, slug: (row as { connector_slug: string }).connector_slug, returnUrl };
}

type TokenRow = { id: string; status: string; encrypted_access_ref: string | null; encrypted_refresh_ref: string | null; expires_at: string | null; metadata: unknown };

/** The app itself said the sign-in is over. Anything else (a timeout, its server down) may pass. */
function refusedForGood(error: unknown): boolean {
  const { status, oauthError } = (error ?? {}) as { status?: number; oauthError?: string };
  return ["invalid_grant", "invalid_client", "unauthorized_client"].includes(oauthError ?? "") || [400, 401, 403].includes(status ?? 0);
}
/** Renewals under way on this server: a refresh token often works only once, so one at a time. */
const renewing = new Map<string, Promise<string>>();
/** How long another server that renewed it first is given to save what it got. */
const SAVED_ELSEWHERE_MS = 1500;

async function tokenRow(admin: Admin, connectionId: string): Promise<TokenRow | null> {
  const { data } = await admin.from("tool_connections")
    .select("id, status, encrypted_access_ref, encrypted_refresh_ref, expires_at, metadata").eq("id", connectionId).maybeSingle();
  return data as TokenRow | null;
}

/** A usable access token: the stored one, or a refreshed one when it is about to expire (or `force`). */
export async function remoteAccessToken(admin: Admin, connectionId: string, organizationId: string, opts: { force?: boolean } = {}): Promise<string> {
  const row = await tokenRow(admin, connectionId);
  const remote = remoteStateOf(row?.metadata);
  if (!row || row.status !== "active" || !remote || remoteAuthOf(remote) !== "oauth") throw new RemoteSignedOut();
  const expiring = !!row.expires_at && Date.parse(row.expires_at) - Date.now() < EXPIRY_SKEW_MS;
  if (!opts.force && !expiring && row.encrypted_access_ref) return decryptApiKey(row.encrypted_access_ref, organizationId);
  const underWay = renewing.get(connectionId);
  if (underWay) return underWay;
  const renewal = renew(admin, row, remote, organizationId).finally(() => renewing.delete(connectionId));
  renewing.set(connectionId, renewal);
  return renewal;
}

async function renew(admin: Admin, row: TokenRow, remote: NonNullable<ReturnType<typeof remoteStateOf>>, organizationId: string): Promise<string> {
  if (!row.encrypted_refresh_ref) throw new RemoteSignedOut();
  const { tokenRequest } = await import("@/lib/embedded/mcp-oauth");
  let tokens: Awaited<ReturnType<typeof tokenRequest>>;
  try {
    tokens = await tokenRequest(remote.token_endpoint, {
      grant_type: "refresh_token",
      refresh_token: decryptApiKey(row.encrypted_refresh_ref, organizationId),
      client_id: remote.client_id,
      ...(remote.resource ? { resource: remote.resource } : {}),
    }, secretOf(remote, organizationId));
  } catch (error) {
    const why = error instanceof Error ? error.message.slice(0, 300) : "Refresh failed";
    if (!refusedForGood(error)) {
      console.warn("[Tensor Connectors] Renewing a sign-in failed for now", { connection: row.id, host: hostOf(remote.url), why });
      throw new Error("The app could not be reached just now.");
    }
    // Refused because another server had just renewed it: that one's token is the good one.
    await new Promise((done) => setTimeout(done, SAVED_ELSEWHERE_MS));
    const now = await tokenRow(admin, row.id);
    if (now?.status === "active" && now.encrypted_access_ref && now.encrypted_access_ref !== row.encrypted_access_ref) return decryptApiKey(now.encrypted_access_ref, organizationId);
    // They have to sign in again. Never over a sign-in made since.
    console.warn("[Tensor Connectors] A sign-in was refused and is over", { connection: row.id, host: hostOf(remote.url), why });
    await admin.from("tool_connections").update({ status: "expired", last_error: why }).eq("id", row.id).eq("encrypted_refresh_ref", row.encrypted_refresh_ref);
    throw new RemoteSignedOut();
  }
  const kept = {
    encrypted_access_ref: encryptApiKey(tokens.access_token, organizationId),
    ...(tokens.refresh_token ? { encrypted_refresh_ref: encryptApiKey(tokens.refresh_token, organizationId) } : {}),
    expires_at: tokens.expires_in ? new Date(Date.now() + tokens.expires_in * 1000).toISOString() : null,
    last_error: null,
  };
  // The old refresh token may be spent: losing the new one would sign them out, so it is tried again.
  for (let tries = 0; tries < 3; tries += 1) {
    const { error } = await admin.from("tool_connections").update(kept).eq("id", row.id);
    if (!error) break;
    console.error("[Tensor Connectors] Keeping a renewed sign-in failed", { connection: row.id, error: error.message });
  }
  return tokens.access_token;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

export class RemoteSignedOut extends Error {
  constructor() {
    super("signed_out");
  }
}

/** A tool as a connector operation: its own hints stand for the method, as for managed apps. */
export function remoteOperation(tool: DiscoveredTool): ConnectorOperation {
  const hints = tool.annotations ?? {};
  return {
    name: tool.name,
    method: hints.destructiveHint === true ? "DELETE" : hints.readOnlyHint === true ? "GET" : "POST",
    path: "",
    description: tool.description,
    pathParams: [],
    parameters: tool.inputSchema && typeof tool.inputSchema === "object" && schemaFits(tool.inputSchema) ? tool.inputSchema : { type: "object", properties: {} },
  };
}

function schemaFits(schema: unknown): boolean {
  try {
    return JSON.stringify(schema).length <= MAX_SCHEMA_CHARS;
  } catch {
    return false;
  }
}

const toolCache = new Map<string, { operations: ConnectorOperation[]; expiresAt: number }>();

/** Drops a connection's remembered tools, so the next listing asks the server again. */
export function toolCacheForget(connectionId: string): void {
  toolCache.delete(connectionId);
}

const isUnauthorized = (error: unknown) => (error as { httpStatus?: number } | null)?.httpStatus === 401;

/**
 * The headers that reach the server for this connection: a signed-in token (OAuth), the key the
 * person typed in its header, or nothing.
 */
async function remoteHeaders(admin: Admin, connectionId: string, organizationId: string, opts: { force?: boolean } = {}): Promise<Record<string, string>> {
  const { data } = await admin.from("tool_connections").select("id, status, encrypted_access_ref, metadata").eq("id", connectionId).maybeSingle();
  const row = data as Pick<TokenRow, "id" | "status" | "encrypted_access_ref" | "metadata"> | null;
  const remote = remoteStateOf(row?.metadata);
  if (!row || row.status !== "active" || !remote) throw new RemoteSignedOut();
  const auth = remoteAuthOf(remote);
  if (auth === "oauth") return { Authorization: `Bearer ${await remoteAccessToken(admin, connectionId, organizationId, opts)}` };
  if (auth === "none") return {};
  const name = remote.custom?.header_name;
  if (!name || !row.encrypted_access_ref) throw new RemoteSignedOut();
  return { [name]: decryptApiKey(row.encrypted_access_ref, organizationId) };
}

/** Runs `work` with the connection's headers, refreshing a token once when the server turns it away. */
async function withAuth<T>(admin: Admin, connectionId: string, organizationId: string, work: (headers: Record<string, string>) => Promise<T>): Promise<T> {
  const headers = await remoteHeaders(admin, connectionId, organizationId);
  try {
    return await work(headers);
  } catch (error) {
    if (!isUnauthorized(error)) throw error;
    // Only a signed-in token can be renewed; a typed key the server refuses has to be replaced.
    if (!(await isOAuth(admin, connectionId))) {
      await admin.from("tool_connections").update({ status: "error", last_error: "The server refused the key." }).eq("id", connectionId);
      toolCache.delete(connectionId);
      throw new RemoteSignedOut();
    }
    return work(await remoteHeaders(admin, connectionId, organizationId, { force: true }));
  }
}

async function isOAuth(admin: Admin, connectionId: string): Promise<boolean> {
  const { data } = await admin.from("tool_connections").select("metadata").eq("id", connectionId).maybeSingle();
  const remote = remoteStateOf((data as { metadata?: unknown } | null)?.metadata);
  return !!remote && remoteAuthOf(remote) === "oauth";
}

/** How long a listing kept with the connection is still worth starting from. */
const SNAPSHOT_MS = 7 * 24 * 60 * 60_000;
const MAX_SNAPSHOT_CHARS = 400_000;
const listing = new Map<string, Promise<ConnectorOperation[]>>();

/** A listing kept with the connection (tool_snapshot), so a server just started need not ask for it. */
export function keptOperations(snapshot: unknown, now = Date.now()): ConnectorOperation[] | null {
  const kept = snapshot as { at?: unknown; operations?: unknown } | null | undefined;
  const at = Date.parse(String(kept?.at ?? ""));
  return Array.isArray(kept?.operations) && kept.operations.length && now - at < SNAPSHOT_MS ? (kept.operations as ConnectorOperation[]) : null;
}

/** Asks the server for its tools, once however many need them, and keeps the answer. */
function listOperations(admin: Admin, connectionId: string, organizationId: string, url: string): Promise<ConnectorOperation[]> {
  const under = listing.get(connectionId);
  if (under) return under;
  const asked = (async () => {
    const { discoverMcpTools } = await import("@/lib/embedded/mcp");
    const { tools } = await withAuth(admin, connectionId, organizationId, (headers) => discoverMcpTools({ url, headers }));
    const operations = tools.filter((tool) => typeof tool?.name === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(tool.name)).slice(0, MAX_REMOTE_TOOLS).map(remoteOperation);
    toolCache.set(connectionId, { operations, expiresAt: Date.now() + TOOLS_TTL_MS });
    // How many there are, for Settings to show, and what they are, for the next server to start from.
    const kept = JSON.stringify(operations).length <= MAX_SNAPSHOT_CHARS ? { operations } : {};
    await admin.from("tool_connections").update({ tool_snapshot: { count: operations.length, at: new Date().toISOString(), ...kept } }).eq("id", connectionId).then(() => undefined, () => undefined);
    return operations;
  })().finally(() => listing.delete(connectionId));
  listing.set(connectionId, asked);
  return asked;
}

/**
 * The server's tools for this connection. Some take many seconds to list theirs, so the last
 * listing answers at once and a fresh one is asked for behind it; only the first is waited for.
 */
export async function remoteOperations(admin: Admin, connectionId: string, organizationId: string, url: string, snapshot?: unknown): Promise<ConnectorOperation[]> {
  const cached = toolCache.get(connectionId);
  if (cached && cached.expiresAt > Date.now()) return cached.operations;
  const last = cached?.operations ?? keptOperations(snapshot);
  if (!last) return listOperations(admin, connectionId, organizationId, url);
  void listOperations(admin, connectionId, organizationId, url).catch((error: unknown) => {
    // Signed out: not offered again from here. Only not reached: what it could do still stands.
    if (error instanceof RemoteSignedOut) toolCache.delete(connectionId);
    else console.warn("[Tensor Connectors] Listing an app's own tools again failed", (error as Error)?.message);
  });
  return last;
}

/** Calls one of the server's tools; its text content comes back as the answer. */
export async function runRemoteTool(admin: Admin, connectionId: string, organizationId: string, url: string, tool: string, args: Record<string, unknown>): Promise<unknown> {
  const { callMcpTool } = await import("@/lib/embedded/mcp");
  const result = await withAuth(admin, connectionId, organizationId, (headers) => callMcpTool({ url, headers, tool, args }));
  return remoteResultData(result);
}

/** An MCP tool result as plain data: its structured content, else its text joined, else as it came. */
export function remoteResultData(result: unknown): unknown {
  const value = result as { structuredContent?: unknown; content?: Array<{ type?: string; text?: string }> } | null;
  if (value?.structuredContent !== undefined) return value.structuredContent;
  if (Array.isArray(value?.content)) {
    const texts = value.content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text as string);
    if (texts.length) return texts.join("\n");
  }
  return result;
}

/** Wipes a connection's tokens when it is removed; the row stays for its history. */
export async function revokeRemoteConnection(admin: Admin, connectionId: string): Promise<void> {
  toolCache.delete(connectionId);
  await admin.from("tool_connections").update({ status: "revoked", encrypted_access_ref: null, encrypted_refresh_ref: null }).eq("id", connectionId);
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

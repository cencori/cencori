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

type Admin = ReturnType<typeof createAdminClient>;

/** Refresh this long before the token says it expires. */
const EXPIRY_SKEW_MS = 60_000;
/** A server's tool list is read again after this long. */
const TOOLS_TTL_MS = 5 * 60_000;
/** A sign-in not finished within this long has to be started again. */
const SIGN_IN_TTL_MS = 15 * 60_000;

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

/** Where every remote app's sign-in comes back to. */
export function remoteRedirectUri(): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL || "https://cencori.com").replace(/\/$/, "");
  return `${base}/api/tensor/connectors/callback`;
}

/**
 * Starts signing in to a remote app for this user: reuses their pending row for it, or makes one,
 * and returns the app's own sign-in page.
 */
export async function startRemoteConnection(
  admin: Admin,
  opts: { projectId: string; organizationId: string; userId: string; connector: RemoteConnectorRow & { mcp_url: string }; returnUrl: string | null },
): Promise<{ connectionId: string; authorizeUrl: string }> {
  const { discoverMcpAuth, registerMcpClient, pkcePair } = await import("@/lib/embedded/mcp-oauth");
  const discovery = await discoverMcpAuth(opts.connector.mcp_url);
  if (!discovery) throw new Error(`${opts.connector.name} sign-in could not be found.`);
  const redirectUri = remoteRedirectUri();
  const client = await registerMcpClient(discovery.server, redirectUri);
  const { verifier, challenge } = pkcePair();
  const nonce = randomBytes(16).toString("hex");
  const remote: RemoteState = {
    url: opts.connector.mcp_url,
    resource: discovery.resource,
    token_endpoint: discovery.server.tokenEndpoint,
    client_id: client.clientId,
    client_secret_encrypted: client.clientSecret ? encryptApiKey(client.clientSecret, opts.organizationId) : null,
    redirect_uri: redirectUri,
    verifier_encrypted: encryptApiKey(verifier, opts.organizationId),
    nonce,
    started_at: new Date().toISOString(),
    return_url: opts.returnUrl,
  };

  const owner = { project_id: opts.projectId, owner_type: "user", tenant_id: null, external_user_id: opts.userId };
  const { data: pending } = await admin.from("tool_connections").select("id")
    .eq("project_id", opts.projectId).eq("owner_type", "user").eq("external_user_id", opts.userId).is("tenant_id", null)
    .eq("connector_slug", opts.connector.slug).eq("status", "pending").order("created_at", { ascending: false }).limit(1).maybeSingle();
  let connectionId = (pending as { id?: string } | null)?.id ?? null;
  if (connectionId) {
    await admin.from("tool_connections").update({ metadata: { remote }, last_error: null }).eq("id", connectionId);
  } else {
    const { data, error } = await admin.from("tool_connections").insert({
      ...owner, connector_id: opts.connector.id, connector_slug: opts.connector.slug, status: "pending", metadata: { remote },
    }).select("id").single();
    if (error || !data) throw new Error(error?.message ?? `Could not start connecting ${opts.connector.name}.`);
    connectionId = (data as { id: string }).id;
  }

  const { mcpAuthorizeUrl } = await import("@/lib/embedded/mcp-oauth");
  const authorizeUrl = mcpAuthorizeUrl(discovery, { clientId: client.clientId, redirectUri, challenge, state: `${connectionId}.${nonce}` });
  return { connectionId, authorizeUrl };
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
    await admin.from("tool_connections").update({ status: "error", last_error: error.slice(0, 300), metadata: { remote: kept } }).eq("id", connectionId);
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
      resource: remote.resource,
    }, remote.client_secret_encrypted ? decryptApiKey(remote.client_secret_encrypted, organizationId) : null);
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

/** A usable access token: the stored one, or a refreshed one when it is about to expire (or `force`). */
export async function remoteAccessToken(admin: Admin, connectionId: string, organizationId: string, opts: { force?: boolean } = {}): Promise<string> {
  const { data } = await admin.from("tool_connections")
    .select("id, status, encrypted_access_ref, encrypted_refresh_ref, expires_at, metadata").eq("id", connectionId).maybeSingle();
  const row = data as TokenRow | null;
  const remote = remoteStateOf(row?.metadata);
  if (!row || row.status !== "active" || !remote) throw new RemoteSignedOut();
  const expiring = !!row.expires_at && Date.parse(row.expires_at) - Date.now() < EXPIRY_SKEW_MS;
  if (!opts.force && !expiring && row.encrypted_access_ref) return decryptApiKey(row.encrypted_access_ref, organizationId);
  if (!row.encrypted_refresh_ref) throw new RemoteSignedOut();
  const { tokenRequest } = await import("@/lib/embedded/mcp-oauth");
  try {
    const tokens = await tokenRequest(remote.token_endpoint, {
      grant_type: "refresh_token",
      refresh_token: decryptApiKey(row.encrypted_refresh_ref, organizationId),
      client_id: remote.client_id,
      resource: remote.resource,
    }, remote.client_secret_encrypted ? decryptApiKey(remote.client_secret_encrypted, organizationId) : null);
    await admin.from("tool_connections").update({
      encrypted_access_ref: encryptApiKey(tokens.access_token, organizationId),
      ...(tokens.refresh_token ? { encrypted_refresh_ref: encryptApiKey(tokens.refresh_token, organizationId) } : {}),
      expires_at: tokens.expires_in ? new Date(Date.now() + tokens.expires_in * 1000).toISOString() : null,
      last_error: null,
    }).eq("id", connectionId);
    return tokens.access_token;
  } catch (error) {
    // A refused refresh token: they have to sign in again.
    await admin.from("tool_connections").update({ status: "expired", last_error: error instanceof Error ? error.message.slice(0, 300) : "Refresh failed" }).eq("id", connectionId);
    throw new RemoteSignedOut();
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
    parameters: tool.inputSchema && typeof tool.inputSchema === "object" ? tool.inputSchema : { type: "object", properties: {} },
  };
}

const toolCache = new Map<string, { operations: ConnectorOperation[]; expiresAt: number }>();

const isUnauthorized = (error: unknown) => (error as { httpStatus?: number } | null)?.httpStatus === 401;

/** Runs `work` with the connection's token, refreshing it once when the server turns it away. */
async function withToken<T>(admin: Admin, connectionId: string, organizationId: string, work: (token: string) => Promise<T>): Promise<T> {
  const token = await remoteAccessToken(admin, connectionId, organizationId);
  try {
    return await work(token);
  } catch (error) {
    if (!isUnauthorized(error)) throw error;
    return work(await remoteAccessToken(admin, connectionId, organizationId, { force: true }));
  }
}

/** The server's tools for this connection, read live and kept for a few minutes. */
export async function remoteOperations(admin: Admin, connectionId: string, organizationId: string, url: string): Promise<ConnectorOperation[]> {
  const cached = toolCache.get(connectionId);
  if (cached && cached.expiresAt > Date.now()) return cached.operations;
  const { discoverMcpTools } = await import("@/lib/embedded/mcp");
  const { tools } = await withToken(admin, connectionId, organizationId, (token) => discoverMcpTools({ url, headers: { Authorization: `Bearer ${token}` } }));
  const operations = tools.filter((tool) => typeof tool?.name === "string" && tool.name).map(remoteOperation);
  toolCache.set(connectionId, { operations, expiresAt: Date.now() + TOOLS_TTL_MS });
  return operations;
}

/** Calls one of the server's tools; its text content comes back as the answer. */
export async function runRemoteTool(admin: Admin, connectionId: string, organizationId: string, url: string, tool: string, args: Record<string, unknown>): Promise<unknown> {
  const { callMcpTool } = await import("@/lib/embedded/mcp");
  const result = await withToken(admin, connectionId, organizationId, (token) => callMcpTool({ url, headers: { Authorization: `Bearer ${token}` }, tool, args }));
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

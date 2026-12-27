/**
 * MCP servers a Tensor user adds themselves, by address, beside the catalog's apps
 * (lib/tensor-connectors.ts). Each is a `tool_connections` row of theirs like a catalog server's
 * (lib/tensor-remote-connectors.ts), with no catalog connector: its slug is `custom-<8 hex>`, so
 * its tools are named apart from every catalog app's, and `metadata.remote.custom` holds the name
 * they gave it and how it is reached:
 *
 * - a server that signs in (the MCP authorization spec) signs in as the catalog's do;
 * - a server that takes a key gets the key they typed, in the header they named (a token alone
 *   goes as `Authorization: Bearer …`), kept encrypted in `encrypted_access_ref`;
 * - a server that needs neither is called as it is.
 *
 * Only public https addresses are accepted, and every request to one (tools, calls, sign-in
 * discovery, registration and tokens) goes through safeOutboundFetch, which refuses private,
 * loopback, link-local and metadata addresses after resolving the name, and follows no redirects.
 */

import { randomBytes } from "crypto";
import type { createAdminClient } from "@/lib/supabaseAdmin";
import { encryptApiKey } from "@/lib/encryption";
import { assertSafeOutboundUrl, isPrivateOrReservedAddress, UnsafeOutboundUrlError } from "@/lib/security/outbound-url";
import type { CustomRemote, RemoteState } from "@/lib/tensor-remote-connectors";

type Admin = ReturnType<typeof createAdminClient>;

/** How many servers of their own one person may add. */
export const CUSTOM_MCP_LIMIT = 10;
/** Every custom server's slug starts with this; no catalog app's does. */
export const CUSTOM_MCP_PREFIX = "custom-";

const MAX_URL_LENGTH = 2048;
const MAX_NAME_LENGTH = 60;
const MAX_KEY_LENGTH = 4096;
/** Headers the MCP client sets itself, or that would change how the request travels. */
const RESERVED_HEADERS = new Set([
  "host", "content-type", "content-length", "accept", "connection", "transfer-encoding", "te", "upgrade",
  "keep-alive", "proxy-authorization", "proxy-connection", "expect", "trailer", "cookie",
]);

export class CustomMcpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export type CustomAuth = { kind: "none" } | { kind: "header"; name: string; value: string };

export const isCustomSlug = (slug: unknown): slug is string => typeof slug === "string" && slug.startsWith(CUSTOM_MCP_PREFIX);

/** The custom part of a connection's metadata, or null for a catalog connection. */
export function customOf(metadata: unknown): CustomRemote | null {
  const custom = ((metadata as { remote?: { custom?: unknown } } | null)?.remote?.custom ?? null) as Partial<CustomRemote> | null;
  if (!custom || typeof custom.name !== "string" || !["oauth", "header", "none"].includes(custom.auth as string)) return null;
  return custom as CustomRemote;
}

/**
 * The address as it will be called: https, with a host name or a public address, no credentials
 * in it, no fragment. Null when it is not one. Whether the name resolves to a public address is
 * checked separately (checkCustomMcpUrl), and again on every request.
 */
export function normalizeCustomMcpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw || raw.length > MAX_URL_LENGTH || /\s/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || /\.(localhost|local|internal|home|lan)$/.test(host) || !host.includes(".") && !host.includes(":")) return null;
  if (/^[\d.]+$/.test(host) || host.includes(":")) {
    if (isPrivateOrReservedAddress(host)) return null;
  }
  url.hash = "";
  return url.toString();
}

/** As normalizeCustomMcpUrl, and the name must resolve to public addresses only. */
export async function checkCustomMcpUrl(value: unknown): Promise<string> {
  const url = normalizeCustomMcpUrl(value);
  if (!url) throw new CustomMcpError("Use the server's full https address, such as https://mcp.example.com/mcp.", 400);
  try {
    await assertSafeOutboundUrl(url);
  } catch (error) {
    throw new CustomMcpError(
      error instanceof UnsafeOutboundUrlError && /resolved/.test(error.message)
        ? "That address could not be found."
        : "That address is not on the public internet, so Tensor cannot reach it.",
      400,
    );
  }
  return url;
}

/** The name it is shown and called by: what they typed, plainly, or the address's host. */
export function cleanCustomMcpName(value: unknown, url: string): string {
  const typed = typeof value === "string"
    ? value.replace(/[^\p{L}\p{N} ._&()+-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH).trim()
    : "";
  return typed || new URL(url).hostname.replace(/^(www|mcp)\./, "");
}

/**
 * How the key they typed is sent: a token alone as a bearer token, or a header and its value.
 * Nothing typed is no key at all.
 */
export function parseCustomMcpAuth(input: { token?: unknown; header_name?: unknown; header_value?: unknown }): CustomAuth {
  const token = typeof input.token === "string" ? input.token.trim() : "";
  const headerName = typeof input.header_name === "string" ? input.header_name.trim() : "";
  const headerValue = typeof input.header_value === "string" ? input.header_value.trim() : "";
  if (token && (headerName || headerValue)) throw new CustomMcpError("Give a token or a header, not both.", 400);
  if (token) {
    if (!plainValue(token)) throw new CustomMcpError("That token does not look right.", 400);
    return { kind: "header", name: "Authorization", value: /^bearer\s/i.test(token) ? token : `Bearer ${token}` };
  }
  if (!headerName && !headerValue) return { kind: "none" };
  if (!headerName || !headerValue) throw new CustomMcpError("Give the header's name and its value.", 400);
  if (!/^[A-Za-z0-9-]{1,64}$/.test(headerName) || RESERVED_HEADERS.has(headerName.toLowerCase()) || /^mcp-/i.test(headerName)) {
    throw new CustomMcpError(`${headerName.slice(0, 64)} cannot be used as the key's header.`, 400);
  }
  if (!plainValue(headerValue)) throw new CustomMcpError("That header value does not look right.", 400);
  return { kind: "header", name: headerName, value: headerValue };
}

function plainValue(value: string): boolean {
  return value.length <= MAX_KEY_LENGTH && !/[\r\n\0]/.test(value) && /^[\x20-\x7e]+$/.test(value);
}

/** A remote state for a server reached without signing in: its OAuth fields stay empty. */
export function keyedRemote(url: string, custom: CustomRemote): RemoteState {
  return { url, resource: url, token_endpoint: "", client_id: "", client_secret_encrypted: null, redirect_uri: "", custom };
}

const isRefusal = (error: unknown) => {
  const status = (error as { httpStatus?: number } | null)?.httpStatus;
  return status === 401 || status === 403;
};

type Home = { projectId: string; organizationId: string };

const ownerOf = (home: Home, userId: string) => ({ project_id: home.projectId, owner_type: "user", tenant_id: null, external_user_id: userId });

/** Their custom servers that are not removed. */
async function customRows(admin: Admin, home: Home, userId: string): Promise<Array<{ id: string; status: string; metadata: unknown }>> {
  const { data, error } = await admin.from("tool_connections").select("id, status, metadata")
    .eq("project_id", home.projectId).eq("owner_type", "user").eq("external_user_id", userId).is("tenant_id", null)
    .like("connector_slug", `${CUSTOM_MCP_PREFIX}%`).neq("status", "revoked").limit(100);
  if (error) throw new Error("Could not read your MCP servers.");
  return (data ?? []) as Array<{ id: string; status: string; metadata: unknown }>;
}

/**
 * A name nobody else's app already has: a catalog app's name, or another of their own servers',
 * gets "(MCP)" or a number after it, so Tensor can tell them apart.
 */
async function distinctName(admin: Admin, name: string, taken: string[]): Promise<string> {
  const { data } = await admin.from("connectors").select("slug").ilike("name", name.replace(/[\\%_]/g, "\\$&")).limit(1);
  let chosen = (data ?? []).length > 0 ? `${name} (MCP)` : name;
  const used = new Set(taken.map((one) => one.toLowerCase()));
  for (let n = 2; used.has(chosen.toLowerCase()); n++) chosen = `${name} ${n}`;
  return chosen;
}

export type AddedCustomMcp = { connectionId: string; slug: string; name: string; status: "active" | "pending"; authorizeUrl: string | null; tools: number | null };

/**
 * Adds a server of their own. With a key, it is checked by listing the server's tools with it.
 * Without one, it is used as it is when it answers; when it asks for sign-in instead, a sign-in
 * is started and its page returned, and the connection is pending until it comes back.
 */
export async function addCustomMcp(
  admin: Admin,
  home: Home,
  userId: string,
  input: { url: unknown; name?: unknown; auth: CustomAuth; returnUrl: string | null },
): Promise<AddedCustomMcp> {
  const url = await checkCustomMcpUrl(input.url);
  const existing = await customRows(admin, home, userId);
  if (existing.length >= CUSTOM_MCP_LIMIT) throw new CustomMcpError(`You can add up to ${CUSTOM_MCP_LIMIT} MCP servers. Remove one to add another.`, 409);
  const { remoteStateOf } = await import("@/lib/tensor-remote-connectors");
  if (existing.some((row) => remoteStateOf(row.metadata)?.url === url)) throw new CustomMcpError("That server is already added.", 409);
  const name = await distinctName(admin, cleanCustomMcpName(input.name, url), existing.map((row) => customOf(row.metadata)?.name ?? ""));
  const slug = `${CUSTOM_MCP_PREFIX}${randomBytes(4).toString("hex")}`;
  const host = new URL(url).host;
  const { discoverMcpTools } = await import("@/lib/embedded/mcp");

  const insert = async (row: Record<string, unknown>) => {
    const { data, error } = await admin.from("tool_connections").insert({
      ...ownerOf(home, userId), connector_id: null, connector_slug: slug, key_hint: host, ...row,
    }).select("id").single();
    if (error || !data) throw new Error(error?.message ?? "Could not add that server.");
    return (data as { id: string }).id;
  };
  const snapshot = (count: number) => ({ count, at: new Date().toISOString() });

  if (input.auth.kind === "header") {
    const headers = { [input.auth.name]: input.auth.value };
    let count: number;
    try {
      count = (await discoverMcpTools({ url, headers })).tools.length;
    } catch (error) {
      throw unreachable(error, isRefusal(error) ? "The server refused that key." : null);
    }
    const custom: CustomRemote = { name, auth: "header", header_name: input.auth.name };
    const connectionId = await insert({
      status: "active",
      encrypted_access_ref: encryptApiKey(input.auth.value, home.organizationId),
      metadata: { remote: keyedRemote(url, custom) },
      tool_snapshot: snapshot(count),
    });
    return { connectionId, slug, name, status: "active", authorizeUrl: null, tools: count };
  }

  try {
    const count = (await discoverMcpTools({ url })).tools.length;
    const connectionId = await insert({ status: "active", metadata: { remote: keyedRemote(url, { name, auth: "none" }) }, tool_snapshot: snapshot(count) });
    return { connectionId, slug, name, status: "active", authorizeUrl: null, tools: count };
  } catch (error) {
    if (!isRefusal(error)) throw unreachable(error, null);
  }

  // It wants a key or a sign-in: a sign-in when it offers one.
  const prepared = await signInFor(url, name, home, input.returnUrl);
  if (!prepared) throw new CustomMcpError("This server needs a key. Add its token, or the header it expects.", 400);
  const connectionId = await insert({ status: "pending", metadata: { remote: prepared.remote } });
  return { connectionId, slug, name, status: "pending", authorizeUrl: prepared.authorizeUrl(connectionId), tools: null };
}

/** Signs in to one of their servers again (one that signs in), on the same connection. */
export async function reconnectCustomMcp(admin: Admin, home: Home, userId: string, connectionId: string, returnUrl: string | null): Promise<{ connectionId: string; authorizeUrl: string }> {
  const { data } = await admin.from("tool_connections").select("id, connector_slug, metadata")
    .eq("project_id", home.projectId).eq("owner_type", "user").eq("external_user_id", userId).is("tenant_id", null)
    .eq("id", connectionId).neq("status", "revoked").maybeSingle();
  const row = data as { id: string; connector_slug: string; metadata: unknown } | null;
  const custom = customOf(row?.metadata);
  const { remoteStateOf } = await import("@/lib/tensor-remote-connectors");
  const url = remoteStateOf(row?.metadata)?.url;
  if (!row || !isCustomSlug(row.connector_slug) || !custom || !url) throw new CustomMcpError("That server is not one of yours.", 404);
  if (custom.auth !== "oauth") throw new CustomMcpError("This server takes a key, not a sign-in. Remove it and add it again with a new key.", 400);
  const prepared = await signInFor(url, custom.name, home, returnUrl);
  if (!prepared) throw new CustomMcpError("This server's sign-in could not be found.", 502);
  const { toolCacheForget } = await import("@/lib/tensor-remote-connectors");
  toolCacheForget(connectionId);
  await admin.from("tool_connections").update({
    status: "pending", last_error: null, encrypted_access_ref: null, encrypted_refresh_ref: null, metadata: { remote: prepared.remote },
  }).eq("id", connectionId);
  return { connectionId, authorizeUrl: prepared.authorizeUrl(connectionId) };
}

/** A sign-in to the server, when it offers one whose pages are all https; null when it offers none. */
async function signInFor(url: string, name: string, home: Home, returnUrl: string | null) {
  const { prepareRemoteSignIn } = await import("@/lib/tensor-remote-connectors");
  let prepared: Awaited<ReturnType<typeof prepareRemoteSignIn>>;
  try {
    prepared = await prepareRemoteSignIn({ url, name, organizationId: home.organizationId, returnUrl, custom: { name, auth: "oauth" } });
  } catch (error) {
    if (error instanceof Error && /sign-in could not be found/.test(error.message)) return null;
    throw new CustomMcpError(error instanceof Error ? error.message.slice(0, 300) : "The server's sign-in did not work.", 502);
  }
  const endpoints = [prepared.discovery?.server.authorizationEndpoint, prepared.discovery?.server.tokenEndpoint];
  if (!endpoints.every((endpoint) => endpoint?.startsWith("https://"))) {
    throw new CustomMcpError("This server's sign-in is not on https, so Tensor will not use it.", 400);
  }
  return prepared;
}

function unreachable(error: unknown, refusal: string | null): CustomMcpError {
  if (refusal) return new CustomMcpError(refusal, 400);
  if (error instanceof UnsafeOutboundUrlError) {
    return new CustomMcpError(/redirect/i.test(error.message) ? "That address redirects elsewhere. Use the address it redirects to." : "That address is not on the public internet, so Tensor cannot reach it.", 400);
  }
  return new CustomMcpError("That address did not answer as an MCP server.", 502);
}

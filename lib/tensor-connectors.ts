/**
 * Connectors for Tensor's users: the managed catalog (lib/embedded/managed-connectors.ts), each
 * Tensor user an end user of Tensor's own Cencori project (memoryHome), so their accounts are
 * theirs alone. Their agent (desktop or cloud) reaches the tools through one MCP server
 * (app/api/tensor/connectors/mcp), and each call is charged to the user's own allowance and
 * credits, like a model call on their turn.
 */

import { randomUUID } from "crypto";
import type { createAdminClient } from "@/lib/supabaseAdmin";
import { memoryHome } from "@/lib/tensor-memory";
import { signedOutNote } from "@/lib/tensor-chat-apps";
import { accountOf } from "@/lib/tensor-connection-doubles";
import type { ServedConnection, ServedTool } from "@/lib/connectors/mcp-endpoint";
import { isX, revokeX, runX, X_ABOUT, X_ASKS_FIRST, X_SLUG, xOperations, type XAccount } from "@/lib/tensor-x";

type Admin = ReturnType<typeof createAdminClient>;

/** What one tool call costs a Tensor user: the provider's cost plus the usual markup, in micro-USD. */
export const TENSOR_CONNECTOR_CALL_MICROUSD = 5250;

export type TensorConnection = {
  id: string;
  connector: string;
  name: string;
  logo_url: string | null;
  status: string;
  created_at: string;
  /** Whose account it is, once there are two at one app to tell apart (lib/tensor-connection-doubles.ts). */
  account?: string | null;
  /** Set for an MCP server the person added themselves (lib/tensor-custom-mcp.ts). */
  custom?: { url: string; host: string; auth: "oauth" | "header" | "none"; tools: number | null; error: string | null } | null;
};

const COLUMNS = "id, project_id, connector_slug, status, metadata, owner_type, tenant_id, external_user_id, created_at, tool_snapshot, last_error";

/** Tensor's product project, which owns every Tensor user's connections, and its organization (whose key seals their tokens). */
async function homeOf(admin: Admin): Promise<{ projectId: string; organizationId: string }> {
  const home = await memoryHome(admin);
  if (!home) throw new Error("Connectors are not available right now.");
  return { projectId: home.projectId, organizationId: home.organizationId };
}

/** Where Tensor users' connections live; for lib/tensor-custom-mcp.ts. */
export const tensorConnectorHome = homeOf;

async function projectOf(admin: Admin): Promise<string> {
  return (await homeOf(admin)).projectId;
}

/** The user's connections that are not removed, newest first; pending ones re-checked. */
export async function listTensorConnections(admin: Admin, userId: string): Promise<TensorConnection[]> {
  const projectId = await projectOf(admin);
  const { data } = await admin.from("tool_connections").select(COLUMNS)
    .eq("project_id", projectId).eq("owner_type", "user").eq("external_user_id", userId).is("tenant_id", null)
    .neq("status", "revoked").order("created_at", { ascending: false }).limit(100);
  const { syncManagedStatus, managedStateOf } = await import("@/lib/embedded/managed-connectors");
  const { remoteStateOf } = await import("@/lib/tensor-remote-connectors");
  const rows = await Promise.all(((data ?? []) as Record<string, unknown>[])
    .filter((row) => managedStateOf(row.metadata) || remoteStateOf(row.metadata))
    .map((row) => (row.status === "pending" && managedStateOf(row.metadata) ? syncManagedStatus(admin as never, row) : row)));
  const slugs = [...new Set(rows.map((row) => row.connector_slug as string))];
  const catalog = new Map<string, { name: string; logo_url: string | null }>();
  if (slugs.length > 0) {
    const { data: connectors } = await admin.from("connectors").select("slug, name, logo_url").in("slug", slugs);
    for (const row of (connectors ?? []) as Array<{ slug: string; name: string; logo_url: string | null }>) catalog.set(row.slug, row);
  }
  const { customOf } = await import("@/lib/tensor-custom-mcp");
  // GitHub is Tensor's own app (lib/tensor-github-app-connection.ts), listed as the others are.
  const { githubAppListed, GITHUB_APP_CONNECTION } = await import("@/lib/tensor-github-app-connection");
  const github = await githubAppListed(admin, userId).catch((error: unknown) => {
    console.error("[Tensor Connectors] Reading GitHub failed", error);
    return null;
  });
  const listed: TensorConnection[] = github
    ? [{ id: GITHUB_APP_CONNECTION, connector: "github", name: "GitHub", logo_url: catalog.get("github")?.logo_url ?? null, status: github.status, created_at: github.since, custom: null }]
    : [];
  return [...listed, ...rows.map((row): TensorConnection => {
    const custom = customOf(row.metadata);
    const url = remoteStateOf(row.metadata)?.url ?? "";
    const count = Number((row.tool_snapshot as { count?: unknown } | null)?.count);
    return {
      id: row.id as string,
      connector: row.connector_slug as string,
      // GitHub connected the way it was before Tensor's own app: still works where it did, and is
      // named apart, so that it is never taken for the one projects push through.
      name: custom?.name ?? (row.connector_slug === "github" ? "GitHub (earlier connection)" : catalog.get(row.connector_slug as string)?.name ?? (row.connector_slug as string)),
      logo_url: custom ? null : catalog.get(row.connector_slug as string)?.logo_url ?? null,
      status: row.status as string,
      created_at: row.created_at as string,
      account: accountOf(row.metadata),
      custom: custom
        ? { url, host: URL.canParse(url) ? new URL(url).host : "", auth: custom.auth, tools: Number.isFinite(count) ? count : null, error: (row.last_error as string | null) ?? null }
        : null,
    };
  })];
}

/** A connection that is not working: signing in again renews it, rather than adding another beside it. */
export const RENEWABLE = ["pending", "expired", "error"];

/**
 * A sign-in page for one app, for this user. Reuses a connection to the same app that was never
 * finished or has ended, rather than piling up dead ones. Afterwards the browser goes to `returnUrl`, or to a page that
 * closes itself (the desktop app's browser has nowhere to go back to).
 */
export async function startTensorConnection(admin: Admin, userId: string, slug: string, returnUrl: string | null): Promise<{ connectionId: string; authorizeUrl: string | null; status: string }> {
  // GitHub is connected once, as Tensor's own app, wherever they connect it from.
  if (slug === "github") {
    const { startGithubApp, GITHUB_APP_CONNECTION } = await import("@/lib/tensor-github-app-connection");
    const back = returnUrl ? new URL(returnUrl) : new URL("https://tensorade.app/connected/chat");
    const started = await startGithubApp(admin, userId, { site: back.origin, path: `${back.pathname}${back.search}` });
    if (!started) throw new TensorConnectorError("GitHub is not available yet.", 503);
    return { connectionId: GITHUB_APP_CONNECTION, authorizeUrl: started.connected ? null : started.url, status: started.connected ? "active" : "pending" };
  }
  const { projectId, organizationId } = await homeOf(admin);
  const { data: connector } = await admin.from("connectors")
    .select("id, slug, name, status, composio_toolkit, composio_auth, composio_scheme, mcp_url").eq("slug", slug).maybeSingle();
  // An app with its own MCP server: its own sign-in.
  const { isRemoteConnector, startRemoteConnection } = await import("@/lib/tensor-remote-connectors");
  if (connector && (connector as { status?: string }).status === "active" && isRemoteConnector(connector)) {
    const started = await startRemoteConnection(admin, { projectId, organizationId, userId, connector, returnUrl });
    return { ...started, status: "pending" };
  }
  const { isManagedConnector, managedApp } = await import("@/lib/embedded/managed-connectors");
  if (!connector || (connector as { status?: string }).status !== "active" || !isManagedConnector(connector)) {
    throw new TensorConnectorError("That app cannot be connected.", 404);
  }
  const toolkit = (connector as { composio_toolkit: string }).composio_toolkit;
  const owner = { project_id: projectId, owner_type: "user", tenant_id: null, external_user_id: userId };

  // An app that needs no sign-in is ready at once.
  if ((connector as { composio_auth?: string }).composio_auth === "none") {
    const { data, error } = await admin.from("tool_connections").insert({
      ...owner, connector_id: (connector as { id: string }).id, connector_slug: slug, status: "active",
      metadata: { managed: { toolkit, account_id: null } },
    }).select("id").single();
    if (error || !data) throw new Error(error?.message ?? "Could not connect that app.");
    return { connectionId: (data as { id: string }).id, authorizeUrl: null, status: "active" };
  }

  const { data: ended } = await admin.from("tool_connections").select("id, metadata")
    .eq("project_id", projectId).eq("owner_type", "user").eq("external_user_id", userId).is("tenant_id", null)
    .eq("connector_slug", slug).in("status", RENEWABLE).order("created_at", { ascending: false }).limit(1).maybeSingle();
  let connectionId = (ended as { id?: string } | null)?.id ?? null;
  if (!connectionId) {
    const { data, error } = await admin.from("tool_connections").insert({
      ...owner, connector_id: (connector as { id: string }).id, connector_slug: slug, status: "pending", metadata: {},
    }).select("id").single();
    if (error || !data) throw new Error(error?.message ?? "Could not start connecting that app.");
    connectionId = (data as { id: string }).id;
  }

  const { createOwnerAppLink } = await import("@/lib/integrations/composio");
  const nonce = randomUUID().replace(/-/g, "");
  const base = process.env.NEXT_PUBLIC_APP_URL || "https://cencori.com";
  const callback = `${base}/api/v1/connections/managed/callback?connection=${encodeURIComponent(connectionId)}&nonce=${nonce}`;
  const link = await createOwnerAppLink({ projectId, externalUserId: userId }, managedApp(connector as never), callback);
  await admin.from("tool_connections").update({
    status: "pending",
    last_error: null,
    metadata: { managed: { toolkit, account_id: link.accountId, return_url: returnUrl, nonce } },
  }).eq("id", connectionId);
  return { connectionId, authorizeUrl: link.url, status: "pending" };
}

async function keyApp(admin: Admin, slug: string) {
  const { data: connector } = await admin.from("connectors")
    .select("id, slug, name, status, composio_toolkit, composio_auth, composio_scheme").eq("slug", slug).maybeSingle();
  const { isManagedConnector, managedApp } = await import("@/lib/embedded/managed-connectors");
  if (!connector || (connector as { status?: string }).status !== "active" || !isManagedConnector(connector)) {
    throw new TensorConnectorError("That app cannot be connected.", 404);
  }
  return { connector: connector as { id: string; slug: string; name: string; composio_toolkit: string }, app: managedApp(connector as never) };
}

/** What an app asks for to connect when it takes keys (its key, a token, an account id), or null when it signs in instead. */
export async function tensorConnectorKeys(admin: Admin, slug: string): Promise<{ slug: string; name: string; fields: Array<{ name: string; label: string; description: string; secret: boolean; required: boolean; placeholder?: string }> } | null> {
  const { data: remote } = await admin.from("connectors").select("mcp_url").eq("slug", slug).maybeSingle();
  const { isRemoteConnector } = await import("@/lib/tensor-remote-connectors");
  if (isRemoteConnector(remote)) return null;
  const { connector, app } = await keyApp(admin, slug);
  if (app.auth !== "key") return null;
  const { appKeyFields } = await import("@/lib/integrations/composio");
  const fields = await appKeyFields(app);
  return fields.length ? { slug: connector.slug, name: connector.name, fields } : null;
}

/** Connects a key app for this user with the keys they typed. The keys go to Composio only. */
export async function connectTensorWithKeys(admin: Admin, userId: string, slug: string, values: Record<string, unknown>): Promise<{ connectionId: string; status: string }> {
  const projectId = await projectOf(admin);
  const { connector, app } = await keyApp(admin, slug);
  if (app.auth !== "key") throw new TensorConnectorError(`${connector.name} connects by signing in.`, 400);
  const { connectOwnerAppWithKey } = await import("@/lib/integrations/composio");
  const { accountId } = await connectOwnerAppWithKey({ projectId, externalUserId: userId }, app, values);
  // Any half-started or ended connection to it gives way to this one.
  await admin.from("tool_connections").update({ status: "revoked" })
    .eq("project_id", projectId).eq("owner_type", "user").eq("external_user_id", userId).is("tenant_id", null)
    .eq("connector_slug", slug).in("status", RENEWABLE);
  const { data, error } = await admin.from("tool_connections").insert({
    project_id: projectId, owner_type: "user", tenant_id: null, external_user_id: userId,
    connector_id: connector.id, connector_slug: slug, status: "active",
    metadata: { managed: { toolkit: connector.composio_toolkit, account_id: accountId } },
  }).select("id").single();
  if (error || !data) throw new Error(error?.message ?? "Could not connect that app.");
  return { connectionId: (data as { id: string }).id, status: "active" };
}

/** Removes the user's connection, and the account at the app with it. */
export async function removeTensorConnection(admin: Admin, userId: string, connectionId: string): Promise<boolean> {
  const { GITHUB_APP_CONNECTION } = await import("@/lib/tensor-github-app-connection");
  if (connectionId === GITHUB_APP_CONNECTION) {
    const { forgetGithubAccount } = await import("@/lib/tensor-cloud-github");
    await forgetGithubAccount(admin, userId);
    return true;
  }
  const projectId = await projectOf(admin);
  const { data: row } = await admin.from("tool_connections").select("id, metadata")
    .eq("project_id", projectId).eq("owner_type", "user").eq("external_user_id", userId).eq("id", connectionId).maybeSingle();
  if (!row) return false;
  const { remoteStateOf, revokeRemoteConnection } = await import("@/lib/tensor-remote-connectors");
  if (remoteStateOf((row as { metadata?: unknown }).metadata)) {
    // X is told as well, so Tensor is gone from the apps their account lists.
    if (isX(remoteStateOf((row as { metadata?: unknown }).metadata)?.url)) {
      const { remoteAccessToken } = await import("@/lib/tensor-remote-connectors");
      const token = await remoteAccessToken(admin, connectionId, (await homeOf(admin)).organizationId).catch(() => null);
      if (token) await revokeX(token);
    }
    await revokeRemoteConnection(admin, connectionId);
    return true;
  }
  const { managedStateOf } = await import("@/lib/embedded/managed-connectors");
  const state = managedStateOf((row as { metadata?: unknown }).metadata);
  if (state?.account_id) {
    const { deleteComposioConnection } = await import("@/lib/integrations/composio");
    await deleteComposioConnection(state.account_id).catch(() => undefined);
  }
  await admin.from("tool_connections").update({ status: "revoked" }).eq("id", connectionId);
  return true;
}

/** The user's active connections, with their tools, for the MCP server. */
export async function servedTensorConnections(admin: Admin, userId: string): Promise<ServedConnection[]> {
  const { projectId, organizationId } = await homeOf(admin);
  const { data } = await admin.from("tool_connections").select(COLUMNS)
    .eq("project_id", projectId).eq("owner_type", "user").eq("external_user_id", userId).is("tenant_id", null)
    .eq("status", "active").limit(50);
  const { managedStateOf, managedOperations, connectionOwner } = await import("@/lib/embedded/managed-connectors");
  const { remoteStateOf, remoteOperations } = await import("@/lib/tensor-remote-connectors");
  const rows = ((data ?? []) as Array<Record<string, unknown>>).flatMap((row) => {
    const state = managedStateOf(row.metadata);
    return state ? [{ row, state }] : [];
  });
  // The catalog's apps first: a server of their own named like one never stands in for it.
  const remoteRows = ((data ?? []) as Array<Record<string, unknown>>).flatMap((row) => {
    const remote = remoteStateOf(row.metadata);
    return remote ? [{ row, remote }] : [];
  }).sort((a, b) => Number(Boolean(a.remote.custom)) - Number(Boolean(b.remote.custom)));
  const slugs = [...new Set([...rows, ...remoteRows].map(({ row }) => row.connector_slug as string))];
  const names = new Map<string, string>();
  const asksFirst = new Map<string, string[]>();
  if (slugs.length > 0) {
    const { data: connectors } = await admin.from("connectors").select("slug, name, asks_first_tools").in("slug", slugs);
    for (const row of (connectors ?? []) as Array<{ slug: string; name: string; asks_first_tools?: string[] | null }>) {
      names.set(row.slug, row.name);
      if (row.asks_first_tools?.length) asksFirst.set(row.slug, row.asks_first_tools);
    }
  }
  const served = await Promise.all(rows.map(async ({ row, state }): Promise<ServedConnection | null> => {
    try {
      const { operations, version } = await managedOperations(state.toolkit);
      const slug = row.connector_slug as string;
      return { id: row.id as string, slug, name: names.get(slug) ?? slug, owner: connectionOwner(row as { project_id: string }), state, version, operations, asksFirst: slug === "github" ? [...(asksFirst.get(slug) ?? []), ...operations.map((one) => one.name).filter((name) => /merge/i.test(name) && !/get|list|check/i.test(name))] : asksFirst.get(slug) };
    } catch {
      return null;
    }
  }));
  const servedRemote = await Promise.all(remoteRows.map(async ({ row, remote }): Promise<ServedConnection | null> => {
    try {
      const slug = row.connector_slug as string;
      const x = isX(remote.url) && !remote.custom;
      const operations = x ? xOperations() : await remoteOperations(admin, row.id as string, organizationId, remote.url, row.tool_snapshot);
      return {
        id: row.id as string, slug, name: remote.custom?.name ?? names.get(slug) ?? slug, owner: connectionOwner(row as { project_id: string }),
        // Named by the app for everything that reads a connection's toolkit (a bot's use_app).
        state: { toolkit: slug, account_id: null }, version: null, operations,
        remote: { url: remote.url, organizationId },
        // A server of their own (custom MCP) is not the catalog's app, whatever its name.
        asksFirst: x ? X_ASKS_FIRST : remote.custom ? undefined : asksFirst.get(slug),
        ...(x ? { about: X_ABOUT } : {}),
      };
    } catch (error) {
      console.error("[Tensor Connectors] Listing an app's own tools failed", (error as Error)?.message);
      return null;
    }
  }));
  // GitHub through Tensor's own app, unless an earlier connection to it is still there: that one
  // can do more, and a bot is not shown two GitHubs.
  const { githubAppConnection } = await import("@/lib/tensor-github-app-connection");
  const github = served.some((one) => one?.slug === "github") ? null : await githubAppConnection(admin, userId, projectId).catch(() => null);
  return [...served, ...servedRemote, github].filter((connection): connection is ServedConnection => connection !== null);
}

/**
 * The apps they had connected that have since signed them out, by name: not the same as never
 * connected, so Tensor can say what happened and offer to reconnect. One connected again is left out.
 */
export async function signedOutApps(admin: Admin, userId: string): Promise<string[]> {
  const { projectId } = await homeOf(admin);
  const { data } = await admin.from("tool_connections").select(COLUMNS)
    .eq("project_id", projectId).eq("owner_type", "user").eq("external_user_id", userId).is("tenant_id", null)
    .in("status", ["active", "expired"]).order("created_at", { ascending: false }).limit(100);
  const rows = (data ?? []) as Array<{ connector_slug: string; status: string; metadata: unknown }>;
  const { customOf } = await import("@/lib/tensor-custom-mcp");
  const key = (row: (typeof rows)[number]) => customOf(row.metadata)?.name ?? row.connector_slug;
  const connected = new Set(rows.filter((row) => row.status === "active").map(key));
  const out = rows.filter((row) => row.status === "expired" && !connected.has(key(row)));
  if (!out.length) return [];
  const { data: catalog } = await admin.from("connectors").select("slug, name").in("slug", [...new Set(out.map((row) => row.connector_slug))]);
  const names = new Map(((catalog ?? []) as Array<{ slug: string; name: string }>).map((row) => [row.slug, row.name]));
  return [...new Set(out.map((row) => customOf(row.metadata)?.name ?? names.get(row.connector_slug) ?? row.connector_slug))];
}

/** Whether this action waits for the person's yes before it is done (paying for an order, say). */
export function asksFirst(tool: ServedTool): boolean {
  return Boolean(tool.connection.asksFirst?.includes(tool.operation.name));
}

/**
 * Runs one of the user's tools, if their plan has room for it now, and charges the call to their
 * turn (allowance first, then credits), as a model call would be. Nothing is charged for a call
 * that fails.
 */
export async function runTensorTool(
  admin: Admin,
  userId: string,
  tool: ServedTool,
  args: Record<string, unknown>,
  /** The turn it is part of, when known (a conversation's): charged to that turn, not the newest open one. */
  turnKey?: string,
  /** Their yes to an action that waits for it, checked by the conversation (use_app's confirm). */
  approved = false,
): Promise<{ ok: true; data: unknown; /** Text to pass on as it is (a file's code), already cut to size. */ whole?: boolean } | { ok: false; error: string }> {
  // Paying, and the like: only from a conversation, once they have said yes there. Never from
  // anywhere that can't ask them (the MCP endpoint a computer uses).
  if (asksFirst(tool) && !approved) {
    return { ok: false, error: `${tool.connection.name}'s ${tool.operation.name} waits for the person's yes, so it is only done from a conversation with them, once they agree.` };
  }
  const turn = turnKey ? { p_turn_key: turnKey } : {};
  const { data: access, error: accessError } = await admin.rpc("basecode_gateway_access", { p_user_id: userId, ...turn });
  const allowed = (access as { allowed?: boolean } | null)?.allowed === true;
  if (accessError || !allowed) {
    const reason = (access as { reason?: string } | null)?.reason;
    return { ok: false, error: reason === "turn_not_reserved"
      ? "Connected apps can only be used during a task."
      : "You have used your plan's allowance for now. Tell the person; they can add credits to keep going." };
  }
  // GitHub, through Tensor's own app: nothing charged either.
  const { GITHUB_APP_CONNECTION, runGithubAction } = await import("@/lib/tensor-github-app-connection");
  if (tool.connection.id === GITHUB_APP_CONNECTION) {
    const done = await runGithubAction(admin, userId, tool.operation, args);
    if (done.ok) return done;
    return { ok: false, error: done.signedOut ? signedOutNote("GitHub") : done.error };
  }
  // X: at its own prices, each charged to their turn as X charges it (lib/tensor-x.ts).
  if (tool.connection.remote && isX(tool.connection.remote.url) && tool.connection.slug === X_SLUG) return runTensorX(admin, userId, tool, args, turn);
  // An app with its own MCP server: called there, and nothing charged (it costs Tensor nothing).
  if (tool.connection.remote) {
    const { runRemoteTool, RemoteSignedOut } = await import("@/lib/tensor-remote-connectors");
    try {
      const data = await runRemoteTool(admin, tool.connection.id, tool.connection.remote.organizationId, tool.connection.remote.url, tool.operation.name, args);
      return { ok: true, data };
    } catch (error) {
      if (error instanceof RemoteSignedOut) return { ok: false, error: signedOutNote(tool.connection.name) };
      const { McpToolError } = await import("@/lib/embedded/mcp");
      // The app answered and refused: its own reason, so the person hears why and what to do.
      if (error instanceof McpToolError) return { ok: false, error: `${tool.connection.name} refused this and did not do it. Its reason: ${error.reason}` };
      return { ok: false, error: (error instanceof Error ? error.message : "The app did not answer.").slice(0, 500) };
    }
  }
  const { executeOwnerTool } = await import("@/lib/integrations/composio");
  try {
    const result = await executeOwnerTool({
      owner: tool.connection.owner,
      toolkit: tool.connection.state.toolkit,
      accountId: tool.connection.state.account_id,
      tool: tool.operation.managed?.tool ?? tool.operation.name,
      version: tool.connection.version,
      args,
    });
    if (!result.ok) return { ok: false, error: (result.error ?? "The app did not do that.").slice(0, 500) };
    const { error } = await admin.rpc("basecode_record_gateway_usage", {
      p_user_id: userId,
      p_gateway_request_id: `connector:${randomUUID()}`,
      p_cost_microusd: TENSOR_CONNECTOR_CALL_MICROUSD,
      ...turn,
    });
    if (error) console.error("[Tensor Connectors] Recording a tool call failed", error);
    return { ok: true, data: result.data };
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status === 401 || status === 403) return { ok: false, error: signedOutNote(tool.connection.name) };
    return { ok: false, error: (error instanceof Error ? error.message : "The app did not answer.").slice(0, 300) };
  }
}

async function runTensorX(admin: Admin, userId: string, tool: ServedTool, args: Record<string, unknown>, turn: { p_turn_key?: string }): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  const { remoteAccessToken } = await import("@/lib/tensor-remote-connectors");
  const { id, remote } = tool.connection;
  const { data: row } = await admin.from("tool_connections").select("metadata").eq("id", id).maybeSingle();
  const metadata = ((row as { metadata?: unknown } | null)?.metadata ?? {}) as { x_account?: XAccount };
  const done = await runX({
    userId,
    token: (force) => remoteAccessToken(admin, id, remote!.organizationId, { force }),
    account: metadata.x_account ?? null,
    keepAccount: async (account) => {
      await admin.from("tool_connections").update({ metadata: { ...metadata, x_account: account } }).eq("id", id);
    },
    charge: async (cost) => {
      if (cost <= 0) return;
      const { error } = await admin.rpc("basecode_record_gateway_usage", { p_user_id: userId, p_gateway_request_id: `connector:x:${randomUUID()}`, p_cost_microusd: cost, ...turn });
      if (error) console.error("[Tensor X] Recording what a call cost failed", { cost, error });
    },
  }, tool.operation.name, args);
  if (done.ok) return done;
  return { ok: false, error: done.signedOut ? signedOutNote(tool.connection.name) : done.error };
}

export class TensorConnectorError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

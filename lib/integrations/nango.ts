/**
 * Nango: sign-in to third-party apps (Google Calendar, Instagram, WhatsApp
 * Business…) and the tools agents use on them.
 *
 * Kept behind this one module on purpose: everything else talks in terms of
 * "integrations", "connections" and "an agent's tool session", so moving
 * from Nango Cloud to a self-hosted Nango (or another provider) touches only
 * this file.
 *
 * - Connections belong to one agent: connecting Google Calendar on one agent
 *   doesn't give it to the project's other agents. Each is tagged with the
 *   project and its owner (the agent's id, or `store` for Studio's store
 *   sync); one connection per app per owner. Connections made before owners
 *   existed carry no owner tag and stay with the agents already using them.
 * - Agents reach an app's tools through a Nango agent session: an MCP server
 *   pinned to the agent's own connection and its switched-on tools.
 *   Sessions are short-lived and recreated as needed.
 */

import { safeOutboundFetch } from '@/lib/security/outbound-url';

const NANGO_API = 'https://api.nango.dev';
const REQUEST_TIMEOUT_MS = 20_000;
/** Agent sessions live this long; reused until shortly before they expire. */
const SESSION_TTL = '1h';
const SESSION_REUSE_MS = 50 * 60_000;
const PROJECT_TAG = 'cencori_project';
const OWNER_TAG = 'cencori_owner';
/** The owner of the connections Studio's store sync makes (agents own theirs by id). */
export const STORE_OWNER = 'store';

export class NangoError extends Error {
    constructor(message: string, readonly status: number, readonly code?: string) {
        super(message);
    }
}

export function nangoConfigured(): boolean {
    return !!process.env.NANGO_SECRET_KEY;
}

async function nango<T>(method: string, path: string, body?: unknown): Promise<T> {
    const key = process.env.NANGO_SECRET_KEY;
    if (!key) throw new NangoError('Integrations aren\'t set up on this server (NANGO_SECRET_KEY).', 503, 'not_configured');
    const response = await safeOutboundFetch(`${NANGO_API}${path}`, {
        method,
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    const json = text ? JSON.parse(text) as unknown : null;
    if (!response.ok) {
        const error = (json as { error?: { code?: string; message?: string } } | null)?.error;
        throw new NangoError(error?.message || `Nango request failed (${response.status})`, response.status, error?.code);
    }
    return json as T;
}

export interface NangoIntegration {
    /** The integration id (`unique_key`) apps are referred to by. */
    id: string;
    name: string;
    provider: string;
    logo: string | null;
    /** Nango's categories for the provider (e.g. productivity, social, payment), for grouping. */
    categories: string[];
}

/**
 * The catalog changes only when we switch an app on or off, so it's cached:
 * in this instance's memory, and in Redis so a fresh instance doesn't wait on
 * Nango. Categories come from each app's own provider entry (small), never
 * from the full provider list, which takes many seconds to download.
 */
const CATALOG_TTL_SECONDS = 300;
const CATEGORIES_TTL_SECONDS = 24 * 3600;
const memory = new Map<string, { value: unknown; expiresAt: number }>();

async function cached<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
    const local = memory.get(key);
    if (local && local.expiresAt > Date.now()) return local.value as T;
    const { cacheGet, cacheSet } = await import('@/lib/integrations/shared-cache');
    const shared = await cacheGet<T>(key);
    if (shared !== null) {
        memory.set(key, { value: shared, expiresAt: Date.now() + Math.min(ttlSeconds, 60) * 1000 });
        return shared;
    }
    const value = await load();
    memory.set(key, { value, expiresAt: Date.now() + Math.min(ttlSeconds, 60) * 1000 });
    await cacheSet(key, value, ttlSeconds);
    return value;
}

async function providerCategories(provider: string): Promise<string[]> {
    return cached(`nango:categories:${provider}`, CATEGORIES_TTL_SECONDS, async () => {
        try {
            const result = await nango<{ data?: { categories?: string[] }; categories?: string[] }>('GET', `/providers/${encodeURIComponent(provider)}`);
            return result.data?.categories ?? result.categories ?? [];
        } catch {
            return [];
        }
    });
}

/** The apps switched on in our Nango environment: what businesses can connect. */
export async function listNangoIntegrations(): Promise<NangoIntegration[]> {
    return cached('nango:integrations', CATALOG_TTL_SECONDS, async () => {
        const { data } = await nango<{ data: Array<{ unique_key: string; display_name: string; provider: string; logo?: string }> }>('GET', '/integrations');
        const categories = await Promise.all(data.map((i) => providerCategories(i.provider)));
        return data.map((i, index) => ({ id: i.unique_key, name: i.display_name, provider: i.provider, logo: i.logo ?? null, categories: categories[index] }));
    });
}

export interface NangoConnection {
    connectionId: string;
    integration: string;
    provider: string;
    createdAt: string;
    /** Set when Nango couldn't refresh the credentials: the business needs to reconnect. */
    broken: boolean;
    /** The agent (or `store`) it was connected for; null for connections made before owners existed. */
    owner: string | null;
}

/** The project's connected apps. */
export async function listProjectConnections(projectId: string): Promise<NangoConnection[]> {
    const params = new URLSearchParams({ [`tags[${PROJECT_TAG}]`]: projectId });
    const { connections } = await nango<{ connections: Array<{ connection_id: string; provider_config_key: string; provider: string; created: string; errors?: unknown[]; tags?: Record<string, string> }> }>('GET', `/connections?${params}`);
    return connections
        // The tag filter is applied server-side; checked again so a mismatch can't leak another project's apps.
        .filter((c) => !c.tags || c.tags[PROJECT_TAG] === projectId)
        .map((c) => ({
            connectionId: c.connection_id,
            integration: c.provider_config_key,
            provider: c.provider,
            createdAt: c.created,
            broken: Array.isArray(c.errors) && c.errors.length > 0,
            owner: c.tags?.[OWNER_TAG] || null,
        }));
}

/** A sign-in link for one app, tagging the resulting connection with the project and its owner. */
export async function createConnectLink(projectId: string, integration: string, owner: string): Promise<{ url: string; expiresAt: string }> {
    const { data } = await nango<{ data: { token: string; connect_link?: string; expires_at: string } }>('POST', '/connect/sessions', {
        tags: { [PROJECT_TAG]: projectId, [OWNER_TAG]: owner },
        allowed_integrations: [integration],
    });
    return { url: data.connect_link ?? `https://connect.nango.dev/?session_token=${encodeURIComponent(data.token)}`, expiresAt: data.expires_at };
}

/**
 * A call to a connected app's own API, through Nango, which adds the
 * connection's credentials (and the store's address, for Shopify and
 * WooCommerce). `path` is the app's path, e.g. `/wp-json/wc/v3/products`.
 */
export async function nangoProxy<T>(integration: string, connectionId: string, method: string, path: string, body?: unknown): Promise<T> {
    const key = process.env.NANGO_SECRET_KEY;
    if (!key) throw new NangoError('Integrations aren\'t set up on this server (NANGO_SECRET_KEY).', 503, 'not_configured');
    const response = await safeOutboundFetch(`${NANGO_API}/proxy${path.startsWith('/') ? path : `/${path}`}`, {
        method,
        headers: {
            Authorization: `Bearer ${key}`,
            'Connection-Id': connectionId,
            'Provider-Config-Key': integration,
            Accept: 'application/json',
            ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    let json: unknown = null;
    try {
        json = text ? JSON.parse(text) : null;
    } catch {
        json = null;
    }
    if (!response.ok) {
        const message = (json as { message?: string; error?: { message?: string } } | null)?.error?.message ?? (json as { message?: string } | null)?.message;
        throw new NangoError(message || `The store didn't answer (${response.status})`, response.status);
    }
    return json as T;
}

export async function deleteConnection(integration: string, connectionId: string): Promise<void> {
    await nango('DELETE', `/connections/${encodeURIComponent(connectionId)}?provider_config_key=${encodeURIComponent(integration)}`);
}

export interface NangoTool {
    /** The name the session lists and calls it by, e.g. `google-calendar__create-event`. */
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    readOnly: boolean;
    destructive: boolean;
}

type Session = { mcpUrl: string; token: string; expiresAt: number };
const sessionCache = new Map<string, Session>();
const sessionsInFlight = new Map<string, Promise<Session>>();

/**
 * Which connections a session may use: the agent's own connection, pinned by
 * id, or (for an agent added before connections had owners, with no id
 * stored) the project's connection for the app, as before.
 */
function sessionTenant(projectId: string, integration: string, connectionId?: string | null) {
    return connectionId
        ? { connections: { pinned: [{ integration_id: integration, connection_id: connectionId }] } }
        : { connections: { any: [{ tags: { [PROJECT_TAG]: projectId } }] } };
}

/**
 * An agent session for one connected app, limited to the given tools.
 * Reused while fresh; a new one is created when it's about to expire (or
 * `force`, after the session was rejected).
 */
export async function agentToolSession(
    projectId: string,
    app: { integration: string; connectionId?: string | null; tools: string[]; agentId?: string | null },
    opts: { force?: boolean } = {},
): Promise<Session> {
    const key = `${projectId}|${app.agentId ?? ''}|${app.integration}|${app.connectionId ?? ''}|${[...app.tools].sort().join(',')}`;
    const cached = sessionCache.get(key);
    if (!opts.force && cached && cached.expiresAt > Date.now()) return cached;
    // A warm-up started at the top of the turn may still be creating it: share that.
    const pending = sessionsInFlight.get(key);
    if (!opts.force && pending) return pending;
    const creating = createAgentSession(key, projectId, app);
    sessionsInFlight.set(key, creating);
    try {
        return await creating;
    } finally {
        if (sessionsInFlight.get(key) === creating) sessionsInFlight.delete(key);
    }
}

async function createAgentSession(key: string, projectId: string, app: { integration: string; connectionId?: string | null; tools: string[]; agentId?: string | null }): Promise<Session> {
    const { integration } = app;
    // Sessions list a tool as `<app>__<action>`; the toolset names the action alone.
    const actions = app.tools.map((name) => (name.startsWith(`${integration}__`) ? name.slice(integration.length + 2) : name));
    const connections = (await listProjectConnections(projectId)).filter((c) => c.integration === integration);
    let connectionId: string | undefined;
    if (app.connectionId) {
        // The stored connection must be this project's, and this agent's (or from before owners).
        const own = connections.find((c) => c.connectionId === app.connectionId);
        if (!own || (own.owner !== null && own.owner !== app.agentId)) throw new NangoError('That app isn\'t connected for this agent.', 403, 'not_owner');
        connectionId = own.connectionId;
    } else {
        // An agent from before owners: pin the project's ownerless connection, so another agent's
        // connection to the same app can't be matched as well (Nango refuses an ambiguous session).
        connectionId = connections.filter((c) => c.owner === null).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.connectionId;
    }
    const { data } = await nango<{ data: { session_token: string; mcp_url: string } }>('POST', '/sessions', {
        tenant: sessionTenant(projectId, integration, connectionId),
        toolset: { [integration]: { allow: { tools: actions } } },
        // Pinned so they're callable directly by name; no search, and no raw API access.
        pinned_tools: { [integration]: actions },
        meta_tools: { nango_tool_search: false, nango_execute: false, nango_proxy: false },
        expires_in: SESSION_TTL,
    });
    const session = { mcpUrl: data.mcp_url, token: data.session_token, expiresAt: Date.now() + SESSION_REUSE_MS };
    sessionCache.set(key, session);
    if (sessionCache.size > 2_000) {
        const oldest = sessionCache.keys().next().value;
        if (oldest !== undefined) sessionCache.delete(oldest);
    }
    return session;
}

async function mcpCall<T>(mcpUrl: string, token: string, method: string, params: Record<string, unknown>): Promise<T> {
    const response = await safeOutboundFetch(mcpUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    if (!response.ok) throw new NangoError(`Nango session ${method} failed (${response.status})`, response.status);
    const json = text.trimStart().startsWith('{') ? text : text.split('\n').find((line) => line.startsWith('data:'))?.slice(5) ?? '{}';
    const body = JSON.parse(json) as { result?: T; error?: { message?: string } };
    if (body.error) throw new NangoError(body.error.message ?? `Nango session ${method} failed`, 502);
    return body.result as T;
}

/** Broad queries that together surface every tool of an app through search. */
const DISCOVERY_QUERIES = ['list', 'get', 'create', 'update', 'delete', 'search', 'send', 'add', 'find', 'read', 'write', 'manage', 'move', 'patch', 'watch', 'stop', 'import', 'export', 'settings', 'status', 'upload', 'reply', 'cancel', 'clear'];

/**
 * Every tool an app offers, with its input schema. Nango has no listing
 * endpoint, so names are found through the session's search (until the
 * count it reports is reached) and then listed in full by pinning them.
 */
export async function discoverIntegrationTools(projectId: string, integration: string, connectionId: string): Promise<NangoTool[]> {
    const { data } = await nango<{ data: { session_token: string; mcp_url: string; toolset: Record<string, { tools_searchable?: number; tools_pinned?: number }> } }>('POST', '/sessions', {
        tenant: sessionTenant(projectId, integration, connectionId),
        toolset: { [integration]: '*' },
        meta_tools: { nango_tool_search: true, nango_execute: false, nango_proxy: false },
        expires_in: '120s',
    });
    const expected = data.toolset[integration]?.tools_searchable ?? 0;
    if (expected === 0) return [];
    const names = new Set<string>();
    const search = async (query: string) => {
        const result = await mcpCall<{ content?: Array<{ text?: string }> }>(data.mcp_url, data.session_token, 'tools/call', { name: 'nango_tool_search', arguments: { query } }).catch(() => null);
        const text = result?.content?.find((part) => typeof part.text === 'string')?.text ?? '';
        // Matches and loosely related tools both carry `"integration"` and `"action"`.
        for (const m of text.matchAll(/"integration":\s*"([^"]+)",\s*"action":\s*"([^"]+)"/g)) {
            if (m[1] === integration) names.add(m[2]);
        }
    };
    // A few searches at a time, until the count Nango reported is reached.
    const queries = [integration.replace(/[-_]/g, ' '), ...DISCOVERY_QUERIES];
    for (let i = 0; i < queries.length && names.size < expected; i += 6) {
        await Promise.all(queries.slice(i, i + 6).map(search));
    }
    if (names.size === 0) return [];

    // Pin what was found to get every tool's full definition.
    const listing = await nango<{ data: { session_token: string; mcp_url: string } }>('POST', '/sessions', {
        tenant: sessionTenant(projectId, integration, connectionId),
        toolset: { [integration]: '*' },
        pinned_tools: { [integration]: [...names] },
        meta_tools: { nango_tool_search: false, nango_execute: false, nango_proxy: false },
        expires_in: '120s',
    });
    const tools: NangoTool[] = [];
    let cursor: string | undefined;
    do {
        const page = await mcpCall<{ tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown>; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }>; nextCursor?: string }>(
            listing.data.mcp_url, listing.data.session_token, 'tools/list', cursor ? { cursor } : {},
        );
        for (const tool of page.tools ?? []) {
            tools.push({
                name: tool.name,
                description: tool.description ?? '',
                inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
                readOnly: tool.annotations?.readOnlyHint === true,
                destructive: tool.annotations?.destructiveHint === true || /(^|__|-)(delete|remove|cancel|archive|clear)(-|_|$)/.test(tool.name),
            });
        }
        cursor = page.nextCursor;
    } while (cursor && tools.length < 500);
    return tools;
}

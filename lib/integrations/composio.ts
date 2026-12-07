/**
 * Composio: the integrations catalog agents connect apps from (2,000+ apps
 * and their tools), plus store sync's sign-in to Square and calls to its API.
 *
 * Kept behind this one module: the rest of Cencori talks of
 * "apps", "connections" and "tools", so changing provider touches only this.
 *
 * - An agent's connections belong to that agent alone: its Composio user id
 *   is `agent:<agentId>`, and every tool call checks the connection is that
 *   user's. Store sync's are the project's (`project:<projectId>`).
 * - Each app needs an auth config in our Composio account, made on first
 *   use: Composio's own sign-in where it has one (managed auth), otherwise
 *   the business types its key or token into our own form, and we make the
 *   connection with it (Composio's connect page is only the fallback).
 * - Apps whose provider we've registered an OAuth app of our own with (see
 *   ownOAuthApp) sign in through it: the provider's consent screen names
 *   Cencori, returns to our domain, and Composio's page is skipped.
 */

import { createHash } from 'node:crypto';
import { safeOutboundFetch } from '@/lib/security/outbound-url';

const COMPOSIO_API = 'https://backend.composio.dev/api/v3';
const REQUEST_TIMEOUT_MS = 20_000;

export class ComposioError extends Error {
    constructor(message: string, readonly status: number) {
        super(message);
    }
}

export function composioConfigured(): boolean {
    return !!process.env.COMPOSIO_API_KEY;
}

async function composio<T>(method: string, path: string, body?: unknown): Promise<T> {
    const key = process.env.COMPOSIO_API_KEY;
    if (!key) throw new ComposioError('Store connections aren\'t set up on this server (COMPOSIO_API_KEY).', 503);
    const response = await safeOutboundFetch(`${COMPOSIO_API}${path}`, {
        method,
        headers: { 'x-api-key': key, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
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
        const error = json as { message?: string; error?: { message?: string } } | null;
        throw new ComposioError(error?.error?.message ?? error?.message ?? `Composio request failed (${response.status})`, response.status);
    }
    return json as T;
}

const userOf = (projectId: string) => `project:${projectId}`;

// ── Our own OAuth apps ─────────────────────────────────────────────────────

/** Toolkits that share one OAuth app with the provider (one Google Cloud client covers Gmail, Calendar…). */
const OAUTH_PROVIDER_OF: Record<string, string> = {
    gmail: 'GOOGLE', googlecalendar: 'GOOGLE', googledrive: 'GOOGLE', googledocs: 'GOOGLE', googlesheets: 'GOOGLE',
    googleslides: 'GOOGLE', googlemeet: 'GOOGLE', googletasks: 'GOOGLE', googlecontacts: 'GOOGLE', youtube: 'GOOGLE',
    outlook: 'MICROSOFT', microsoft_teams: 'MICROSOFT', one_drive: 'MICROSOFT', sharepoint: 'MICROSOFT', excel: 'MICROSOFT',
};

/** The env prefix for a toolkit's own OAuth app: OAUTH_APP_GOOGLE_… for Gmail, OAUTH_APP_SLACK_… for Slack. */
export function ownOAuthEnvPrefix(toolkit: string): string {
    return `OAUTH_APP_${OAUTH_PROVIDER_OF[toolkit] ?? toolkit.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
}

/**
 * Our own OAuth app with the toolkit's provider, if one is set up: _CLIENT_ID
 * and _CLIENT_SECRET (and optional _SCOPES, comma-separated) under
 * ownOAuthEnvPrefix. Register https://cencori.com/api/integrations/oauth/callback
 * as its redirect URI.
 */
export function ownOAuthApp(toolkit: string): { clientId: string; clientSecret: string; scopes?: string } | null {
    const prefix = ownOAuthEnvPrefix(toolkit);
    const clientId = process.env[`${prefix}_CLIENT_ID`]?.trim();
    const clientSecret = process.env[`${prefix}_CLIENT_SECRET`]?.trim();
    if (!clientId || !clientSecret) return null;
    const scopes = process.env[`${prefix}_SCOPES`]?.trim();
    return { clientId, clientSecret, ...(scopes ? { scopes } : {}) };
}

/**
 * Where providers send people back after signing in through our own OAuth
 * apps; it forwards to Composio. Fixed, because it must match exactly what's
 * registered with each provider (OAUTH_APP_REDIRECT_URI overrides it).
 */
export function ownOAuthRedirectUri(): string {
    return process.env.OAUTH_APP_REDIRECT_URI?.trim() || 'https://cencori.com/api/integrations/oauth/callback';
}

/** Composio's OAuth callback; ours forwards the provider's answer here untouched. */
export const COMPOSIO_OAUTH_CALLBACK = 'https://backend.composio.dev/api/v3/toolkits/auth/callback';

/** Each app's auth config id, found or made once per server. */
const authConfigs = new Map<string, string>();

/**
 * The app's auth config: Composio's own sign-in when `scheme` is omitted
 * (managed auth), or one where the business enters its own credentials of
 * that kind (API_KEY, BEARER_TOKEN…) on Composio's connect page.
 */
async function authConfigFor(toolkit: string, scheme?: string): Promise<string> {
    const own = !scheme || scheme === 'OAUTH2' ? ownOAuthApp(toolkit) : null;
    if (own) return ownOAuthConfigFor(toolkit, own);
    const cacheKey = `${toolkit}|${scheme ?? 'managed'}`;
    const cached = authConfigs.get(cacheKey);
    if (cached) return cached;
    const { items } = await composio<{ items?: Array<{ id: string; toolkit?: { slug?: string }; status?: string; auth_scheme?: string; is_composio_managed?: boolean }> }>('GET', `/auth_configs?toolkit_slug=${encodeURIComponent(toolkit)}&limit=100`);
    const found = (items ?? []).find((item) => item.toolkit?.slug === toolkit && item.status !== 'DISABLED'
        && (scheme ? !item.is_composio_managed && item.auth_scheme === scheme : item.is_composio_managed !== false));
    let id = found?.id;
    if (!id) {
        const created = await composio<{ auth_config?: { id?: string } }>('POST', '/auth_configs', {
            toolkit: { slug: toolkit },
            auth_config: scheme
                ? { type: 'use_custom_auth', authScheme: scheme, name: `Cencori · ${toolkit}`, credentials: {} }
                : { type: 'use_composio_managed_auth', name: `Cencori · ${toolkit}` },
        });
        id = created.auth_config?.id;
    }
    if (!id) throw new ComposioError(`Couldn't set up ${toolkit} sign-in.`, 502);
    authConfigs.set(cacheKey, id);
    return id;
}

/**
 * The auth config for our own OAuth app with the toolkit's provider. Named
 * after a fingerprint of the credentials, so rotating the secret makes a new
 * config (new sign-ins use it; existing connections keep theirs).
 */
async function ownOAuthConfigFor(toolkit: string, own: { clientId: string; clientSecret: string; scopes?: string }): Promise<string> {
    const fingerprint = createHash('sha256').update(`${own.clientId}\n${own.clientSecret}\n${own.scopes ?? ''}\n${ownOAuthRedirectUri()}`).digest('hex').slice(0, 10);
    const name = `Cencori OAuth · ${toolkit} · ${fingerprint}`;
    const cached = authConfigs.get(name);
    if (cached) return cached;
    const { items } = await composio<{ items?: Array<{ id: string; name?: string; status?: string; toolkit?: { slug?: string } }> }>('GET', `/auth_configs?toolkit_slug=${encodeURIComponent(toolkit)}&limit=100`);
    let id = (items ?? []).find((item) => item.name === name && item.toolkit?.slug === toolkit && item.status !== 'DISABLED')?.id;
    if (!id) {
        const created = await composio<{ auth_config?: { id?: string } }>('POST', '/auth_configs', {
            toolkit: { slug: toolkit },
            auth_config: {
                type: 'use_custom_auth',
                authScheme: 'OAUTH2',
                name,
                credentials: {
                    client_id: own.clientId,
                    client_secret: own.clientSecret,
                    oauth_redirect_uri: ownOAuthRedirectUri(),
                    ...(own.scopes ? { scopes: own.scopes } : {}),
                },
            },
        });
        id = created.auth_config?.id;
    }
    if (!id) throw new ComposioError(`Couldn't set up ${toolkit} sign-in.`, 502);
    authConfigs.set(name, id);
    return id;
}

/**
 * Start connecting an app for `userId`. With our own OAuth app the link goes
 * straight to the provider's sign-in (Composio's page is skipped); otherwise
 * it's Composio's connect page, branded as Cencori.
 */
async function startConnection(toolkit: string, scheme: string | undefined, userId: string, callbackUrl: string): Promise<{ url: string; connectionId: string }> {
    const authConfigId = await authConfigFor(toolkit, scheme);
    if ((!scheme || scheme === 'OAUTH2') && ownOAuthApp(toolkit)) {
        const started = await composio<{ id?: string; redirect_url?: string | null }>('POST', '/connected_accounts', {
            auth_config: { id: authConfigId },
            connection: { user_id: userId, callback_url: callbackUrl },
        });
        if (!started.redirect_url || !started.id) throw new ComposioError('Couldn\'t start signing in.', 502);
        return { url: started.redirect_url, connectionId: started.id };
    }
    const link = await composio<{ redirect_url?: string; connected_account_id?: string }>('POST', '/connected_accounts/link', {
        auth_config_id: authConfigId,
        user_id: userId,
        callback_url: callbackUrl,
    });
    if (!link.redirect_url || !link.connected_account_id) throw new ComposioError('Couldn\'t start signing in.', 502);
    return { url: link.redirect_url, connectionId: link.connected_account_id };
}

/** A sign-in link for one app; the connection it makes belongs to this project. Comes back to `callbackUrl`. */
export async function createComposioLink(projectId: string, toolkit: string, callbackUrl: string): Promise<{ url: string; connectionId: string }> {
    return startConnection(toolkit, undefined, userOf(projectId), callbackUrl);
}

export interface ComposioConnection {
    connectionId: string;
    toolkit: string;
    /** ACTIVE once signed in; INITIALIZING while the sign-in is open; others mean sign in again. */
    status: string;
    createdAt: string;
}

/** The project's app connections, newest first. */
export async function listComposioConnections(projectId: string): Promise<ComposioConnection[]> {
    const user = userOf(projectId);
    const { items } = await composio<{ items?: Array<{ id: string; status?: string; user_id?: string; created_at?: string; toolkit?: { slug?: string } }> }>('GET', `/connected_accounts?user_ids=${encodeURIComponent(user)}&limit=100`);
    return (items ?? [])
        // Filtered by Composio already; checked again so another project's connection can't show.
        .filter((item) => item.user_id === user)
        .map((item) => ({ connectionId: item.id, toolkit: item.toolkit?.slug ?? '', status: item.status ?? '', createdAt: item.created_at ?? '' }))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** The project's signed-in connection to one app, if any. */
export async function activeComposioConnection(projectId: string, toolkit: string): Promise<ComposioConnection | null> {
    return (await listComposioConnections(projectId)).find((item) => item.toolkit === toolkit && item.status === 'ACTIVE') ?? null;
}

export async function deleteComposioConnection(connectionId: string): Promise<void> {
    await composio('DELETE', `/connected_accounts/${encodeURIComponent(connectionId)}`);
}

/**
 * A call to a connected app's own API through Composio, which adds the
 * business's credentials. `endpoint` is the app's path, e.g. `/v2/catalog/list`.
 */
export async function composioProxy<T>(projectId: string, connectionId: string, method: 'GET' | 'POST', endpoint: string, body?: unknown): Promise<T> {
    const result = await composio<{ data?: T; status?: number; error?: string | null }>('POST', '/tools/execute/proxy', {
        // Our Composio project requires the owner with the connection (a second check it's this business's).
        user_id: userOf(projectId),
        connected_account_id: connectionId,
        endpoint,
        method,
        ...(body ? { body } : {}),
    });
    if (result.status && result.status >= 400) throw new ComposioError(result.error || `The store didn't answer (${result.status})`, result.status);
    return result.data as T;
}


// ── Agents' apps ──────────────────────────────────────────────────────────

/** How a business connects an app: Composio's sign-in, its own key or token, or nothing at all. */
export type ComposioAuth = 'managed' | 'key' | 'none';

export interface ComposioApp {
    /** Composio's toolkit slug, e.g. `googlecalendar`. */
    id: string;
    name: string;
    logo: string | null;
    description: string;
    categories: string[];
    tools: number;
    auth: ComposioAuth;
    /**
     * The auth config to make, when it isn't Composio's own sign-in: the kind
     * of credential a `key` app asks for, DCR_OAUTH for a `managed` app
     * whose server registers us itself (most MCP-based apps), or OAUTH2 for
     * one signed in through our own OAuth app with its provider.
     */
    scheme?: string;
}

/** Credentials a business can paste, most common first. */
const KEY_SCHEMES = ['API_KEY', 'BEARER_TOKEN', 'BASIC', 'BASIC_WITH_JWT', 'GOOGLE_SERVICE_ACCOUNT', 'NO_AUTH'];
const OAUTH_SCHEMES = new Set(['OAUTH2', 'OAUTH1', 'S2S_OAUTH2', 'DCR_OAUTH']);

type RawToolkit = {
    slug: string; name: string; no_auth?: boolean; is_local_toolkit?: boolean;
    auth_schemes?: string[]; composio_managed_auth_schemes?: string[];
    meta?: { tools_count?: number; logo?: string; description?: string; categories?: Array<{ name?: string } | string> };
};

/** How an app is connected, or null when it needs an OAuth app of our own that isn't set up. */
export function appAuth(toolkit: Pick<RawToolkit, 'no_auth' | 'auth_schemes' | 'composio_managed_auth_schemes'> & { slug?: string }): { auth: ComposioAuth; scheme?: string } | null {
    if (toolkit.no_auth) return { auth: 'none' };
    // Our own OAuth app with its provider comes first: the consent screen then names Cencori.
    if (toolkit.slug && (toolkit.auth_schemes ?? []).includes('OAUTH2') && ownOAuthApp(toolkit.slug)) return { auth: 'managed', scheme: 'OAUTH2' };
    if ((toolkit.composio_managed_auth_schemes ?? []).length > 0) return { auth: 'managed' };
    // Dynamic client registration: the app's server registers our sign-in itself, no OAuth app of ours needed.
    if ((toolkit.auth_schemes ?? []).includes('DCR_OAUTH')) return { auth: 'managed', scheme: 'DCR_OAUTH' };
    const schemes = (toolkit.auth_schemes ?? []).filter((scheme) => !OAUTH_SCHEMES.has(scheme));
    if (schemes.length === 0) return null;
    const scheme = KEY_SCHEMES.find((known) => schemes.includes(known)) ?? schemes[0];
    return scheme === 'NO_AUTH' ? { auth: 'none' } : { auth: 'key', scheme };
}

const APPS_CACHE_KEY = 'composio:apps:v3';
const APPS_TTL_SECONDS = 6 * 3600;
let appsMemory: { value: ComposioApp[]; expiresAt: number } | null = null;

/**
 * Every app an agent can connect today: Composio's catalog, less apps whose
 * sign-in needs an OAuth app of our own (not set up yet) and apps without
 * tools. Cached for hours: it changes when Composio adds apps.
 */
export async function listComposioApps(): Promise<ComposioApp[]> {
    if (appsMemory && appsMemory.expiresAt > Date.now()) return appsMemory.value;
    const { cacheGet, cacheSet } = await import('@/lib/integrations/shared-cache');
    const shared = await cacheGet<ComposioApp[]>(APPS_CACHE_KEY);
    if (shared && shared.length > 0) {
        appsMemory = { value: shared, expiresAt: Date.now() + 10 * 60_000 };
        return shared;
    }
    const raw: RawToolkit[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
        const result: { items?: RawToolkit[]; next_cursor?: string | null } = await composio('GET', `/toolkits?limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
        raw.push(...(result.items ?? []));
        cursor = result.next_cursor ?? null;
        if (!cursor) break;
    }
    const apps = raw.flatMap((toolkit): ComposioApp[] => {
        const tools = toolkit.meta?.tools_count ?? 0;
        const how = appAuth(toolkit);
        if (toolkit.is_local_toolkit || tools === 0 || !how) return [];
        return [{
            id: toolkit.slug,
            name: toolkit.name,
            logo: toolkit.meta?.logo ?? null,
            description: (toolkit.meta?.description ?? '').slice(0, 120),
            categories: (toolkit.meta?.categories ?? []).map((category) => (typeof category === 'string' ? category : category.name ?? '')).filter(Boolean).slice(0, 4),
            tools,
            ...how,
        }];
    });
    appsMemory = { value: apps, expiresAt: Date.now() + 10 * 60_000 };
    await cacheSet(APPS_CACHE_KEY, apps, APPS_TTL_SECONDS);
    return apps;
}

export async function findComposioApp(id: string): Promise<ComposioApp | null> {
    return (await listComposioApps()).find((app) => app.id === id) ?? null;
}

const agentUser = (agentId: string) => `agent:${agentId}`;

/** A connect link for one app, for this agent alone. Comes back to `callbackUrl` when done. */
export async function createAgentAppLink(agentId: string, app: ComposioApp, callbackUrl: string): Promise<{ url: string; connectionId: string }> {
    if (app.auth === 'none') throw new ComposioError(`${app.name} doesn't need connecting.`, 400);
    return startConnection(app.id, app.scheme, agentUser(agentId), callbackUrl);
}

/** One thing a key app asks for to connect: its key or token, and any account id that goes with it. */
export interface AppKeyField {
    name: string;
    label: string;
    description: string;
    /** A key or token: typed into a password field, never shown back. */
    secret: boolean;
    required: boolean;
    placeholder?: string;
}

type RawKeyField = { name?: string; displayName?: string; description?: string; required?: boolean; is_secret?: boolean; user_visible?: boolean; default?: unknown };

const keyFieldsMemory = new Map<string, { value: AppKeyField[]; expiresAt: number }>();

/** What a key app asks for to connect, from Composio's description of the app. Empty when it isn't a key app. */
export async function appKeyFields(app: ComposioApp): Promise<AppKeyField[]> {
    if (app.auth !== 'key' || !app.scheme) return [];
    const cacheKey = `${app.id}|${app.scheme}`;
    const cached = keyFieldsMemory.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const toolkit = await composio<{ auth_config_details?: Array<{ mode?: string; fields?: { connected_account_initiation?: { required?: RawKeyField[]; optional?: RawKeyField[] } } }> }>(
        'GET', `/toolkits/${encodeURIComponent(app.id)}`,
    );
    const asked = toolkit.auth_config_details?.find((detail) => detail.mode === app.scheme)?.fields?.connected_account_initiation;
    const fields = [
        ...(asked?.required ?? []).map((field) => ({ field, required: true })),
        ...(asked?.optional ?? []).map((field) => ({ field, required: false })),
    ]
        .filter(({ field }) => typeof field.name === 'string' && field.name && field.user_visible !== false)
        .map(({ field, required }): AppKeyField => ({
            name: field.name!,
            label: (field.displayName || field.name!).slice(0, 80),
            description: (field.description ?? '').slice(0, 400),
            secret: !!field.is_secret,
            required,
            ...(!field.is_secret && typeof field.default === 'string' && field.default ? { placeholder: field.default.slice(0, 200) } : {}),
        }));
    keyFieldsMemory.set(cacheKey, { value: fields, expiresAt: Date.now() + 10 * 60_000 });
    if (keyFieldsMemory.size > 500) keyFieldsMemory.delete(keyFieldsMemory.keys().next().value!);
    return fields;
}

/**
 * Connect a key app for this agent alone with what the business typed into
 * our form. The values go straight to Composio, which keeps them encrypted;
 * Cencori doesn't store or log them. Composio doesn't check a key works
 * until a tool runs, so a wrong one shows up as the app's first failed call.
 */
export async function connectAgentAppWithKey(agentId: string, app: ComposioApp, values: Record<string, unknown>): Promise<{ connectionId: string }> {
    if (app.auth !== 'key' || !app.scheme) throw new ComposioError(`${app.name} connects by signing in.`, 400);
    const fields = await appKeyFields(app);
    if (fields.length === 0) throw new ComposioError(`${app.name} can't be connected here yet.`, 422);
    const val: Record<string, string> = {};
    for (const field of fields) {
        const raw = values[field.name];
        const value = typeof raw === 'string' ? raw.trim() : '';
        if (value.length > 8_000) throw new ComposioError(`${field.label} is too long.`, 400);
        if (!value) {
            if (field.required) throw new ComposioError(`Enter the ${field.label}.`, 400);
            continue;
        }
        val[field.name] = value;
    }
    const created = await composio<{ id?: string }>('POST', '/connected_accounts', {
        auth_config: { id: await authConfigFor(app.id, app.scheme) },
        connection: { user_id: agentUser(agentId), state: { authScheme: app.scheme, val: { status: 'ACTIVE', ...val } } },
    });
    if (!created.id) throw new ComposioError(`Couldn't connect ${app.name}.`, 502);
    return { connectionId: created.id };
}

/** The agent's app connections, newest first. Only ever this agent's. */
export async function listAgentAppConnections(agentId: string, ids?: string[]): Promise<ComposioConnection[]> {
    const user = agentUser(agentId);
    const params = new URLSearchParams({ limit: '200' });
    params.append('user_ids', user);
    for (const id of ids ?? []) params.append('connected_account_ids', id);
    const { items } = await composio<{ items?: Array<{ id: string; status?: string; user_id?: string; created_at?: string; toolkit?: { slug?: string } }> }>('GET', `/connected_accounts?${params}`);
    return (items ?? [])
        // Composio filters by user; a user id it does return must still be this agent's.
        .filter((item) => !item.user_id || item.user_id === user)
        .map((item) => ({ connectionId: item.id, toolkit: item.toolkit?.slug ?? '', status: item.status ?? '', createdAt: item.created_at ?? '' }))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Every connection the agent made, removed (the agent was deleted). */
export async function deleteAgentAppConnections(agentId: string): Promise<void> {
    const connections = await listAgentAppConnections(agentId);
    await Promise.all(connections.map((connection) => deleteComposioConnection(connection.connectionId).catch(() => undefined)));
}

export interface ComposioTool {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    readOnly: boolean;
    destructive: boolean;
    /** Composio marks an app's most-used tools; a first add switches these on. */
    important: boolean;
}

const toolsMemory = new Map<string, { value: { tools: ComposioTool[]; version: string | null }; expiresAt: number }>();

/** An app's tools with their input schemas, and the toolkit version they're from (calls pin it). Cached ten minutes. */
export async function listComposioTools(toolkit: string): Promise<{ tools: ComposioTool[]; version: string | null }> {
    const cached = toolsMemory.get(toolkit);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const value = await fetchComposioTools(toolkit);
    toolsMemory.set(toolkit, { value, expiresAt: Date.now() + 10 * 60_000 });
    if (toolsMemory.size > 500) toolsMemory.delete(toolsMemory.keys().next().value!);
    return value;
}

async function fetchComposioTools(toolkit: string): Promise<{ tools: ComposioTool[]; version: string | null }> {
    const tools: ComposioTool[] = [];
    let version: string | null = null;
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
        const result: { items?: Array<{ slug: string; description?: string; input_parameters?: Record<string, unknown>; tags?: string[]; version?: string; is_deprecated?: boolean }>; next_cursor?: string | null } = await composio(
            'GET', `/tools?toolkit_slug=${encodeURIComponent(toolkit)}&toolkit_versions=latest&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        );
        for (const tool of result.items ?? []) {
            if (tool.is_deprecated) continue;
            const tags = tool.tags ?? [];
            version ??= tool.version ?? null;
            tools.push({
                name: tool.slug,
                description: (tool.description ?? '').slice(0, 1000),
                inputSchema: tool.input_parameters && typeof tool.input_parameters === 'object' ? tool.input_parameters : { type: 'object', properties: {} },
                readOnly: tags.includes('readOnlyHint'),
                destructive: tags.includes('destructiveHint') || /_(DELETE|REMOVE|CANCEL|ARCHIVE|CLEAR|PURGE)(_|$)/.test(tool.slug),
                important: tags.includes('important'),
            });
        }
        cursor = result.next_cursor ?? null;
        if (!cursor) break;
    }
    return { tools, version };
}

/** Connections already checked as the agent's, for a few minutes (a turn makes several calls). */
const ownership = new Map<string, number>();
const OWNERSHIP_TTL_MS = 5 * 60_000;

/**
 * Run one of an app's tools as the agent. The connection must be this
 * agent's own and for this app; anything else is refused before Composio
 * runs the tool. Apps that need no sign-in run with no connection.
 */
export async function executeAgentAppTool(opts: {
    agentId: string;
    toolkit: string;
    connectionId?: string | null;
    tool: string;
    version?: string | null;
    args: Record<string, unknown>;
}): Promise<{ ok: boolean; data: unknown; error: string | null }> {
    if (opts.connectionId) {
        const key = `${opts.agentId}|${opts.toolkit}|${opts.connectionId}`;
        if (!((ownership.get(key) ?? 0) > Date.now())) {
            const [own] = await listAgentAppConnections(opts.agentId, [opts.connectionId]);
            if (!own || own.connectionId !== opts.connectionId || own.toolkit !== opts.toolkit) throw new ComposioError('signed_out', 403);
            if (own.status !== 'ACTIVE') throw new ComposioError('signed_out', 401);
            ownership.set(key, Date.now() + OWNERSHIP_TTL_MS);
            if (ownership.size > 5_000) ownership.delete(ownership.keys().next().value!);
        }
    }
    const result = await composio<{ data?: unknown; error?: string | null; successful?: boolean }>('POST', `/tools/execute/${encodeURIComponent(opts.tool)}`, {
        user_id: agentUser(opts.agentId),
        ...(opts.connectionId ? { connected_account_id: opts.connectionId } : {}),
        arguments: opts.args,
        version: opts.version || 'latest',
    });
    return { ok: result.successful !== false && !result.error, data: result.data ?? null, error: result.error ?? null };
}


// ── The connectors API's managed connections (/v1/connections) ────────────

/**
 * Who a /v1 connection belongs to: the whole project, one of its tenants, or one end user (of a
 * tenant, or of the project). Each owner is a Composio user of its own, so a tool call can only
 * ever reach the accounts that owner connected.
 */
export interface ConnectionOwner {
    projectId: string;
    tenantId?: string | null;
    externalUserId?: string | null;
}

/** The owner's Composio user id. Stable: it is how an owner's accounts are found again. */
export function ownerUser(owner: ConnectionOwner): string {
    const parts = [`conn:${owner.projectId}`];
    if (owner.tenantId) parts.push(`t:${owner.tenantId}`);
    if (owner.externalUserId) parts.push(`u:${owner.externalUserId}`);
    return parts.join('|');
}

/** A sign-in link for one app, for this owner alone. Comes back to `callbackUrl` when done. */
export async function createOwnerAppLink(owner: ConnectionOwner, app: ComposioApp, callbackUrl: string): Promise<{ url: string; accountId: string }> {
    if (app.auth === 'none') throw new ComposioError(`${app.name} doesn't need connecting.`, 400);
    const link = await composio<{ redirect_url?: string; connected_account_id?: string }>('POST', '/connected_accounts/link', {
        auth_config_id: await authConfigFor(app.id, app.scheme),
        user_id: ownerUser(owner),
        callback_url: callbackUrl,
    });
    if (!link.redirect_url || !link.connected_account_id) throw new ComposioError('Couldn\'t start connecting.', 502);
    return { url: link.redirect_url, accountId: link.connected_account_id };
}

/** One connected account, if it is this owner's; null when it is gone or someone else's. */
export async function ownerAccount(owner: ConnectionOwner, accountId: string): Promise<ComposioConnection | null> {
    const user = ownerUser(owner);
    let item: { id?: string; status?: string; user_id?: string; created_at?: string; toolkit?: { slug?: string } };
    try {
        item = await composio('GET', `/connected_accounts/${encodeURIComponent(accountId)}`);
    } catch (error) {
        if (error instanceof ComposioError && error.status === 404) return null;
        throw error;
    }
    if (!item?.id || item.user_id !== user) return null;
    return { connectionId: item.id, toolkit: item.toolkit?.slug ?? '', status: item.status ?? '', createdAt: item.created_at ?? '' };
}

/** Where an owner's account stands, in the connectors API's terms. */
export function connectionStatusOf(account: ComposioConnection | null): 'pending' | 'active' | 'expired' | 'revoked' | 'error' {
    if (!account) return 'revoked';
    switch (account.status) {
        case 'ACTIVE': return 'active';
        case 'INITIALIZING':
        case 'INITIATED': return 'pending';
        case 'EXPIRED': return 'expired';
        case 'INACTIVE': return 'revoked';
        default: return 'error';
    }
}

/**
 * Run one of an app's tools on an owner's account. The account must be this owner's and for this
 * app; anything else is refused before Composio runs the tool. Apps that need no sign-in run
 * without an account.
 */
export async function executeOwnerTool(opts: {
    owner: ConnectionOwner;
    toolkit: string;
    accountId?: string | null;
    tool: string;
    version?: string | null;
    args: Record<string, unknown>;
}): Promise<{ ok: boolean; data: unknown; error: string | null }> {
    if (opts.accountId) {
        const key = `${ownerUser(opts.owner)}|${opts.toolkit}|${opts.accountId}`;
        if (!((ownership.get(key) ?? 0) > Date.now())) {
            const account = await ownerAccount(opts.owner, opts.accountId);
            if (!account || account.toolkit !== opts.toolkit) throw new ComposioError('signed_out', 403);
            if (account.status !== 'ACTIVE') throw new ComposioError('signed_out', 401);
            ownership.set(key, Date.now() + OWNERSHIP_TTL_MS);
            if (ownership.size > 5_000) ownership.delete(ownership.keys().next().value!);
        }
    }
    const result = await composio<{ data?: unknown; error?: string | null; successful?: boolean }>('POST', `/tools/execute/${encodeURIComponent(opts.tool)}`, {
        user_id: ownerUser(opts.owner),
        ...(opts.accountId ? { connected_account_id: opts.accountId } : {}),
        arguments: opts.args,
        version: opts.version || 'latest',
    });
    return { ok: result.successful !== false && !result.error, data: result.data ?? null, error: result.error ?? null };
}

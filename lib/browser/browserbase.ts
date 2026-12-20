/**
 * Browserbase (hosted Chromium) over its REST API. Agents' browsers run there,
 * not in our containers: sign-ins kept between runs (contexts), captcha
 * solving, residential proxies. https://docs.browserbase.com
 *
 * BROWSERBASE_API_KEY is required; BROWSERBASE_PROJECT_ID is optional (the key
 * implies its project). BROWSERBASE_PROXIES=false turns the proxy off (it
 * needs a paid Browserbase plan).
 */

const BASE_URL = 'https://api.browserbase.com/v1';
const REQUEST_TIMEOUT_MS = 20_000;

export class BrowserbaseError extends Error {
    constructor(public status: number, message: string) {
        super(message);
    }
}

export function browserbaseConfigured(): boolean {
    return Boolean(process.env.BROWSERBASE_API_KEY?.trim());
}

async function call<T>(path: string, init: { method: 'GET' | 'POST' | 'DELETE'; body?: unknown } = { method: 'GET' }): Promise<T> {
    const apiKey = process.env.BROWSERBASE_API_KEY?.trim();
    if (!apiKey) throw new BrowserbaseError(503, 'The browser is not set up on this server (BROWSERBASE_API_KEY).');
    const res = await fetch(`${BASE_URL}${path}`, {
        method: init.method,
        headers: { 'X-BB-API-Key': apiKey, ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await res.text();
    if (!res.ok) {
        let message = text.slice(0, 300);
        try { message = (JSON.parse(text) as { message?: string; error?: string }).message ?? (JSON.parse(text) as { error?: string }).error ?? message; } catch { /* plain text */ }
        throw new BrowserbaseError(res.status, `Browserbase ${init.method} ${path.split('?')[0]}: ${res.status} ${message}`);
    }
    return (text ? JSON.parse(text) : {}) as T;
}

function projectId(): string | undefined {
    return process.env.BROWSERBASE_PROJECT_ID?.trim() || undefined;
}

/** A context holds one person's cookies and storage, so their sign-ins last between sessions. */
export async function createContext(): Promise<{ id: string }> {
    const body: Record<string, unknown> = {};
    if (projectId()) body.projectId = projectId();
    return call<{ id: string }>('/contexts', { method: 'POST', body });
}

export async function deleteContext(contextId: string): Promise<void> {
    await call(`/contexts/${encodeURIComponent(contextId)}`, { method: 'DELETE' });
}

export interface BrowserbaseSession {
    id: string;
    connectUrl?: string;
    status: 'PENDING' | 'RUNNING' | 'ERROR' | 'TIMED_OUT' | 'COMPLETED';
    startedAt?: string | null;
    endedAt?: string | null;
    expiresAt?: string | null;
    proxyBytes?: number | null;
}

/**
 * Until when proxies are skipped: Browserbase answered 402 (its free plan has
 * none). Rechecked hourly, so upgrading the plan turns them back on by itself.
 */
let proxiesRefusedUntil = 0;
const PROXY_RECHECK_MS = 60 * 60_000;

export async function createSession(opts: {
    contextId?: string | null;
    timeoutSeconds: number;
    metadata?: Record<string, string>;
}): Promise<BrowserbaseSession & { connectUrl: string }> {
    const proxies = process.env.BROWSERBASE_PROXIES?.trim().toLowerCase() !== 'false' && Date.now() >= proxiesRefusedUntil;
    const body: Record<string, unknown> = {
        // Kept open between tool calls: each call connects, acts and disconnects.
        keepAlive: true,
        timeout: Math.min(Math.max(Math.round(opts.timeoutSeconds), 60), 21_600),
        browserSettings: {
            solveCaptchas: true,
            blockAds: true,
            viewport: { width: 1280, height: 900 },
            ...(opts.contextId ? { context: { id: opts.contextId, persist: true } } : {}),
        },
        ...(proxies ? { proxies: true } : {}),
        ...(opts.metadata ? { userMetadata: opts.metadata } : {}),
    };
    if (projectId()) body.projectId = projectId();
    try {
        return await call<BrowserbaseSession & { connectUrl: string }>('/sessions', { method: 'POST', body });
    } catch (error) {
        // The plan has no proxies: browse without them rather than not at all.
        if (!proxies || !(error instanceof BrowserbaseError) || error.status !== 402 || !/prox/i.test(error.message)) throw error;
        console.warn('[browserbase] Proxies refused by the plan; opening browsers without them for the next hour.');
        proxiesRefusedUntil = Date.now() + PROXY_RECHECK_MS;
        delete body.proxies;
        return call<BrowserbaseSession & { connectUrl: string }>('/sessions', { method: 'POST', body });
    }
}

export async function getSession(sessionId: string): Promise<BrowserbaseSession> {
    return call<BrowserbaseSession>(`/sessions/${encodeURIComponent(sessionId)}`);
}

/** End a keep-alive session now; a context it uses is saved as it closes. */
export async function releaseSession(sessionId: string): Promise<BrowserbaseSession> {
    const body: Record<string, unknown> = { status: 'REQUEST_RELEASE' };
    if (projectId()) body.projectId = projectId();
    return call<BrowserbaseSession>(`/sessions/${encodeURIComponent(sessionId)}`, { method: 'POST', body });
}

/** A URL to watch the session live (an iframe-able view), for debugging and the console. */
export async function liveViewUrl(sessionId: string): Promise<string | null> {
    const res = await call<{ debuggerFullscreenUrl?: string }>(`/sessions/${encodeURIComponent(sessionId)}/debug`);
    return res.debuggerFullscreenUrl ?? null;
}

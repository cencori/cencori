import type { CencoriConfig } from '../types';

export interface EmbeddedRequestOptions { signal?: AbortSignal }

export class CencoriEmbeddedApiError extends Error {
    readonly name = 'CencoriEmbeddedApiError';

    constructor(
        message: string,
        readonly status: number,
        readonly code: string | null,
        readonly requestId: string | null,
        readonly type: string | null,
        readonly param: string | null,
        readonly retryAfterSeconds: number | null = null,
        /** Individual failures when the API rejects something for several reasons (e.g. version validation). */
        readonly errors: string[] = [],
    ) {
        super(`Cencori API error: ${message}`);
    }
}

const HTTP_DATE_PATTERNS = [
    // IMF-fixdate, e.g. Sun, 06 Nov 1994 08:49:37 GMT (what toUTCString emits)
    /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/,
    // RFC 850, e.g. Sunday, 06-Nov-94 08:49:37 GMT
    /^[A-Za-z]+, \d{2}-[A-Za-z]{3}-\d{2} \d{2}:\d{2}:\d{2} GMT$/,
    // asctime, e.g. Sun Nov  6 08:49:37 1994
    /^[A-Za-z]{3} [A-Za-z]{3} ( \d|\d{2}) \d{2}:\d{2}:\d{2} \d{4}$/,
];

export function parseRetryAfterSeconds(value: string | null | undefined, nowMs: number = Date.now()): number | null {
    if (!value) return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    // Strict delay-seconds per RFC 9110 §10.2.3: non-negative integer only.
    // parseInt would accept "60garbage" or "0x3C" — reject those explicitly.
    // Date.parse is also too lenient ("2.5" parses as a 2001 date), so
    // HTTP-dates are allow-listed by format before parsing.
    if (/^[0-9]+$/.test(trimmed)) {
        const seconds = Number.parseInt(trimmed, 10);
        return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
    }
    if (!HTTP_DATE_PATTERNS.some((pattern) => pattern.test(trimmed))) return null;
    const timestamp = Date.parse(trimmed);
    if (!Number.isFinite(timestamp)) return null;
    return Math.max(0, Math.ceil((timestamp - nowMs) / 1000));
}

async function request<T>(config: Required<CencoriConfig>, method: string, path: string, body?: unknown, extraHeaders?: Record<string, string>, options?: EmbeddedRequestOptions): Promise<T> {
    // FormData sets its own multipart Content-Type (with the boundary).
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    const response = await fetch(`${config.baseUrl}${path}`, {
        method,
        signal: options?.signal,
        headers: {
            'Cencori-Api-Key': config.apiKey,
            ...(isForm ? {} : { 'Content-Type': 'application/json' }),
            ...config.headers,
            ...extraHeaders,
        },
        body: isForm ? (body as FormData) : body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
        const errorData = await response.json().catch(() => ({ error: 'Unknown error' })) as {
            error?: { message?: string; code?: string; request_id?: string; type?: string; param?: string; retry_after_ms?: unknown; retry_after?: unknown; retry_after_seconds?: unknown } | string;
            code?: unknown; message?: unknown;
            request_id?: unknown; requestId?: unknown;
            type?: unknown; param?: unknown;
            retry_after_ms?: unknown; retry_after?: unknown; retry_after_seconds?: unknown;
            errors?: unknown;
        };
        const errorList = Array.isArray(errorData.errors)
            ? errorData.errors.filter((e): e is string => typeof e === 'string')
            : [];
        const message =
            typeof errorData.error === 'string'
                ? errorData.error
                : errorData.error?.message
                    ?? (typeof errorData.message === 'string' ? errorData.message : null)
                    ?? (errorList.length > 0 ? errorList.join('; ') : null)
                    // HTTP/2 responses have an empty statusText; never throw a blank message.
                    ?? (response.statusText || `Request failed with status ${response.status}`);
        const details = typeof errorData.error === 'object' ? errorData.error : null;
        const topCode = typeof errorData.code === 'string' ? errorData.code : null;
        const topRequestId =
            typeof errorData.request_id === 'string'
                ? errorData.request_id
                : typeof errorData.requestId === 'string'
                    ? errorData.requestId
                    : null;
        const topType = typeof errorData.type === 'string' ? errorData.type : null;
        const topParam = typeof errorData.param === 'string' ? errorData.param : null;
        // Prefer the standards-compliant Retry-After response header; fall back
        // to versioned body hints (retry_after_ms / retry_after_seconds) so
        // callers can back off precisely without parsing raw responses.
        let retryAfterSeconds = parseRetryAfterSeconds(response.headers.get('Retry-After') ?? response.headers.get('retry-after'));
        if (retryAfterSeconds == null) {
            // Body hints are unit-explicit: *_seconds / retry_after are seconds,
            // *_ms is milliseconds. Never guess by magnitude (e.g. 3600s).
            const secHint =
                details?.retry_after_seconds ??
                (errorData as { retry_after_seconds?: unknown }).retry_after_seconds ??
                details?.retry_after ??
                (errorData as { retry_after?: unknown }).retry_after;
            if (typeof secHint === 'number' && Number.isFinite(secHint) && secHint >= 0) {
                retryAfterSeconds = Math.ceil(secHint);
            } else {
                const msHint = details?.retry_after_ms ?? (errorData as { retry_after_ms?: unknown }).retry_after_ms;
                if (typeof msHint === 'number' && Number.isFinite(msHint) && msHint >= 0) {
                    retryAfterSeconds = Math.ceil(msHint / 1000);
                }
            }
        }
        throw new CencoriEmbeddedApiError(message, response.status, details?.code ?? topCode, details?.request_id ?? topRequestId ?? response.headers.get('X-Request-Id'), details?.type ?? topType, details?.param ?? topParam, retryAfterSeconds, errorList);
    }
    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
}

function qs(params: Record<string, string | number | boolean | undefined>): string {
    const search = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v !== undefined) search.set(k, String(v));
    }
    const s = search.toString();
    return s ? `?${s}` : '';
}

// ── Tenants ──────────────────────────────────────────────

export interface Tenant {
    id: string;
    external_id: string;
    name: string;
    status: string;
    region: string | null;
    metadata: Record<string, unknown>;
    created_at: string;
    updated_at: string;
}

export class TenantsNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    create(params: { external_id: string; name: string; region?: string; metadata?: Record<string, unknown> }, idempotencyKey?: string): Promise<Tenant> {
        return request<Tenant>(this.config, 'POST', '/v1/tenants', params, idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined);
    }
    list(params?: { limit?: number; cursor?: string; status?: string }): Promise<{ data: Tenant[]; next_cursor: string | null }> {
        return request(this.config, 'GET', `/v1/tenants${qs({ limit: params?.limit, cursor: params?.cursor, status: params?.status })}`);
    }
    get(tenantId: string, options?: EmbeddedRequestOptions): Promise<Tenant> {
        return request(this.config, 'GET', `/v1/tenants/${tenantId}`, undefined, undefined, options);
    }
    update(tenantId: string, params: { name?: string; metadata?: Record<string, unknown>; region?: string | null }): Promise<Tenant> {
        return request(this.config, 'PATCH', `/v1/tenants/${tenantId}`, params);
    }
    remove(tenantId: string): Promise<{ id: string; status: string; deleted?: Record<string, number> }> {
        return request(this.config, 'DELETE', `/v1/tenants/${tenantId}`);
    }
    exportData(tenantId: string): Promise<{ tenant: Tenant; users: unknown[]; exported_at: string }> {
        return request(this.config, 'POST', `/v1/tenants/${tenantId}/export`, {});
    }
    upsertUser(tenantId: string, externalUserId: string, params?: { display_name?: string; roles?: string[]; groups?: string[]; metadata?: Record<string, unknown> }): Promise<unknown> {
        return request(this.config, 'PUT', `/v1/tenants/${tenantId}/users/${externalUserId}`, params ?? {});
    }
    getUser(tenantId: string, externalUserId: string): Promise<unknown> {
        return request(this.config, 'GET', `/v1/tenants/${tenantId}/users/${externalUserId}`);
    }
    patchUser(tenantId: string, externalUserId: string, params: Record<string, unknown>): Promise<unknown> {
        return request(this.config, 'PATCH', `/v1/tenants/${tenantId}/users/${externalUserId}`, params);
    }
    listUsers(tenantId: string): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', `/v1/tenants/${tenantId}/users`);
    }
    deleteUser(tenantId: string, externalUserId: string, hard = false): Promise<{ deleted: boolean }> {
        return request(this.config, 'DELETE', `/v1/tenants/${tenantId}/users/${externalUserId}${hard ? '?hard=true' : ''}`);
    }
}

// ── Client tokens ────────────────────────────────────────

export class ClientTokensNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    mint(params: { tenant_id: string; external_user_id: string; installation_ids?: string[]; permissions?: string[]; expires_in?: number; session_id?: string }): Promise<{ token: string; expires_at: string }> {
        return request(this.config, 'POST', '/v1/client-tokens', params);
    }
}

// ── Models (unified registry) ────────────────────────────

export interface UnifiedModel {
    id: string;
    object: 'model';
    created: number;
    owned_by: string;
    name: string;
    type: string;
    types: string[];
    context_window: number;
    provider: string;
    source: 'cencori' | 'byok' | 'custom';
    connection_id: string | null;
    status: string;
    available: boolean;
    unavailable_reason: string | null;
    /** The day the vendor stops serving the model (YYYY-MM-DD); null when none is announced. */
    retires_at?: string | null;
    /** What the vendor says to use instead. */
    replaced_by?: string | null;
    /** How a row with no price of its own is charged, e.g. `auto`; null otherwise. */
    pricing_note?: string | null;
}

export class ModelsNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    list(params?: { provider?: string; type?: string; available?: boolean; source?: string; connection_id?: string; limit?: number; cursor?: string }): Promise<{ object: string; data: UnifiedModel[]; providers: unknown[]; total: number; next_cursor: string | null; partial: boolean }> {
        return request(this.config, 'GET', `/v1/models${qs({ provider: params?.provider, type: params?.type, available: params?.available, source: params?.source, connection_id: params?.connection_id, limit: params?.limit, cursor: params?.cursor })}`);
    }
}

// ── Provider connections ─────────────────────────────────

export class ProviderConnectionsNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    create(params: { name: string; provider: string; api_format?: string; base_url?: string; api_key?: string }, idempotencyKey?: string): Promise<unknown> {
        return request(this.config, 'POST', '/v1/provider-connections', params, idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined);
    }
    list(): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', '/v1/provider-connections');
    }
    get(connectionId: string): Promise<unknown> {
        return request(this.config, 'GET', `/v1/provider-connections/${connectionId}`);
    }
    update(connectionId: string, params: { name?: string; api_key?: string; status?: string; base_url?: string }): Promise<unknown> {
        return request(this.config, 'PATCH', `/v1/provider-connections/${connectionId}`, params);
    }
    remove(connectionId: string): Promise<{ deleted: boolean }> {
        return request(this.config, 'DELETE', `/v1/provider-connections/${connectionId}`);
    }
    validate(params: { provider: string; base_url?: string; api_key?: string; api_format?: string }): Promise<{ valid: boolean }> {
        return request(this.config, 'POST', '/v1/provider-connections/validate', params);
    }
    test(connectionId: string): Promise<unknown> {
        return request(this.config, 'POST', `/v1/provider-connections/${connectionId}/test`, {});
    }
    previewSync(connectionId: string): Promise<{ id: string; status: string; counts: Record<string, number> }> {
        return request(this.config, 'POST', `/v1/provider-connections/${connectionId}/model-syncs`, {});
    }
    getSync(connectionId: string, syncId: string): Promise<unknown> {
        return request(this.config, 'GET', `/v1/provider-connections/${connectionId}/model-syncs/${syncId}`);
    }
    applySync(connectionId: string, syncId: string, idempotencyKey?: string): Promise<unknown> {
        return request(this.config, 'POST', `/v1/provider-connections/${connectionId}/model-syncs/${syncId}/apply`, {}, idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined);
    }
}

// ── Agent versions + installations ───────────────────────

export class AgentVersionsNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    create(agentId: string, params: { version: string; config?: Record<string, unknown>; requirements?: Record<string, unknown>; visibility?: string }): Promise<unknown> {
        return request(this.config, 'POST', `/v1/agents/${agentId}/versions`, params);
    }
    list(agentId: string, status?: string): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', `/v1/agents/${agentId}/versions${qs({ status })}`);
    }
    get(agentId: string, version: string): Promise<unknown> {
        return request(this.config, 'GET', `/v1/agents/${agentId}/versions/${version}`);
    }
    validate(agentId: string, version: string): Promise<unknown> {
        return request(this.config, 'POST', `/v1/agents/${agentId}/versions/${version}/validate`, {});
    }
    submit(agentId: string, version: string): Promise<unknown> {
        return request(this.config, 'POST', `/v1/agents/${agentId}/versions/${version}/submit`, {});
    }
    review(agentId: string, version: string, params: { decision: 'approve' | 'reject'; reviewed_by?: string; reason?: string; visibility?: string }): Promise<unknown> {
        return request(this.config, 'POST', `/v1/agents/${agentId}/versions/${version}/review`, params);
    }
    publish(agentId: string, version: string): Promise<unknown> {
        return request(this.config, 'POST', `/v1/agents/${agentId}/versions/${version}/publish`, {});
    }
    test(agentId: string, version: string, params?: { input?: string; test_connection_ids?: string[] }, options?: EmbeddedRequestOptions): Promise<unknown> {
        return request(this.config, 'POST', `/v1/agents/${agentId}/versions/${version}/test`, params ?? {}, undefined, options);
    }
    deprecate(agentId: string, version: string): Promise<unknown> {
        return request(this.config, 'POST', `/v1/agents/${agentId}/versions/${version}/deprecate`, {});
    }
    retire(agentId: string, version: string): Promise<unknown> {
        return request(this.config, 'POST', `/v1/agents/${agentId}/versions/${version}/retire`, {});
    }
    catalog(params?: { visibility?: string; agent_id?: string }): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', `/v1/agent-catalog${qs({ visibility: params?.visibility, agent_id: params?.agent_id })}`);
    }
}

export class InstallationsNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    create(params: { tenant_id: string; agent_id: string; version?: string; update_channel?: string; knowledge_base_ids?: string[]; connection_ids?: string[]; approval_policy?: Record<string, unknown> }): Promise<unknown> {
        return request(this.config, 'POST', '/v1/agent-installations', params);
    }
    list(tenantId?: string, params?: { agent_id?: string; limit?: number; cursor?: string }): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', `/v1/agent-installations${qs({ tenant_id: tenantId, agent_id: params?.agent_id, limit: params?.limit, cursor: params?.cursor })}`);
    }
    get(installationId: string): Promise<unknown> {
        return request(this.config, 'GET', `/v1/agent-installations/${installationId}`);
    }
    update(installationId: string, params: Record<string, unknown>): Promise<unknown> {
        return request(this.config, 'PATCH', `/v1/agent-installations/${installationId}`, params);
    }
    remove(installationId: string): Promise<unknown> {
        return request(this.config, 'DELETE', `/v1/agent-installations/${installationId}`);
    }
    upgrade(installationId: string, params?: { version?: string }): Promise<unknown> {
        return request(this.config, 'POST', `/v1/agent-installations/${installationId}/upgrade`, params ?? {});
    }
    rollback(installationId: string): Promise<unknown> {
        return request(this.config, 'POST', `/v1/agent-installations/${installationId}/rollback`, {});
    }
}

// ── Runs + actions ───────────────────────────────────────

export class RunsNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    /**
     * Start a run. `tools` are your own tools, run on your side: when the model
     * calls one, the run waits (`requires_action`, with `action.required` for
     * each call) until you post the result with `actions.approve(id, { output })`.
     */
    create(agentId: string, params: { installation_id?: string; tenant_id?: string; external_user_id?: string; mode?: string; input?: unknown; response_format?: unknown; session_id?: string; tools?: import('../agents').RunTool[] }, idempotencyKey?: string, options?: EmbeddedRequestOptions): Promise<unknown> {
        return request(this.config, 'POST', `/v1/agents/${agentId}/runs`, params, idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined, options);
    }
    history(agentId: string, params?: { limit?: number; cursor?: string }): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', `/v1/agents/${agentId}/runs${qs({ limit: params?.limit, cursor: params?.cursor })}`);
    }
    get(runId: string, options?: EmbeddedRequestOptions): Promise<unknown> {
        return request(this.config, 'GET', `/v1/runs/${runId}`, undefined, undefined, options);
    }
    events(runId: string, params?: { after?: string; limit?: number }): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', `/v1/runs/${runId}/events${qs({ after: params?.after, limit: params?.limit })}`);
    }
    cancel(runId: string, options?: EmbeddedRequestOptions): Promise<unknown> {
        return request(this.config, 'POST', `/v1/runs/${runId}/cancel`, {}, undefined, options);
    }
    delegate(runId: string, params: { agent_version_id: string; input?: unknown; installation_id?: string }, idempotencyKey?: string): Promise<unknown> {
        return request(this.config, 'POST', `/v1/runs/${runId}/delegate`, params, idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined);
    }
}

export class ActionsNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    create(params: { tool: string; arguments?: Record<string, unknown>; run_id?: string; session_id?: string; tenant_id?: string; approval_policy?: Record<string, unknown> }, idempotencyKey?: string): Promise<unknown> {
        return request(this.config, 'POST', '/v1/actions', params, idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined);
    }
    get(actionId: string): Promise<unknown> {
        return request(this.config, 'GET', `/v1/actions/${actionId}`);
    }
    /**
     * Approve a call, and Cencori runs it. For a call to one of your own tools
     * on a run, send what it returned as `output` (a string, or JSON); the run carries on.
     */
    /**
     * Approve a call, or post the output of one of your own tools. The answer's
     * `result.safety` is the injection verdict on the output: a flagged one
     * reaches the agent fenced off as data, and is recorded as a security incident.
     */
    approve(actionId: string, params?: { approved_by?: string; output?: unknown }): Promise<{
        id: string;
        status: string;
        result: (Record<string, unknown> & { safety?: { flagged: boolean; injection_risk: number; patterns: string[] } }) | null;
        deduped?: boolean;
    }> {
        return request(this.config, 'POST', `/v1/actions/${actionId}/approve`, params ?? {});
    }
    reject(actionId: string, params?: { rejected_by?: string; reason?: string }): Promise<unknown> {
        return request(this.config, 'POST', `/v1/actions/${actionId}/reject`, params ?? {});
    }
}

// ── Knowledge ────────────────────────────────────────────

export interface KnowledgeBase {
    id: string;
    project_id: string;
    tenant_id: string | null;
    name: string;
    scope_type: string;
    region: string | null;
    retention_policy: Record<string, unknown>;
    status: string;
    created_at: string;
    updated_at: string;
}

export interface KnowledgeSource {
    id: string;
    knowledge_base_id: string;
    source_type: 'inline' | 'file' | 'url';
    mime: string | null;
    bytes: number | null;
    /**
     * `queued` → `processing` → `ready`. `failed` carries an `error`;
     * `stale` means held for review after a prompt-injection scan.
     */
    status: 'queued' | 'processing' | 'ready' | 'failed' | 'stale';
    checksum: string | null;
    error: string | null;
    metadata: Record<string, unknown>;
    created_at: string;
    updated_at: string;
}

export class KnowledgeNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    createBase(params: { name: string; tenant_id?: string; scope_type?: string; region?: string }): Promise<KnowledgeBase> {
        return request(this.config, 'POST', '/v1/knowledge-bases', params);
    }
    listBases(tenantId?: string): Promise<{ data: KnowledgeBase[]; next_cursor: string | null }> {
        return request(this.config, 'GET', `/v1/knowledge-bases${qs({ tenant_id: tenantId })}`);
    }
    getBase(kbId: string): Promise<KnowledgeBase> {
        return request(this.config, 'GET', `/v1/knowledge-bases/${kbId}`);
    }
    updateBase(kbId: string, params: { name?: string; status?: string; retention_policy?: Record<string, unknown> }): Promise<unknown> {
        return request(this.config, 'PATCH', `/v1/knowledge-bases/${kbId}`, params);
    }
    removeBase(kbId: string): Promise<{ deleted: boolean }> {
        return request(this.config, 'DELETE', `/v1/knowledge-bases/${kbId}`);
    }
    addInlineSource(kbId: string, text: string, metadata?: Record<string, unknown>): Promise<KnowledgeSource> {
        return request(this.config, 'POST', `/v1/knowledge-bases/${kbId}/sources`, { text, metadata });
    }
    /**
     * Add a web page. Cencori reads it now and, with `refresh`, again daily or
     * weekly; a re-read that finds the same text changes nothing. `syncSource`
     * on it reads it again at once.
     *
     * @example
     * await cencori.knowledge.addUrlSource(kb.id, 'https://github.com/someone', { refresh: 'weekly' });
     */
    addUrlSource(kbId: string, url: string, options?: { refresh?: 'daily' | 'weekly' | null; metadata?: Record<string, unknown> }): Promise<KnowledgeSource> {
        return request(this.config, 'POST', `/v1/knowledge-bases/${kbId}/sources`, { url, refresh: options?.refresh ?? null, metadata: options?.metadata });
    }
    /**
     * Upload a file (PDF, DOCX, Markdown, HTML, CSV, JSON or plain text, up
     * to 8MB). It is extracted, chunked and embedded server-side.
     *
     * @example
     * const pdf = new Blob([await fs.readFile('handbook.pdf')], { type: 'application/pdf' });
     * await cencori.knowledge.addFileSource(kb.id, pdf, { filename: 'handbook.pdf' });
     */
    addFileSource(kbId: string, file: Blob, options?: { filename?: string; metadata?: Record<string, unknown> }): Promise<KnowledgeSource> {
        const form = new FormData();
        const filename = options?.filename ?? (file as Blob & { name?: string }).name ?? 'upload';
        form.append('file', file, filename);
        if (options?.metadata) form.append('metadata', JSON.stringify(options.metadata));
        return request(this.config, 'POST', `/v1/knowledge-bases/${kbId}/sources`, form);
    }
    listSources(kbId: string): Promise<{ data: KnowledgeSource[]; next_cursor: string | null }> {
        return request(this.config, 'GET', `/v1/knowledge-bases/${kbId}/sources`);
    }
    getSource(kbId: string, sourceId: string): Promise<KnowledgeSource> {
        return request(this.config, 'GET', `/v1/knowledge-bases/${kbId}/sources/${sourceId}`);
    }
    removeSource(kbId: string, sourceId: string): Promise<{ deleted: boolean }> {
        return request(this.config, 'DELETE', `/v1/knowledge-bases/${kbId}/sources/${sourceId}`);
    }
    syncSource(kbId: string, sourceId: string, text?: string): Promise<unknown> {
        return request(this.config, 'POST', `/v1/knowledge-bases/${kbId}/sources/${sourceId}/sync`, text ? { text } : {});
    }
    listGrants(kbId: string): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', `/v1/knowledge-bases/${kbId}/grants`);
    }
    revokeGrant(kbId: string, grantId: string): Promise<{ deleted: boolean }> {
        return request(this.config, 'DELETE', `/v1/knowledge-bases/${kbId}/grants/${grantId}`);
    }
    grant(kbId: string, params: { subject_type: string; subject_id: string; permissions?: string[] }): Promise<unknown> {
        return request(this.config, 'POST', `/v1/knowledge-bases/${kbId}/grants`, params);
    }
    search(kbId: string, params: { query: string; top_k?: number; installation_id?: string }): Promise<{ data: unknown[] }> {
        return request(this.config, 'POST', `/v1/knowledge-bases/${kbId}/search`, params);
    }
}

// ── Skills ───────────────────────────────────────────────

export class SkillsNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    create(params: { name: string; slug?: string; description?: string; visibility?: string; tenant_id?: string }): Promise<unknown> {
        return request(this.config, 'POST', '/v1/skills', params);
    }
    list(params?: { visibility?: string; tenant_id?: string }): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', `/v1/skills${qs({ visibility: params?.visibility, tenant_id: params?.tenant_id })}`);
    }
    get(skillId: string): Promise<unknown> {
        return request(this.config, 'GET', `/v1/skills/${skillId}`);
    }
    update(skillId: string, params: { name?: string; description?: string; visibility?: string; status?: string }): Promise<unknown> {
        return request(this.config, 'PATCH', `/v1/skills/${skillId}`, params);
    }
    /**
     * Permanently delete a skill and all its versions. Fails with `409 skill_in_use`
     * while an agent version pins it; pass `{ force: true }` to unpin and delete
     * (those agent versions keep running without the skill). To keep history, archive instead.
     */
    remove(skillId: string, params?: { force?: boolean }): Promise<{ id: string; deleted: boolean; versions_deleted: number; agent_versions_unpinned: number }> {
        return request(this.config, 'DELETE', `/v1/skills/${skillId}${qs({ force: params?.force ? true : undefined })}`);
    }
    createVersion(skillId: string, params: { version: string; content?: string; files?: Array<{ path?: string; content?: string }> }): Promise<unknown> {
        return request(this.config, 'POST', `/v1/skills/${skillId}/versions`, params);
    }
    listVersions(skillId: string): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', `/v1/skills/${skillId}/versions`);
    }
    getVersion(skillId: string, version: string): Promise<unknown> {
        return request(this.config, 'GET', `/v1/skills/${skillId}/versions/${version}`);
    }
    publishVersion(skillId: string, version: string, params?: { reviewed_by?: string }): Promise<unknown> {
        return request(this.config, 'POST', `/v1/skills/${skillId}/versions/${version}/publish`, params ?? {});
    }
    deprecateVersion(skillId: string, version: string): Promise<unknown> {
        return request(this.config, 'POST', `/v1/skills/${skillId}/versions/${version}/deprecate`, {});
    }
}

export class SkillImportsNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    stage(params: { url?: string; repository?: string; text?: string; files?: Array<{ path?: string; content?: string }>; tenant_id?: string }): Promise<unknown> {
        return request(this.config, 'POST', '/v1/skill-imports', params);
    }
    get(importId: string): Promise<unknown> {
        return request(this.config, 'GET', `/v1/skill-imports/${importId}`);
    }
    publish(importId: string, params: { name?: string; skill_id?: string; visibility?: string; version?: string; reviewed_by?: string }): Promise<unknown> {
        return request(this.config, 'POST', `/v1/skill-imports/${importId}/publish`, params);
    }
}

// ── Connections + MCP ────────────────────────────────────

export class ConnectionsNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    listConnectors(): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', '/v1/connectors');
    }
    getConnector(connectorId: string): Promise<unknown> {
        return request(this.config, 'GET', `/v1/connectors/${connectorId}`);
    }
    create(params: { connector?: string; owner_type?: string; tenant_id?: string; external_user_id?: string; api_key?: string; scopes?: string[] }): Promise<unknown> {
        return request(this.config, 'POST', '/v1/connections', params);
    }
    list(tenantId?: string): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', `/v1/connections${qs({ tenant_id: tenantId })}`);
    }
    get(connectionId: string): Promise<unknown> {
        return request(this.config, 'GET', `/v1/connections/${connectionId}`);
    }
    update(connectionId: string, params: { scopes?: string[]; metadata?: Record<string, unknown> }): Promise<unknown> {
        return request(this.config, 'PATCH', `/v1/connections/${connectionId}`, params);
    }
    remove(connectionId: string): Promise<unknown> {
        return request(this.config, 'DELETE', `/v1/connections/${connectionId}`);
    }
    /**
     * Start OAuth consent. Send the person to `authorize_url`.
     *
     * - `scopes` replaces the connector's defaults (Gmail defaults to `gmail.send` only).
     * - `client_id` / `client_secret`: your own OAuth app. Register the returned
     *   `redirect_uri` on it.
     * - `return_url`: where Cencori sends the browser once the connection is saved
     *   (`?status=connected&connection_id=con_...`).
     * - `redirect_uri`: receive the code yourself instead, then call `exchange`.
     */
    authorize(connectionId: string, params: {
        scopes?: string[];
        client_id?: string;
        client_secret?: string;
        return_url?: string;
        redirect_uri?: string;
        discovery_url?: string;
    } = {}): Promise<{ authorize_url: string; state: string; redirect_uri: string; scopes: string[]; expires_in: number }> {
        return request(this.config, 'POST', `/v1/connections/${connectionId}/authorize`, params);
    }
    /** Hand back the `code` and `state` your own `redirect_uri` received, to save the connection. */
    exchange(connectionId: string, params: { code: string; state: string }): Promise<{ connected: true; connection_id: string; connector: string; status: 'active'; scopes: string[] }> {
        return request(this.config, 'POST', `/v1/connections/${connectionId}/exchange`, params);
    }
    test(connectionId: string): Promise<unknown> {
        return request(this.config, 'POST', `/v1/connections/${connectionId}/test`, {});
    }
    refresh(connectionId: string): Promise<unknown> {
        return request(this.config, 'POST', `/v1/connections/${connectionId}/refresh`, {});
    }
    registerMcpServer(params: { name: string; url: string; transport?: string; tenant_id?: string }): Promise<unknown> {
        return request(this.config, 'POST', '/v1/mcp/servers', params);
    }
    mcpTools(serverId: string): Promise<{ tools: unknown[] }> {
        return request(this.config, 'GET', `/v1/mcp/servers/${serverId}/tools`);
    }
    refreshMcpTools(serverId: string): Promise<unknown> {
        return request(this.config, 'POST', `/v1/mcp/servers/${serverId}/refresh-tools`, {});
    }
}

export class McpServersNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    list(tenantId?: string): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', `/v1/mcp/servers${qs({ tenant_id: tenantId })}`);
    }
    get(serverId: string): Promise<unknown> {
        return request(this.config, 'GET', `/v1/mcp/servers/${serverId}`);
    }
    register(params: { name: string; url: string; transport?: string; tenant_id?: string; auth_connection_id?: string }): Promise<unknown> {
        return request(this.config, 'POST', '/v1/mcp/servers', params);
    }
    update(serverId: string, params: { name?: string; url?: string; status?: string; auth_connection_id?: string | null }): Promise<unknown> {
        return request(this.config, 'PATCH', `/v1/mcp/servers/${serverId}`, params);
    }
    remove(serverId: string): Promise<{ id: string; status: string }> {
        return request(this.config, 'DELETE', `/v1/mcp/servers/${serverId}`);
    }
    test(serverId: string): Promise<unknown> {
        return request(this.config, 'POST', `/v1/mcp/servers/${serverId}/test`, {});
    }
    tools(serverId: string): Promise<{ tools: unknown[] }> {
        return request(this.config, 'GET', `/v1/mcp/servers/${serverId}/tools`);
    }
    refreshTools(serverId: string): Promise<unknown> {
        return request(this.config, 'POST', `/v1/mcp/servers/${serverId}/refresh-tools`, {});
    }
}

// ── Public marketplace ─────────────────────────────

export class MarketplaceNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    list(params?: { limit?: number; cursor?: string }): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', `/v1/marketplace/agents${qs({ limit: params?.limit, cursor: params?.cursor })}`);
    }
    get(versionId: string): Promise<unknown> {
        return request(this.config, 'GET', `/v1/marketplace/agents/${versionId}`);
    }
    install(params: { version_id: string; tenant_id: string; knowledge_base_ids?: string[]; connection_ids?: string[]; approval_policy?: Record<string, unknown>; budget?: Record<string, unknown>; overlay_config?: Record<string, unknown> }): Promise<unknown> {
        return request(this.config, 'POST', '/v1/marketplace/installations', params);
    }
}

// ── Webhooks + usage + billing admin ───────────────────────

/**
 * Every event Cencori delivers to a webhook endpoint. Subscribe to exact
 * names, a family wildcard (`run.*`), or `*` for everything.
 */
export const WEBHOOK_EVENTS = [
    'run.queued', 'run.started', 'run.completed', 'run.failed', 'run.cancelled',
    'action.required', 'action.approved', 'action.rejected', 'action.expired', 'action.executed', 'action.failed',
    'subagent.called', 'subagent.completed', 'subagent.failed',
    'knowledge_source.queued', 'knowledge_source.ready', 'knowledge_source.failed',
    'connection.active',
    'tenant.deleted',
    'video.completed', 'video.failed',
    'budget.pause',
    'cost.threshold',
    'anomaly.detected',
] as const;

export type WebhookEvent = typeof WEBHOOK_EVENTS[number];
/** An exact event, a family wildcard such as `run.*`, or `*`. */
export type WebhookSubscription = WebhookEvent | `${string}.*` | '*';

export interface Webhook {
    id: string;
    project_id?: string;
    name: string;
    url: string;
    events: string[];
    is_active: boolean;
    failure_count?: number;
    last_triggered_at?: string | null;
    created_at?: string;
}

/** `create` is the only call that returns the signing secret. Store it. */
export interface CreatedWebhook extends Webhook {
    secret: string;
}

/** The JSON body of every delivery. */
export interface WebhookPayload<T = Record<string, unknown>> {
    event: WebhookEvent | (string & {});
    project_id: string;
    /** ISO-8601 send time. Covered by the signature, unlike the `X-Webhook-Timestamp` header. */
    timestamp: string;
    data: T & { event_id?: string };
}

/**
 * Check that a delivery really came from Cencori.
 *
 * Pass the raw request body exactly as received (not re-serialized JSON), the
 * `X-Webhook-Signature` header, and the endpoint's signing secret. Returns
 * `false` for a missing, malformed or wrong signature; never throws.
 * Runs anywhere Web Crypto does (Node 18+, edge runtimes, Deno, Bun).
 */
export async function verifyWebhookSignature(
    rawBody: string,
    signature: string | null | undefined,
    secret: string,
): Promise<boolean> {
    if (typeof rawBody !== 'string' || !secret || !signature) return false;
    const match = /^sha256=([0-9a-f]{64})$/i.exec(signature.trim());
    if (!match) return false;
    try {
        const encoder = new TextEncoder();
        const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
        const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(rawBody)));
        const given = match[1].toLowerCase();
        let diff = 0;
        for (let i = 0; i < digest.length; i++) {
            diff |= digest[i] ^ parseInt(given.slice(i * 2, i * 2 + 2), 16);
        }
        return diff === 0;
    } catch {
        return false;
    }
}

/**
 * Verify a delivery and return its parsed payload, or `null` if it should be
 * rejected. Also rejects deliveries whose signed timestamp is older than
 * `toleranceSeconds` (default 5 minutes; pass 0 to skip the freshness check).
 */
export async function parseWebhook<T = Record<string, unknown>>(
    rawBody: string,
    signature: string | null | undefined,
    secret: string,
    options: { toleranceSeconds?: number } = {},
): Promise<WebhookPayload<T> | null> {
    if (!(await verifyWebhookSignature(rawBody, signature, secret))) return null;
    let payload: WebhookPayload<T>;
    try {
        payload = JSON.parse(rawBody) as WebhookPayload<T>;
    } catch {
        return null;
    }
    if (!payload || typeof payload !== 'object' || typeof payload.event !== 'string') return null;
    const tolerance = options.toleranceSeconds ?? 300;
    if (tolerance > 0) {
        const sentAt = Date.parse(payload.timestamp);
        if (!Number.isFinite(sentAt) || Math.abs(Date.now() - sentAt) > tolerance * 1000) return null;
    }
    return payload;
}

export class WebhooksNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    /** Lists every event name you can subscribe to. */
    readonly events = WEBHOOK_EVENTS;
    /**
     * Register an endpoint. The response includes `secret` once; store it and
     * pass it to `verify` on every delivery. Supply your own `secret`
     * (16-256 characters) to control it yourself.
     */
    create(params: { name: string; url: string; events?: WebhookSubscription[]; secret?: string }): Promise<CreatedWebhook> {
        return request(this.config, 'POST', '/v1/webhooks', params);
    }
    update(webhookId: string, params: { name?: string; url?: string; events?: WebhookSubscription[]; is_active?: boolean }): Promise<Webhook> {
        return request(this.config, 'PATCH', `/v1/webhooks/${webhookId}`, params);
    }
    list(): Promise<{ data: Webhook[]; next_cursor: string | null }> {
        return request(this.config, 'GET', '/v1/webhooks');
    }
    remove(webhookId: string): Promise<{ deleted: boolean }> {
        return request(this.config, 'DELETE', `/v1/webhooks/${webhookId}`);
    }
    deliveries(): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', '/v1/webhook-deliveries');
    }
    replay(deliveryId: string): Promise<unknown> {
        return request(this.config, 'POST', `/v1/webhook-deliveries/${deliveryId}/replay`, {});
    }
    /** Check a delivery's `X-Webhook-Signature` against the raw body. See {@link verifyWebhookSignature}. */
    verify(rawBody: string, signature: string | null | undefined, secret: string): Promise<boolean> {
        return verifyWebhookSignature(rawBody, signature, secret);
    }
    /** Verify and parse a delivery in one step. See {@link parseWebhook}. */
    parse<T = Record<string, unknown>>(rawBody: string, signature: string | null | undefined, secret: string, options?: { toleranceSeconds?: number }): Promise<WebhookPayload<T> | null> {
        return parseWebhook<T>(rawBody, signature, secret, options);
    }
}

export class UsageNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    summary(params?: { days?: number; since?: string; until?: string; tenant_id?: string; agent_id?: string; installation_id?: string; model?: string }): Promise<{ totals: unknown; groups: unknown[]; truncated: boolean; row_cap: number; unresolved_rows: number }> {
        return request(this.config, 'GET', `/v1/usage${qs({ days: params?.days, since: params?.since, until: params?.until, tenant_id: params?.tenant_id, agent_id: params?.agent_id, installation_id: params?.installation_id, model: params?.model })}`);
    }
    events(params?: { days?: number; since?: string; until?: string; tenant_id?: string; agent_id?: string; installation_id?: string; model?: string; limit?: number; cursor?: string }): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', `/v1/usage/events${qs({ days: params?.days, since: params?.since, until: params?.until, tenant_id: params?.tenant_id, agent_id: params?.agent_id, installation_id: params?.installation_id, model: params?.model, limit: params?.limit, cursor: params?.cursor })}`);
    }
    async exportCsv(params?: { days?: number; tenant_id?: string; agent_id?: string }): Promise<string> {
        // CSV is text, not JSON — fetch directly instead of the JSON helper.
        const search = new URLSearchParams({ format: 'csv' });
        if (params?.days !== undefined) search.set('days', String(params.days));
        if (params?.tenant_id) search.set('tenant_id', params.tenant_id);
        if (params?.agent_id) search.set('agent_id', params.agent_id);
        const response = await fetch(`${this.config.baseUrl}/v1/usage/export?${search.toString()}`, {
            headers: { 'Cencori-Api-Key': this.config.apiKey, ...this.config.headers },
        });
        if (!response.ok) {
            throw new Error(`Cencori API error: ${response.statusText}`);
        }
        return response.text();
    }
}

export class EndUsersNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    list(limit?: number): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', `/v1/end-users${qs({ limit })}`);
    }
    upsert(params: { external_id: string; display_name?: string; email?: string; rate_plan_id?: string | null; is_blocked?: boolean; metadata?: Record<string, unknown> }): Promise<unknown> {
        return request(this.config, 'POST', '/v1/end-users', params);
    }
}

export class RatePlansNamespace {
    constructor(private config: Required<CencoriConfig>) {}
    list(): Promise<{ data: unknown[]; next_cursor: string | null }> {
        return request(this.config, 'GET', '/v1/rate-plans');
    }
    create(params: { name: string; slug?: string; markup_percentage?: number; flat_rate?: number; currency?: string }): Promise<unknown> {
        return request(this.config, 'POST', '/v1/rate-plans', params);
    }
}

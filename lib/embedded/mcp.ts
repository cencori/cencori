import { safeOutboundFetch } from '@/lib/security/outbound-url';
import type { createAdminClient } from '@/lib/supabaseAdmin';
import { decryptApiKey, encryptApiKey } from '@/lib/encryption';
import { createHmac, randomBytes } from 'crypto';
import { dePrefixId } from './http';

type Admin = ReturnType<typeof createAdminClient>;

export interface DiscoveredTool {
    name: string;
    description?: string;
    inputSchema?: Record<string, unknown>;
    annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
}

export type McpTransport = 'streamable-http' | 'sse';
// NOTE: 'sse' survives only for rows stored before the HTTP+SSE transport was
// retired from registration. Those rows use the legacy POST fallback path;
// new servers must register as streamable-http (dual modern/legacy).

/** Spec 2026-07-28: stateless core, header-routed requests, no handshake. */
export const MCP_MODERN_PROTOCOL_VERSION = '2026-07-28';
/** Latest handshake-era revision (legacy era spans 2024-10-07 … 2025-11-25). */
export const MCP_LEGACY_PROTOCOL_VERSION = '2025-11-25';
const CLIENT_IDENTITY = { name: 'cencori-embedded', version: '1.0' };
/** The most an MCP server's answer may be; a larger one is refused rather than read into memory. */
export const MCP_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

interface RpcResult {
    result: unknown;
    responseHeaders: Headers;
}

async function postJson(url: string, headers: Record<string, string>, body: Record<string, unknown>): Promise<Response> {
    return safeOutboundFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
    }, { maxRedirects: 0 });
}

/** A response's text, refused once it passes `maxBytes` rather than read whole into memory. */
async function readCapped(res: Response, maxBytes: number): Promise<string> {
    if (Number(res.headers.get('content-length') || 0) > maxBytes) {
        await res.body?.cancel().catch(() => undefined);
        throw new Error(`MCP response exceeds ${maxBytes} bytes`);
    }
    if (!res.body) return res.text();
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > maxBytes) {
                await reader.cancel().catch(() => undefined);
                throw new Error(`MCP response exceeds ${maxBytes} bytes`);
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }
    return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total).toString('utf8');
}

function parseRpcBody(text: string, contentType: string, method: string): unknown {
    if (contentType.includes('text/event-stream')) {
        // Minimal SSE parse: first data: line carrying the JSON-RPC response.
        const match = text.split('\n').find((line) => line.startsWith('data:'));
        if (!match) throw new Error('MCP SSE stream carried no data frame');
        const payload = JSON.parse(match.slice('data:'.length).trim()) as { result?: unknown; error?: { code?: number; message?: string } };
        if (payload.error) throw Object.assign(new Error(`MCP ${method} error: ${payload.error.message ?? 'unknown'}`), { code: payload.error.code });
        return payload.result;
    }
    const payload = JSON.parse(text) as { result?: unknown; error?: { code?: number; message?: string } };
    if (payload.error) throw Object.assign(new Error(`MCP ${method} error: ${payload.error.message ?? 'unknown'}`), { code: payload.error.code });
    return payload.result;
}

async function rpc(url: string, headers: Record<string, string>, method: string, params: Record<string, unknown>): Promise<RpcResult> {
    const res = await postJson(url, headers, { jsonrpc: '2.0', id: Math.floor(Math.random() * 1e9), method, params });
    if (!res.ok) {
        const text = await readCapped(res, 64 * 1024).catch(() => '');
        throw Object.assign(new Error(`MCP ${method} failed (${res.status}): ${text.slice(0, 300)}`), { httpStatus: res.status });
    }
    const text = await readCapped(res, MCP_MAX_RESPONSE_BYTES);
    return { result: parseRpcBody(text, res.headers.get('content-type') ?? '', method), responseHeaders: res.headers };
}

function withClientMeta(params: Record<string, unknown>): Record<string, unknown> {
    return { ...params, _meta: { 'io.modelcontextprotocol/clientInfo': CLIENT_IDENTITY } };
}

function modernHeaders(base: Record<string, string>, method: string, name?: string): Record<string, string> {
    return {
        ...base,
        'MCP-Protocol-Version': MCP_MODERN_PROTOCOL_VERSION,
        'Mcp-Method': method,
        ...(name ? { 'Mcp-Name': name } : {}),
    };
}

/** True when a failure means "this server does not speak modern stateless". */
function isModernNotSupported(error: unknown): boolean {
    const status = (error as { httpStatus?: number })?.httpStatus;
    if (status === 400 || status === 404 || status === 405 || status === 501) return true;
    // 401/403 are auth walls and 5xx is server failure — neither is era evidence.
    const code = (error as { code?: number })?.code;
    // method-not-found / invalid-request: server predates header routing.
    // -32022 UnsupportedProtocolVersion: explicit modern-to-legacy downgrade signal.
    if (code === -32601 || code === -32600 || code === -32022) return true;
    return false;
}

/**
 * Legacy handshake: initialize → session ID → initialized notification.
 * The session ID is captured from the Mcp-Session-Id RESPONSE HEADER first
 * (stateful Streamable HTTP servers), falling back to a sessionId in the
 * initialize result for older implementations. The server-negotiated
 * protocol version is propagated on all subsequent legacy requests via
 * MCP-Protocol-Version — only the session ID is not enough.
 */
export async function initializeMcpSession(url: string, headers: Record<string, string>): Promise<Record<string, string>> {
    const normalized = url.replace(/\/$/, '');
    const { result, responseHeaders } = await rpc(normalized, headers, 'initialize', {
        protocolVersion: MCP_LEGACY_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: CLIENT_IDENTITY,
    });
    const headerSession = responseHeaders.get('mcp-session-id');
    const body = (result ?? {}) as { sessionId?: unknown; protocolVersion?: unknown };
    const sessionId = headerSession || (typeof body.sessionId === 'string' ? body.sessionId : null);
    const negotiatedVersion = typeof body.protocolVersion === 'string' ? body.protocolVersion : MCP_LEGACY_PROTOCOL_VERSION;
    const sessionHeaders: Record<string, string> = { ...headers, 'MCP-Protocol-Version': negotiatedVersion };
    if (sessionId) sessionHeaders['mcp-session-id'] = sessionId;
    try {
        await rpc(normalized, sessionHeaders, 'notifications/initialized', {});
    } catch {
        // Some servers skip the initialized notification; continue regardless.
    }
    return sessionHeaders;
}

/** Discover tools, modern-first with legacy fallback (SSE servers are legacy-only). */
export async function discoverMcpTools(opts: { url: string; headers?: Record<string, string>; transport?: McpTransport }): Promise<{ tools: DiscoveredTool[]; transport: 'modern' | 'legacy' }> {
    const headers = opts.headers ?? {};
    const normalized = opts.url.replace(/\/$/, '');
    const modernFirst = (opts.transport ?? 'streamable-http') === 'streamable-http';

    if (modernFirst) {
        try {
            const tools = await listAllTools((cursor) => rpc(
                normalized,
                modernHeaders(headers, 'tools/list'),
                'tools/list',
                withClientMeta(cursor ? { cursor } : {}),
            ));
            return { tools, transport: 'modern' };
        } catch (e) {
            if (!isModernNotSupported(e)) throw e;
            // Fall through to the legacy handshake below.
        }
    }

    const sessionHeaders = await initializeMcpSession(opts.url, headers);
    const tools = await listAllTools((cursor) => rpc(normalized, sessionHeaders, 'tools/list', cursor ? { cursor } : {}));
    return { tools, transport: 'legacy' };
}

/** Most pages a tools/list is followed for (a server that pages forever is stopped). */
const MAX_TOOL_PAGES = 20;

/** Every page of a tools/list, following nextCursor as MCP pages it. */
async function listAllTools(page: (cursor: string | null) => Promise<RpcResult>): Promise<DiscoveredTool[]> {
    const tools: DiscoveredTool[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    for (let i = 0; i < MAX_TOOL_PAGES; i++) {
        const { result } = await page(cursor);
        const listed = (result ?? {}) as { tools?: unknown; nextCursor?: unknown };
        if (Array.isArray(listed.tools)) tools.push(...(listed.tools as DiscoveredTool[]));
        cursor = typeof listed.nextCursor === 'string' && listed.nextCursor && !seen.has(listed.nextCursor) ? listed.nextCursor : null;
        if (!cursor) break;
        seen.add(cursor);
    }
    return tools;
}

/**
 * Project-scoped credential headers for an MCP server's bound auth
 * connection. Secrets are decrypted here and injected as a Bearer header —
 * never into prompts, logs, or stored snapshots.
 */
export async function mcpAuthHeaders(
    supabase: Admin,
    projectId: string,
    organizationId: string,
    authConnectionId: string | null | undefined,
): Promise<Record<string, string>> {
    if (!authConnectionId) return {};
    const { data: conn } = await supabase
        .from('tool_connections')
        .select('encrypted_access_ref')
        .eq('project_id', projectId)
        .eq('id', authConnectionId)
        .maybeSingle();
    const ref = (conn?.encrypted_access_ref as string | null) ?? null;
    if (!ref) return {};
    try {
        return { Authorization: `Bearer ${decryptApiKey(ref, organizationId)}` };
    } catch {
        return {};
    }
}

/**
 * End-user identity context included in signed headers on remote MCP
 * `tools/call` requests so customer servers can attribute every call to the
 * tenant/end user it was performed for. `tenantId` carries the CUSTOMER-FACING
 *tenant identifier (`platform_tenants.external_id`), not our internal UUID.
 */
export interface McpUserContext {
    projectId: string;
    tool: string;
    tenantId: string | null;
    externalUserId: string | null;
    installationId?: string | null;
    runId?: string | null;
    sessionId?: string | null;
    turnNumber?: number | null;
}

const IDENTITY_CONTEXT_HEADER = 'X-Cencori-User-Context';
const IDENTITY_TIMESTAMP_HEADER = 'X-Cencori-User-Timestamp';
const IDENTITY_SIGNATURE_HEADER = 'X-Cencori-User-Signature';

/**
 * Reuse the server's stored identity secret, minting one on first use. The
 * secret is a per-server shared secret returned once at registration so the
 * customer's server can verify our HMAC; we persist it encrypted
 * (AES-256-GCM, org-scoped, see lib/encryption.ts) like other connection
 * secrets and decrypt only inside the dispatch path.
 */
async function ensureIdentitySecret(supabase: Admin, serverId: string, organizationId: string): Promise<string | null> {
    const { data: row } = await supabase.from('mcp_servers').select('identity_secret').eq('id', serverId).maybeSingle();
    const stored = (row as { identity_secret?: string | null } | null)?.identity_secret ?? null;
    if (stored) {
        try {
            return decryptApiKey(stored, organizationId);
        } catch {
            return null;
        }
    }
    const secret = `mcpis_${randomBytes(24).toString('hex')}`;
    const { error } = await supabase
        .from('mcp_servers')
        .update({ identity_secret: encryptApiKey(secret, organizationId) })
        .eq('id', serverId);
    if (error) return null;
    return secret;
}

/**
 * Headers proving WHO a remote MCP call is for. The claims are
 * base64url(JSON) in `X-Cencori-User-Context`; `X-Cencori-User-Signature`
 * is `sha256=<hex>` HMAC-SHA256 over `<timestamp>.<claims>` with the
 * server's identity secret (same envelope as webhook signatures).
 * Verification snippet ships in the embedded-agents docs.
 */
export async function mcpIdentityHeaders(
    supabase: Admin,
    serverId: string,
    organizationId: string,
    context: McpUserContext,
): Promise<Record<string, string>> {
    const secret = await ensureIdentitySecret(supabase, serverId, organizationId);
    if (!secret) return {};
    const claims = {
        project_id: context.projectId,
        tool: context.tool,
        tenant_id: context.tenantId,
        external_user_id: context.externalUserId,
        installation_id: context.installationId ?? null,
        run_id: context.runId ?? null,
        session_id: context.sessionId ?? null,
        turn_number: context.turnNumber ?? null,
        iat: Math.floor(Date.now() / 1000),
    };
    const encodedClaims = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
    const timestamp = String(claims.iat);
    const signature = `sha256=${createHmac('sha256', secret).update(`${timestamp}.${encodedClaims}`).digest('hex')}`;
    return {
        [IDENTITY_CONTEXT_HEADER]: encodedClaims,
        [IDENTITY_TIMESTAMP_HEADER]: timestamp,
        [IDENTITY_SIGNATURE_HEADER]: signature,
    };
}

/** Authenticated tool call sharing the discovery transport (modern-first, legacy fallback). */
export async function callMcpTool(opts: { url: string; headers?: Record<string, string>; transport?: McpTransport; tool: string; args?: Record<string, unknown> }): Promise<unknown> {
    const headers = opts.headers ?? {};
    const normalized = opts.url.replace(/\/$/, '');
    const modernFirst = (opts.transport ?? 'streamable-http') === 'streamable-http';

    if (modernFirst) {
        try {
            const { result } = await rpc(
                normalized,
                modernHeaders(headers, 'tools/call', opts.tool),
                'tools/call',
                withClientMeta({ name: opts.tool, arguments: opts.args ?? {} }),
            );
            return assertToolResult(result);
        } catch (e) {
            if (!isModernNotSupported(e)) throw e;
        }
    }

    const sessionHeaders = await initializeMcpSession(opts.url, headers);
    const { result } = await rpc(normalized, sessionHeaders, 'tools/call', {
        name: opts.tool,
        arguments: opts.args ?? {},
    });
    return assertToolResult(result);
}

/** A tool that answered with isError: the server's own reason, as readable text. */
export class McpToolError extends Error {
    constructor(readonly reason: string) {
        super(`MCP tool error: ${reason}`);
        this.name = 'McpToolError';
    }
}

/** The reason a failed tool result gives: its text parts joined, else its structured content, else its content. */
export function toolErrorReason(result: unknown): string {
    const value = result as { content?: unknown; structuredContent?: unknown };
    const texts = Array.isArray(value.content)
        ? value.content
            .filter((part): part is { type: 'text'; text: string } => part?.type === 'text' && typeof part.text === 'string')
            .map((part) => part.text.trim())
            .filter(Boolean)
        : [];
    const reason = texts.length
        ? texts.join('\n')
        : JSON.stringify(value.structuredContent ?? value.content ?? 'unknown');
    return reason.slice(0, 800);
}

function assertToolResult(result: unknown): unknown {
    if (result && typeof result === 'object' && (result as { isError?: boolean }).isError) {
        throw new McpToolError(toolErrorReason(result));
    }
    return result;
}

export function diffToolSnapshot(previous: DiscoveredTool[], next: DiscoveredTool[]): { added: string[]; removed: string[]; unchanged: string[] } {
    const prev = new Set(previous.map((t) => t.name));
    const curr = new Set(next.map((t) => t.name));
    return {
        added: [...curr].filter((n) => !prev.has(n)),
        removed: [...prev].filter((n) => !curr.has(n)),
        unchanged: [...curr].filter((n) => prev.has(n)),
    };
}

/**
 * Shape of POST /v1/mcp/servers per the Embedded Agents OpenAPI contract
 * (`McpDiscoveryResult`): the server nested under `server` with its freshly
 * discovered tools. Registration has no previous snapshot, so everything
 * discovered counts as added.
 */
export function toMcpDiscoveryResult(
    server: Record<string, unknown>,
    tools: DiscoveredTool[],
): { server: Record<string, unknown>; tools: DiscoveredTool[]; added: string[]; removed: string[]; changed: string[] } {
    return {
        server,
        tools,
        added: tools.map((t) => t.name),
        removed: [],
        changed: [],
    };
}

/** Intersect discovered tools with an installation allowlist. Empty allowlist = allow all (M2 default). */
export function applyAllowlist(discovered: string[], allowedTools: string[] | null | undefined): string[] {
    if (!allowedTools || allowedTools.length === 0) return discovered;
    const allowed = new Set(allowedTools);
    return discovered.filter((t) => allowed.has(t));
}

export interface McpServerSnapshot {
    id: string;
    name: string;
    url: string;
    transport: string;
    status: string;
    authConnectionId: string | null;
    tools: DiscoveredTool[];
}

/**
 * Load stored discovery snapshots for manifest MCP grants. Keyed by
 * lowercase de-prefixed server id (matching turn-tools lookup). Only
 * active servers with tools are returned; the manifest validator already
 * rejects missing/inactive servers at publish time.
 */
export async function loadMcpSnapshots(
    supabase: Admin,
    projectId: string,
    serverIds: string[],
): Promise<Map<string, McpServerSnapshot>> {
    const out = new Map<string, McpServerSnapshot>();
    const ids = [...new Set(serverIds.map((s) => dePrefixId(s).toLowerCase()))].filter(Boolean);
    if (ids.length === 0) return out;
    try {
        const { data, error } = await supabase
            .from('mcp_servers')
            .select('id, name, url, transport, status, auth_connection_id, tool_snapshot')
            .eq('project_id', projectId)
            .in('id', ids);
        if (error || !data) return out;
        for (const row of data as Array<Record<string, unknown>>) {
            if ((row.status as string) !== 'active') continue;
            const tools = (((row.tool_snapshot ?? {}) as { tools?: unknown }).tools ?? []) as DiscoveredTool[];
            if (!Array.isArray(tools) || tools.length === 0) continue;
            const id = row.id as string;
            out.set(id.toLowerCase(), {
                id,
                name: (row.name as string) ?? id,
                url: row.url as string,
                transport: (row.transport as string) ?? 'streamable-http',
                status: row.status as string,
                authConnectionId: (row.auth_connection_id as string | null) ?? null,
                tools: tools.filter((t) => t && typeof t.name === 'string'),
            });
        }
    } catch {
        // Best-effort: turns still run with manifest-declared tools only.
    }
    return out;
}

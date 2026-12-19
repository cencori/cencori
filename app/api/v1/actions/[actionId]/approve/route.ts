import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { validateGatewayRequest, addGatewayHeaders, handleCorsPreFlight } from '@/lib/gateway-middleware';
import { embeddedError, dePrefixId, withPrefix } from '@/lib/embedded/http';
import { emitEmbeddedEvent } from '@/lib/embedded/runs';
import { actionEventData } from '@/lib/embedded/public-ids';
import { executeGmailSend } from '@/lib/embedded/tool-executor';
import { parseMcpHostedToolName } from '@/lib/embedded/turn-tools';
import crypto from 'crypto';
import { waitUntil } from '@vercel/functions';
import { checkToolResult } from '@/lib/safety/tool-result-injection';

/** A run waiting on this action carries on once every call it waits on is answered (lib/embedded/run-pauses.ts). */
function resumeWaitingRun(runId: string | null | undefined) {
    if (!runId) return;
    waitUntil(import('@/lib/embedded/run-execution')
        .then(({ resumeRunIfReady }) => resumeRunIfReady(runId))
        .catch((e) => console.error('[Actions] Could not resume run', runId, e)));
}

/** Largest output a caller can post for one of its own tools. */
const CLIENT_OUTPUT_MAX_BYTES = 1_048_576;

export async function OPTIONS() {
    return handleCorsPreFlight();
}

/** The project's customer an action was for: its run's or its session's external user. */
async function actionCustomer(
    supabase: ReturnType<typeof createAdminClient>,
    action: { run_id?: string | null; session_id?: string | null },
): Promise<string | null> {
    if (action.run_id) {
        const { data } = await supabase.from('embedded_runs').select('external_user_id').eq('id', action.run_id).maybeSingle();
        return (data as { external_user_id?: string | null } | null)?.external_user_id ?? null;
    }
    if (action.session_id) {
        const { data } = await supabase.from('sessions').select('external_user_id').eq('id', action.session_id).maybeSingle();
        return (data as { external_user_id?: string | null } | null)?.external_user_id ?? null;
    }
    return null;
}

async function dispatchExecution(
    supabase: ReturnType<typeof createAdminClient>,
    action: { id: string; tool_name: string; status?: string; run_id?: string | null; sanitized_arguments: Record<string, unknown>; approval_policy: Record<string, unknown>; execution_key: string; project_id: string; tenant_id?: string | null; session_id?: string | null; turn_number?: number | null },
    organizationId: string,
    /** The approving key's environment, for the customer's usage (a run's own environment wins). */
    environment = 'production',
): Promise<{ result: Record<string, unknown> }> {
    // A run's action bills in the run's environment (the key that started
    // it), not the approving key's.
    if (action.run_id) {
        const { data: runRow } = await supabase.from('embedded_runs').select('environment').eq('id', action.run_id).maybeSingle();
        environment = (runRow as { environment?: string } | null)?.environment === 'test' ? 'test' : 'production';
    }
    const policy = action.approval_policy ?? {};
    const connectionId = (policy.connection_id as string | undefined) ?? (action.sanitized_arguments._connection_id as string | undefined);
    const tool = action.tool_name.toLowerCase();

    // An imported operation (policy.op) is dispatched as itself even when its name mentions gmail.
    // So is a managed connector's tool (policy.managed_tool), which runs below.
    const isImportedOp = Boolean(policy.op) || Boolean(policy.managed_tool);
    if (!isImportedOp && (tool === 'gmail.send' || tool === 'gmail/send' || (tool.includes('gmail') && connectionId))) {
        if (!connectionId) throw new Error('No connection bound to this Gmail action');
        const { data: conn } = await supabase.from('tool_connections').select('*').eq('project_id', action.project_id).eq('id', dePrefixId(connectionId)).maybeSingle();
        if (!conn) throw new Error('Bound connection not found in this project');
        const c = conn as { id: string; encrypted_access_ref: string | null; encrypted_refresh_ref: string | null; expires_at: string | null; connector_slug: string };
        const { data: connector } = await supabase.from('connectors').select('oauth_config').eq('slug', c.connector_slug).maybeSingle();
        const args = action.sanitized_arguments as { to?: string; subject?: string; body?: string };
        const out = await executeGmailSend(supabase as never, {
            connection: c,
            organizationId,
            connectorConfig: ((connector?.oauth_config ?? {}) as Record<string, unknown>),
            input: { to: args.to ?? '', subject: args.subject ?? '', body: (args.body as string) ?? '' },
            executionKey: action.execution_key,
        });
        return { result: { message_id: out.message_id, tool: action.tool_name } };
    }

    // A managed connector's tool (policy.managed_tool): run by Cencori on the connection owner's
    // account, charged once per action (the action id is the charge's reference).
    const managedTool = policy.managed_tool as string | undefined;
    if (managedTool && connectionId) {
        const { data: conn } = await supabase.from('tool_connections').select('id, project_id, status, metadata, owner_type, tenant_id, external_user_id').eq('project_id', action.project_id).eq('id', dePrefixId(connectionId)).maybeSingle();
        if (!conn) throw new Error('Bound connection not found in this project');
        const { managedStateOf, connectionOwner, runManagedTool } = await import('@/lib/embedded/managed-connectors');
        const state = managedStateOf((conn as { metadata?: unknown }).metadata);
        if (!state) throw new Error('The bound connection is no longer a managed connection');
        if ((conn as { status?: string }).status !== 'active') throw new Error('The bound connection is not active; sign the account in again');
        const out = await runManagedTool({
            organizationId,
            owner: connectionOwner(conn as { project_id: string; owner_type?: string; tenant_id?: string | null; external_user_id?: string | null }),
            state,
            tool: managedTool,
            args: action.sanitized_arguments,
            reference: `action:${action.id}`,
            endUser: { projectId: action.project_id, externalUserId: await actionCustomer(supabase, action), environment },
        });
        if (!out.ok) throw new Error(out.error);
        return { result: { tool: action.tool_name, operation: (policy.operation as string | undefined) ?? managedTool, output: out.data } };
    }

    // Hosted-name / MCP binding signatures are computed before dispatch so the
    // generic-HTTP branch can exclude them explicitly.
    const mcpServerId = policy.mcp_server_id as string | undefined;
    const hosted = parseMcpHostedToolName(action.tool_name);

    // Connection-bound dispatch: `generic-http` relays (policy.connection_id +
    // sanitized path) or imported connector operations (policy.op) — the bound
    // credential is injected as Bearer and never leaves the dispatch path;
    // egress policy applies to the base host first.
    const genericConnId = (policy.connection_id as string | undefined) ?? (action.sanitized_arguments._connection_id as string | undefined);
    const opSpec = policy.op as { name: string; method?: string; path?: string } | undefined;
    if (genericConnId && (isImportedOp || !tool.includes('gmail')) && !mcpServerId && !hosted) {
        const { data: gConn } = await supabase.from('tool_connections').select('*').eq('project_id', action.project_id).eq('id', dePrefixId(genericConnId)).maybeSingle();
        if (gConn && (((gConn as { connector_slug?: string }).connector_slug === 'generic-http') || opSpec)) {
            const g = gConn as { connector_slug?: string; metadata?: Record<string, unknown> };
            const gMetadata = g.metadata ?? {};
            // Live imported operation wins over the creation-time copy; fall
            // back to the frozen op spec when the catalog moved on.
            const importedOps = ((gMetadata.operations ?? []) as Array<{ name: string; method: string; path: string }>);
            const liveOp = opSpec ? importedOps.find((op) => op.name === opSpec.name) : undefined;
            const opMethod = (liveOp?.method ?? opSpec?.method ?? '').toUpperCase();
            const opPath = liveOp?.path ?? opSpec?.path ?? (action.sanitized_arguments as { path?: string }).path ?? '';
            if (opSpec && !opMethod) throw new Error(`Connector operation '${opSpec.name}' is no longer imported on this connection`);
            const base = (gMetadata.base_url as string | undefined) ?? action.approval_policy.base_url as string | undefined;
            if (!base) throw new Error('Connection metadata.base_url is required for connector HTTP calls');
            const { assertSafeOutboundUrl } = await import('@/lib/security/outbound-url');
            assertSafeOutboundUrl(base);
            const { resolveActionNetworkPolicy, checkEgress } = await import('@/lib/embedded/net-policy');
            const netPolicy = await resolveActionNetworkPolicy(supabase as never, { project_id: action.project_id, run_id: (action as { run_id?: string | null }).run_id ?? null, approval_policy: action.approval_policy });
            const egress = await checkEgress(base, netPolicy);
            if (!egress.allowed) {
                throw new Error(`Network policy denied HTTP egress to ${egress.host ?? 'unknown host'}: ${egress.reason}`);
            }
            const { data: gConnector } = await supabase.from('connectors').select('oauth_config').eq('slug', (g.connector_slug ?? 'generic-http')).maybeSingle();
            const httpArgs = action.sanitized_arguments as { method?: string; path?: string; query?: Record<string, string>; headers?: Record<string, string>; body?: unknown };
            const { executeConnectorHttp } = await import('@/lib/embedded/tool-executor');
            const input = opSpec
                ? { method: opMethod as 'GET' | undefined, path: opPath, query: httpArgs.query, headers: httpArgs.headers, body: httpArgs.body }
                : { method: httpArgs.method as 'GET' | undefined, path: opPath, query: httpArgs.query, headers: httpArgs.headers, body: httpArgs.body };
            const out = await executeConnectorHttp(supabase, {
                connection: gConn as { id: string; connector_slug?: string; encrypted_access_ref: string | null; encrypted_refresh_ref: string | null; expires_at: string | null },
                organizationId,
                connectorConfig: { ...((gConnector?.oauth_config ?? {}) as Record<string, unknown>), base_url: base },
                input,
                executionKey: action.execution_key,
            });
            return {
                result: opSpec
                    ? { tool: action.tool_name, operation: opSpec.name, status: out.status, output: out.body }
                    : { tool: action.tool_name, status: out.status, output: out.body },
            };
        }
        if (!gConn) throw new Error('Bound connection not found in this project');
    }

    const mcpBranch = mcpServerId || tool.startsWith('mcp.') || hosted;
    if (mcpBranch) {
        // Explicit server binding wins; otherwise resolve a hosted
        // `mcp__<server>__<tool>` name against this project's servers.
        let sid = mcpServerId ? dePrefixId(mcpServerId) : null;
        let mcpTool = (policy.mcp_tool as string) || (hosted ? hosted.tool : action.tool_name.replace(/^mcp\./, ''));
        if (!sid && hosted) {
            const { data: servers } = await supabase.from('mcp_servers').select('id, url').eq('project_id', action.project_id).eq('status', 'active');
            const match = ((servers ?? []) as Array<{ id: string }>)
                .map((s) => s.id as string)
                .filter((id) => id.replace(/-/g, '').toLowerCase().startsWith(hosted.serverShort.toLowerCase()));
            if (match.length !== 1) throw new Error('MCP server for this tool call is ambiguous or missing in this project');
            sid = match[0];
            mcpTool = hosted.tool;
        }
        const { data: server } = sid
            ? await supabase.from('mcp_servers').select('*').eq('project_id', action.project_id).eq('id', sid).maybeSingle()
            : { data: null };
        if (!server) throw new Error('MCP server not found in this project');
        const s = server as { id: string; url: string; transport?: string; auth_connection_id?: string | null };
        // Default-deny egress: the effective version ∩ installation network
        // policy must allowlist the server host (plus outbound safety).
        const { resolveActionNetworkPolicy, checkEgress } = await import('@/lib/embedded/net-policy');
        const netPolicy = await resolveActionNetworkPolicy(supabase as never, { project_id: action.project_id, run_id: (action as { run_id?: string | null }).run_id ?? null, approval_policy: action.approval_policy });
        const egress = await checkEgress(s.url, netPolicy);
        if (!egress.allowed) {
            throw new Error(`Network policy denied MCP egress to ${egress.host ?? 'unknown host'}: ${egress.reason}`);
        }
        // Same authenticated client as discovery: project-scoped credential,
        // modern stateless transport with legacy session fallback.
        const { mcpAuthHeaders, callMcpTool, mcpIdentityHeaders } = await import('@/lib/embedded/mcp');
        // Signed end-user identity context: customer-facing tenant id and the
        // originating run's external_user_id (when the action is run-scoped).
        let tenantExternalId: string | null = null;
        if (action.tenant_id) {
            const { data: tenantRow } = await supabase.from('platform_tenants').select('external_id').eq('id', action.tenant_id).maybeSingle();
            tenantExternalId = (tenantRow as { external_id?: string | null } | null)?.external_id ?? null;
        }
        let externalUserId: string | null = null;
        if (action.run_id) {
            const { data: runRow } = await supabase.from('embedded_runs').select('external_user_id').eq('id', action.run_id).maybeSingle();
            externalUserId = (runRow as { external_user_id?: string | null } | null)?.external_user_id ?? null;
        }
        const headers = {
            ...(await mcpAuthHeaders(supabase as never, action.project_id, organizationId, s.auth_connection_id ?? null)),
            ...(await mcpIdentityHeaders(supabase as never, s.id, organizationId, {
                projectId: action.project_id,
                tool: action.tool_name,
                tenantId: action.tenant_id ? tenantExternalId : null,
                externalUserId,
                runId: action.run_id ?? null,
                sessionId: action.session_id ?? null,
                turnNumber: action.turn_number ?? null,
            })),
        };
        const output = await callMcpTool({ url: s.url, headers, transport: s.transport === 'sse' ? 'sse' : 'streamable-http', tool: mcpTool, args: action.sanitized_arguments });
        // A call to a connected MCP server is priced per call (lib/billing/platform-pricing.ts).
        const { chargePlatformUsageLater } = await import('@/lib/billing/platform-pricing');
        const { mcpToolPlatformUsage } = await import('@/lib/embedded/agent-mcp');
        const customer = externalUserId ?? await actionCustomer(supabase, action);
        chargePlatformUsageLater({
            ...mcpToolPlatformUsage(s as { name?: string; url: string }, organizationId, action.project_id, `mcp:action:${action.id}`),
            endUserId: customer,
            environment,
        });
        return { result: { tool: action.tool_name, output: output ?? null, egress: { host: egress.host, allowed: true } } };
    }

    // Session-backed or manual actions: approval recorded; execution happens via the session resume path.
    return { result: { tool: action.tool_name, approved: true, executed: false } };
}

// POST /v1/actions/:actionId/approve — idempotent; executes once under execution_key.
//
// For a call to one of the caller's own tools on a run (approval_policy.runs_on
// 'client'), the body carries the tool's result: { output }. Cencori runs
// nothing; the output is recorded and the waiting run carries on.
//
// Delivery semantics: single-claim, at-most-once dispatch with
// reconciliation — NOT true exactly-once external delivery. Exactly one
// approver wins the pending → approved claim; that winner dispatches once.
// But a crash after the external send and before the result write leaves an
// ambiguous state (sent upstream, recorded as approved-not-executed), and
// Gmail does not accept our execution_key as upstream idempotency. Operators:
// on ambiguous actions, check the upstream outbox (Gmail sent folder / MCP
// server logs) before creating a replacement action with a new key.
export async function POST(req: NextRequest, ctx: { params: Promise<{ actionId: string }> }) {
    const requestId = crypto.randomUUID();
    const validation = await validateGatewayRequest(req);
    if (!validation.success) return validation.response;
    if (validation.context.keyType !== 'secret') return addGatewayHeaders(embeddedError(403, 'secret_key_required', 'This operation requires a secret project key', { requestId }), { requestId });
    const { actionId } = await ctx.params;
    const supabase = createAdminClient();
    const { data } = await supabase.from('actions').select('*').eq('project_id', validation.context.projectId).eq('id', dePrefixId(actionId)).maybeSingle();
    if (!data) return addGatewayHeaders(embeddedError(404, 'invalid_request_error', 'Action not found', { requestId }), { requestId });
    const action = data as {
        id: string; tool_name: string; status: string; expires_at: string | null;
        sanitized_arguments: Record<string, unknown>; approval_policy: Record<string, unknown>;
        execution_key: string; project_id: string; result: Record<string, unknown> | null;
        tenant_id: string | null; run_id: string | null; session_id: string | null; turn_number: number | null;
    };

    if (action.expires_at && Date.parse(action.expires_at) <= Date.now() && action.status === 'pending') {
        await supabase.from('actions').update({ status: 'expired' }).eq('id', action.id);
        await emitEmbeddedEvent(action.project_id, 'action.expired', actionEventData(action));
        return addGatewayHeaders(embeddedError(410, 'action_expired', 'Action expired', { requestId }), { requestId });
    }
    // Idempotent replay: already-approved/executed returns the recorded outcome (no duplicate execution).
    if (action.status === 'approved' || action.status === 'executed') {
        return addGatewayHeaders(NextResponse.json({ id: withPrefix('act', action.id), status: action.status, result: action.result ?? null, deduped: true }), { requestId });
    }
    if (action.status !== 'pending') {
        return addGatewayHeaders(embeddedError(409, 'invalid_request_error', `Cannot approve action in status ${action.status}`, { requestId }), { requestId });
    }

    let body: { approved_by?: string; output?: unknown } = {};
    try {
        body = await req.json().catch(() => ({}));
    } catch {
        body = {};
    }
    const runsOnClient = (action.approval_policy as { runs_on?: string } | null)?.runs_on === 'client';
    let clientOutput: string | null = null;
    if (runsOnClient) {
        if (body.output === undefined || body.output === null) {
            return addGatewayHeaders(embeddedError(400, 'missing_output', 'This call is to one of your own tools: run it and send its result as output', { requestId, param: 'output' }), { requestId });
        }
        clientOutput = typeof body.output === 'string' ? body.output : JSON.stringify(body.output);
        if (Buffer.byteLength(clientOutput, 'utf8') > CLIENT_OUTPUT_MAX_BYTES) {
            return addGatewayHeaders(embeddedError(413, 'output_too_large', 'output can be up to 1 MiB', { requestId, param: 'output' }), { requestId });
        }
    }

    // Atomic claim: exactly one approver moves pending → approved. The
    // conditional update MUST verify a row was actually updated — concurrent
    // approvers serialize here and losers fall into the re-read below instead
    // of dispatching a duplicate side effect.
    const { data: claimed, error: claimError } = await supabase
        .from('actions')
        .update({ status: 'approved', approved_by: body.approved_by ?? null, resolved_at: new Date().toISOString() })
        .eq('id', action.id)
        .eq('status', 'pending')
        .select('id, status')
        .maybeSingle();
    if (claimError || !claimed) {
        const { data: current } = await supabase.from('actions').select('status, result').eq('id', action.id).maybeSingle();
        const currentStatus = (current as { status?: string } | null)?.status;
        if (currentStatus === 'approved' || currentStatus === 'executed') {
            return addGatewayHeaders(NextResponse.json({ id: withPrefix('act', action.id), status: currentStatus, result: (current as { result?: unknown }).result ?? null, deduped: true }), { requestId });
        }
        if (currentStatus === 'expired') {
            return addGatewayHeaders(embeddedError(410, 'action_expired', 'Action expired', { requestId }), { requestId });
        }
        return addGatewayHeaders(embeddedError(409, 'concurrent_modification', 'Action was already resolved by another approver', { requestId }), { requestId });
    }
    await emitEmbeddedEvent(action.project_id, 'action.approved', { ...actionEventData(action), approved_by: body.approved_by ?? null });

    if (runsOnClient) {
        const safety = toolResultSafety(action.id, clientOutput);
        const result = { tool: action.tool_name, output: clientOutput, safety };
        await supabase.from('actions').update({ status: 'executed', result, resolved_at: new Date().toISOString() }).eq('id', action.id);
        await emitEmbeddedEvent(action.project_id, 'action.executed', { ...actionEventData(action), safety });
        resumeWaitingRun(action.run_id);
        return addGatewayHeaders(NextResponse.json({ id: withPrefix('act', action.id), status: 'executed', result: { tool: action.tool_name, received: true, safety } }), { requestId });
    }

    try {
        const dispatched = await dispatchExecution(supabase, { ...action, status: 'approved' }, validation.context.organizationId, validation.context.environment);
        const executed = (dispatched.result as { executed?: boolean }).executed !== false && (dispatched.result as { approved?: boolean }).approved !== true;
        // What came back from outside carries the same injection verdict as the caller's own tools.
        const result = executed && 'output' in dispatched.result
            ? { ...dispatched.result, safety: toolResultSafety(action.id, dispatched.result.output) }
            : dispatched.result;
        await supabase.from('actions').update({ status: executed ? 'executed' : 'approved', result, resolved_at: new Date().toISOString() }).eq('id', action.id);
        // Approved without a dispatch (nothing for Cencori to run): 'action.approved' already went out.
        if (executed) await emitEmbeddedEvent(action.project_id, 'action.executed', { ...actionEventData(action), ...(result.safety ? { safety: result.safety } : {}) });
        resumeWaitingRun(action.run_id);
        return addGatewayHeaders(NextResponse.json({ id: withPrefix('act', action.id), status: executed ? 'executed' : 'approved', result }), { requestId });
    } catch (e) {
        const message = e instanceof Error ? e.message : 'Execution failed';
        await supabase.from('actions').update({ status: 'failed', error: message.slice(0, 1000) }).eq('id', action.id);
        await emitEmbeddedEvent(action.project_id, 'action.failed', { ...actionEventData(action), error: message.slice(0, 300) });
        resumeWaitingRun(action.run_id);
        return addGatewayHeaders(embeddedError(502, 'invalid_request_error', message, { requestId }), { requestId });
    }
}

/**
 * The injection verdict on a tool result, kept on the action as result.safety.
 * A flagged result reaches the agent fenced off as data when its run carries
 * on, and is recorded as a security incident then.
 */
function toolResultSafety(actionId: string, output: unknown): { flagged: boolean; injection_risk: number; patterns: string[] } {
    const text = typeof output === 'string' ? output : JSON.stringify(output ?? null);
    const verdict = checkToolResult(actionId, text);
    return { flagged: verdict.flagged, injection_risk: verdict.injection_risk, patterns: verdict.patterns };
}

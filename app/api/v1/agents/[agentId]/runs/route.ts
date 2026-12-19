import { NextRequest, NextResponse } from 'next/server';
import { gateEndUser } from '@/lib/end-user-billing';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { validateGatewayRequest, addGatewayHeaders, handleCorsPreFlight } from '@/lib/gateway-middleware';
import { embeddedError, dePrefixId, withPrefix, getIdempotencyKey } from '@/lib/embedded/http';
import { resolveAgentRuntimeConfig } from '@/lib/embedded/agents';
import { appendRunEvent, canTransition } from '@/lib/embedded/runs';
import { scheduleEmbeddedWebhook } from '@/lib/embedded/dispatch-webhook';
import { decodeRunRequest, encodeRunRequest, isRunResponseFormat, sameRunRequestBody } from '@/lib/embedded/run-request';
import { validateRunSchemaDefinition } from '@/lib/embedded/json-schema';
import { waitUntil } from '@vercel/functions';
import crypto from 'crypto';
import { executeRun, executeRunStream, serializeRun, type StreamEmit } from '@/lib/embedded/run-execution';

export async function OPTIONS() {
    return handleCorsPreFlight();
}

// Opaque keyset cursor over (created_at, id). Raw-timestamp cursors are
// accepted for compatibility (no id tiebreaker there).
function encodeRunCursor(createdAt: string, id: string): string {
    return Buffer.from(JSON.stringify({ c: createdAt, i: id }), 'utf8').toString('base64url');
}

function parseRunCursor(raw: string | null): { cursor: { createdAt: string; id: string | null } } | { error: string } | null {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { c?: unknown; i?: unknown };
        if (parsed && typeof parsed.c === 'string' && parsed.c) {
            return { cursor: { createdAt: parsed.c, id: typeof parsed.i === 'string' && parsed.i ? parsed.i : null } };
        }
    } catch {
        // Not an opaque cursor — fall through to legacy handling below.
    }
    if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) return { cursor: { createdAt: raw, id: null } };
    return { error: 'Invalid cursor' };
}

// GET /v1/agents/:agentId/runs — paginated run history for one agent.
// Covers queued, cancelled, and pre-inference failed runs that usage rows
// cannot supply.
export async function GET(req: NextRequest, ctx: { params: Promise<{ agentId: string }> }) {
    const requestId = crypto.randomUUID();
    const validation = await validateGatewayRequest(req);
    if (!validation.success) return validation.response;
    if (validation.context.keyType !== 'secret') return addGatewayHeaders(embeddedError(403, 'secret_key_required', 'This operation requires a secret project key', { requestId }), { requestId });
    const { agentId } = await ctx.params;
    const supabase = createAdminClient();
    const { data: agent } = await supabase.from('agents').select('id, project_id').eq('id', agentId).maybeSingle();
    if (!agent || (agent.project_id as string) !== validation.context.projectId) {
        return addGatewayHeaders(embeddedError(404, 'invalid_request_error', 'Agent not found', { requestId }), { requestId });
    }
    const url = new URL(req.url);
    const limit = Math.min(100, Math.max(1, Number.parseInt(url.searchParams.get('limit') ?? '20', 10) || 20));
    const parsedCursor = parseRunCursor(url.searchParams.get('cursor'));
    if (parsedCursor && 'error' in parsedCursor) return addGatewayHeaders(embeddedError(400, 'invalid_request_error', parsedCursor.error, { requestId }), { requestId });
    let query = supabase
        .from('embedded_runs')
        .select('*')
        .eq('project_id', validation.context.projectId)
        .eq('agent_id', agentId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(limit + 1);
    if (parsedCursor && 'cursor' in parsedCursor && parsedCursor.cursor) {
        const { createdAt, id } = parsedCursor.cursor;
        query = id
            ? query.or(`created_at.lt.${createdAt},and(created_at.eq.${createdAt},id.lt.${id})`)
            : query.lt('created_at', createdAt);
    }
    const { data, error } = await query;
    if (error) return addGatewayHeaders(embeddedError(500, 'invalid_request_error', error.message, { requestId }), { requestId });
    const rows = (data ?? []) as Record<string, unknown>[];
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    return addGatewayHeaders(
        NextResponse.json({
            data: page.map((r) => serializeRun(r)),
            next_cursor: hasMore && last ? encodeRunCursor(last.created_at as string, last.id as string) : null,
        }),
        { requestId },
    );
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ agentId: string }> }) {
    const requestStartedAt = Date.now();
    const requestId = crypto.randomUUID();
    const validation = await validateGatewayRequest(req);
    if (!validation.success) return validation.response;
    if (validation.context.keyType !== 'secret') return addGatewayHeaders(embeddedError(403, 'secret_key_required', 'This operation requires a secret project key', { requestId }), { requestId });
    const { agentId } = await ctx.params;
    const supabase = createAdminClient();

    const { data: agent } = await supabase.from('agents').select('id, project_id, is_active').eq('id', agentId).maybeSingle();
    if (!agent || (agent.project_id as string) !== validation.context.projectId) {
        return addGatewayHeaders(embeddedError(404, 'invalid_request_error', 'Agent not found', { requestId }), { requestId });
    }
    // Paused agents admit no new work. Installation/tenant gates below cover
    // bound runs; this covers direct (unbound) runs.
    if ((agent.is_active as boolean | null) === false) {
        return addGatewayHeaders(embeddedError(403, 'agent_disabled', 'Agent is disabled', { requestId }), { requestId });
    }

    let body: { installation_id?: string; tenant_id?: string; external_user_id?: string; mode?: string; input?: unknown; response_format?: unknown; session_id?: string; tools?: unknown };
    try {
        body = await req.json();
    } catch {
        return addGatewayHeaders(embeddedError(400, 'invalid_request_error', 'Invalid JSON body', { requestId }), { requestId });
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return addGatewayHeaders(embeddedError(400, 'invalid_request_error', 'Run request must be a JSON object', { requestId }), { requestId });
    }

    if (body.response_format !== undefined && !isRunResponseFormat(body.response_format)) {
        return addGatewayHeaders(embeddedError(400, 'invalid_request_error', 'response_format must contain a json_schema object', { requestId, param: 'response_format' }), { requestId });
    }
    if (isRunResponseFormat(body.response_format)) {
        const schemaErrors = validateRunSchemaDefinition(body.response_format.json_schema.schema);
        if (schemaErrors.length > 0) {
            return addGatewayHeaders(embeddedError(400, 'invalid_request_error', schemaErrors[0], { requestId, param: 'response_format.json_schema.schema' }), { requestId });
        }
    }
    const input = body.input ?? {};
    if (Buffer.byteLength(JSON.stringify(input), 'utf8') > 65_536) {
        return addGatewayHeaders(embeddedError(413, 'input_too_large', 'Run input exceeds the 64 KiB limit', { requestId, param: 'input' }), { requestId });
    }
    // The caller's own tools: the run waits for their output (lib/embedded/run-client-tools.ts).
    const { checkClientTools } = await import('@/lib/embedded/run-client-tools');
    const clientTools = checkClientTools(body.tools);
    if (!clientTools.ok) {
        return addGatewayHeaders(embeddedError(400, 'invalid_request_error', clientTools.message, { requestId, param: 'tools' }), { requestId });
    }
    const persistedRequest = encodeRunRequest(input, body.response_format as ReturnType<typeof decodeRunRequest>['responseFormat'], body.mode ?? 'background', clientTools.tools);

    const idempotencyKey = getIdempotencyKey(req.headers);
    if (idempotencyKey) {
        const { data: existing } = await supabase.from('embedded_runs').select('*').eq('project_id', validation.context.projectId).eq('idempotency_key', idempotencyKey).maybeSingle();
        if (existing) {
            const stored = (existing as { input_ref: unknown }).input_ref;
            // Stable comparison: jsonb round-trips do not preserve key order,
            // so plain JSON.stringify can falsely report identical bodies as
            // different (see SDK 1.7.2 retest finding 1).
            if (!sameRunRequestBody(stored, persistedRequest)) {
                return addGatewayHeaders(embeddedError(409, 'idempotency_conflict', 'Idempotency key already used with a different body', { requestId }), { requestId });
            }
            return addGatewayHeaders(NextResponse.json(serializeRun(existing as Record<string, unknown>)), { requestId });
        }
    }

    // Resolve tenant + installation scope.
    let tenantId: string | null = null;
    let installationId: string | null = null;
    let installationVersionId: string | null = null;
    let installationUpdateChannel: string | null = null;
    if (body.installation_id) {
        const { data: ins } = await supabase.from('agent_installations').select('id, tenant_id, agent_id, agent_version_id, update_channel, status').eq('project_id', validation.context.projectId).eq('id', dePrefixId(body.installation_id)).maybeSingle();
        if (!ins || (ins.agent_id as string) !== agentId) {
            return addGatewayHeaders(embeddedError(404, 'installation_not_found', 'Installation not found for agent', { requestId }), { requestId });
        }
        if ((ins.status as string) !== 'active') {
            return addGatewayHeaders(embeddedError(409, 'invalid_request_error', 'Installation is not active', { requestId }), { requestId });
        }
        installationId = (ins.id as string);
        tenantId = (ins.tenant_id as string);
        installationVersionId = (ins.agent_version_id as string | null) ?? null;
        installationUpdateChannel = (ins.update_channel as string | null) ?? null;
    } else if (body.tenant_id) {
        const raw = dePrefixId(body.tenant_id);
        const { data: tenant } = await supabase.from('platform_tenants').select('id, status').eq('project_id', validation.context.projectId).eq('id', raw).maybeSingle();
        const t = tenant ?? (await supabase.from('platform_tenants').select('id, status').eq('project_id', validation.context.projectId).eq('external_id', body.tenant_id).maybeSingle()).data;
        if (!t) return addGatewayHeaders(embeddedError(404, 'tenant_not_found', 'Tenant not found', { requestId }), { requestId });
        tenantId = (t.id as string);
    }

    // Suspended tenants accept no new work (deletion/suspension propagation).
    if (tenantId) {
        const { data: tenantRow } = await supabase.from('platform_tenants').select('status').eq('id', tenantId).maybeSingle();
        if (!tenantRow || (tenantRow.status as string) !== 'active') {
            return addGatewayHeaders(embeddedError(403, 'tenant_suspended', 'Tenant is not active', { requestId }), { requestId });
        }
    }
    const runtime = await resolveAgentRuntimeConfig(supabase as never, {
        agentId,
        installationVersionId,
        updateChannel: installationUpdateChannel,
    });

    const mode = body.mode ?? 'background';
    if (!['sync', 'background', 'streaming'].includes(mode)) {
        return addGatewayHeaders(embeddedError(400, 'invalid_request_error', 'Invalid mode', { requestId }), { requestId });
    }

    // M4: fair scheduling — per-scope rate + concurrency caps before enqueue.
    {
        const tier = (validation.context.tier as import('@/lib/entitlements').SubscriptionTier) ?? 'free';
        const { checkRunRate, checkRunConcurrency } = await import('@/lib/embedded/limits');
        const scopeKey = installationId ?? tenantId ?? validation.context.projectId;
        const rate = await checkRunRate(scopeKey, tier);
        if (!rate.ok) {
            const res = embeddedError(429, rate.code, rate.message, { requestId });
            if (rate.retryAfterSeconds) res.headers.set('Retry-After', String(rate.retryAfterSeconds));
            return addGatewayHeaders(res, { requestId });
        }
        const [concurrency, budget] = await Promise.all([
            checkRunConcurrency(supabase as never, installationId, tenantId, tier),
            (await import('@/lib/embedded/budgets')).enforceSpendGate(supabase as never, { projectId: validation.context.projectId, tenantId, installationId, agentId }),
        ]);
        if (!concurrency.ok) {
            const res = embeddedError(429, concurrency.code, concurrency.message, { requestId });
            res.headers.set('Retry-After', '1');
            return addGatewayHeaders(res, { requestId });
        }
        if (!budget.ok) {
            return addGatewayHeaders(embeddedError(budget.status, budget.code, budget.message, { requestId }), { requestId });
        }
    }

    // A project that charges its customers runs agents only for a named customer within their plan
    // (`external_user_id`, else the X-Cencori-User-Id header). No model check: the agent picks its model.
    const endUserRefusal = await gateEndUser(validation.context, { bodyUser: body.external_user_id });
    if (endUserRefusal) {
        const res = embeddedError(endUserRefusal.status, endUserRefusal.code, endUserRefusal.message, { requestId });
        if (endUserRefusal.retryAfterSeconds != null) res.headers.set('Retry-After', String(endUserRefusal.retryAfterSeconds));
        return addGatewayHeaders(res, { requestId });
    }

    const { data: run, error } = await supabase
        .from('embedded_runs')
        .insert({
            project_id: validation.context.projectId,
            tenant_id: tenantId,
            external_user_id: body.external_user_id ?? validation.context.billedEndUserId ?? null,
            environment: validation.context.environment === 'test' ? 'test' : 'production',
            agent_id: agentId,
            agent_version_id: runtime.versionId,
            installation_id: installationId,
            session_id: body.session_id ?? null,
            status: 'queued',
            input_ref: persistedRequest,
            idempotency_key: idempotencyKey,
        })
        .select('*')
        .single();
    if (error || !run) {
        if (error?.code === '23505' && idempotencyKey) {
            const { data: existing } = await supabase.from('embedded_runs').select('*').eq('project_id', validation.context.projectId).eq('idempotency_key', idempotencyKey).maybeSingle();
            if (existing) {
                const stored = (existing as { input_ref: unknown }).input_ref;
                if (!sameRunRequestBody(stored, persistedRequest)) {
                    return addGatewayHeaders(embeddedError(409, 'idempotency_conflict', 'Idempotency key already used with a different body', { requestId }), { requestId });
                }
                return addGatewayHeaders(NextResponse.json(serializeRun(existing as Record<string, unknown>)), { requestId });
            }
        }
        return addGatewayHeaders(embeddedError(500, 'invalid_request_error', error?.message ?? 'Failed to create run', { requestId }), { requestId });
    }
    const runRow = run as Record<string, unknown>;
    await appendRunEvent(supabase as never, runRow.id as string, 'run.queued', { run_id: runRow.id, mode });
    scheduleEmbeddedWebhook(validation.context.projectId, 'run.queued', { run_id: runRow.id, agent_id: agentId, mode });
    console.info('[EmbeddedRun] submission timing', {
        runId: runRow.id,
        mode,
        admissionMs: Date.now() - requestStartedAt,
    });

    if (mode === 'sync') {
        await executeRun(runRow.id as string);
        const { data: done } = await supabase.from('embedded_runs').select('*').eq('id', runRow.id as string).single();
        return addGatewayHeaders(NextResponse.json(serializeRun((done ?? run) as Record<string, unknown>), { status: 201 }), { requestId });
    }
    if (mode === 'streaming') {
        // Word-by-word delivery: the run executes inline while deltas stream.
        // Billing, metering, and the terminal row are identical to sync mode.
        // Note: serverless execution time caps bound long streams; poll the
        // run row for completion on disconnect — the run keeps going.
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
            async start(controller) {
                const emit: StreamEmit = (event, data) => {
                    try {
                        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
                    } catch {
                        // Client went away mid-stream; execution continues and
                        // stays pollable via GET /v1/runs/:id.
                    }
                };
                emit('run.queued', { run_id: withPrefix('run', runRow.id as string), agent_id: agentId, mode: 'streaming' });
                try {
                    await executeRunStream(runRow.id as string, emit);
                } catch (e) {
                    emit('run.failed', { run_id: withPrefix('run', runRow.id as string), error: e instanceof Error ? e.message.slice(0, 500) : 'Run failed' });
                }
                try {
                    controller.enqueue(encoder.encode('data: [DONE]\n\n'));
                } catch {
                    // Client already gone.
                }
                try {
                    controller.close();
                } catch {
                    // Already closed.
                }
            },
            cancel() {
                // Disconnects never cancel the run: it keeps executing and
                // remains pollable. Cancel explicitly to stop it.
            },
        });
        const res = new NextResponse(stream, {
            headers: {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache, no-transform',
                Connection: 'keep-alive',
                'X-Accel-Buffering': 'no',
            },
        });
        return addGatewayHeaders(res, { requestId });
    }
    void canTransition;
    waitUntil(executeRun(runRow.id as string));
    return addGatewayHeaders(NextResponse.json(serializeRun(runRow), { status: 202 }), { requestId });
}

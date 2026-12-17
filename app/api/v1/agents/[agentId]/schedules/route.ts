/**
 * GET  /v1/agents/:agentId/schedules   This agent's schedules.
 * POST /v1/agents/:agentId/schedules   Run the agent on a schedule:
 *   { cron: "0 8 * * *", timezone?: "Africa/Lagos", input?, name?, metadata?,
 *     tenant_id?, installation_id?, external_user_id?, max_retries?: 0-3, enabled?, tools? }
 * tools: the caller's own tools; a call to one makes the run wait for its output.
 * Runs start within about ten minutes of their time (lib/embedded/run-schedules.ts).
 */
import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { validateGatewayRequest, addGatewayHeaders, handleCorsPreFlight } from '@/lib/gateway-middleware';
import { embeddedError, dePrefixId } from '@/lib/embedded/http';
import { serializeSchedule, type ScheduleRow } from '@/lib/embedded/run-schedules';
import { checkScheduleFields, scheduleNext } from '@/lib/embedded/schedule-input';

/** Schedules per project: enough for one per end user of a busy app. */
const MAX_SCHEDULES_PER_PROJECT = 10_000;

export async function OPTIONS() {
    return handleCorsPreFlight();
}

async function auth(req: NextRequest, agentId: string) {
    const requestId = crypto.randomUUID();
    const validation = await validateGatewayRequest(req);
    if (!validation.success) return { response: validation.response };
    if (validation.context.keyType !== 'secret') return { response: addGatewayHeaders(embeddedError(403, 'secret_key_required', 'This operation requires a secret project key', { requestId }), { requestId }) };
    const db = createAdminClient();
    const { data: agent } = await db.from('agents').select('id, project_id').eq('id', agentId).maybeSingle();
    if (!agent || (agent.project_id as string) !== validation.context.projectId) {
        return { response: addGatewayHeaders(embeddedError(404, 'invalid_request_error', 'Agent not found', { requestId }), { requestId }) };
    }
    return { requestId, db, projectId: validation.context.projectId };
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ agentId: string }> }) {
    const { agentId } = await ctx.params;
    const a = await auth(req, agentId);
    if ('response' in a) return a.response;
    const externalUserId = req.nextUrl.searchParams.get('external_user_id');
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.nextUrl.searchParams.get('limit') ?? '100', 10) || 100));
    // Newest first; the cursor is the last row's created_at and id, so schedules made in the same instant aren't skipped.
    const after = decodeScheduleCursor(req.nextUrl.searchParams.get('cursor'));
    if (after === 'invalid') return addGatewayHeaders(embeddedError(400, 'invalid_cursor', 'cursor is not one this endpoint returned', { requestId: a.requestId, param: 'cursor' }), { requestId: a.requestId });
    let query = a.db.from('agent_run_schedules').select('*').eq('project_id', a.projectId).eq('agent_id', agentId);
    if (externalUserId) query = query.eq('external_user_id', externalUserId);
    if (after) query = query.or(`created_at.lt.${after.createdAt},and(created_at.eq.${after.createdAt},id.lt.${after.id})`);
    const { data, error } = await query.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit + 1);
    if (error) return addGatewayHeaders(embeddedError(500, 'internal_error', 'Could not list schedules', { requestId: a.requestId }), { requestId: a.requestId });
    const rows = (data ?? []) as ScheduleRow[];
    const page = rows.slice(0, limit);
    const last = page[page.length - 1] as (ScheduleRow & { id: string; created_at: string }) | undefined;
    const nextCursor = rows.length > limit && last ? Buffer.from(JSON.stringify([last.created_at, last.id])).toString('base64url') : null;
    return addGatewayHeaders(NextResponse.json({ data: page.map(serializeSchedule), next_cursor: nextCursor }), { requestId: a.requestId });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ agentId: string }> }) {
    const { agentId } = await ctx.params;
    const a = await auth(req, agentId);
    if ('response' in a) return a.response;
    const { requestId, db, projectId } = a;
    const fail = (status: number, message: string, param?: string) => addGatewayHeaders(embeddedError(status, 'invalid_request_error', message, { requestId, ...(param ? { param } : {}) }), { requestId });

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Body must be a JSON object');
    const checked = checkScheduleFields(body, true);
    if (!checked.ok) return fail(400, checked.message, checked.param);
    const timezone = checked.fields.timezone ?? 'UTC';
    const next = scheduleNext(checked.fields.cron!, timezone);
    if (!next.ok) return fail(400, next.message, 'cron');

    let tenantId: string | null = null;
    let installationId: string | null = null;
    if (typeof body.installation_id === 'string' && body.installation_id) {
        const { data: ins } = await db.from('agent_installations').select('id, tenant_id, agent_id').eq('project_id', projectId).eq('id', dePrefixId(body.installation_id)).maybeSingle();
        if (!ins || (ins.agent_id as string) !== agentId) return fail(404, 'Installation not found for agent', 'installation_id');
        installationId = ins.id as string;
        tenantId = ins.tenant_id as string;
    } else if (typeof body.tenant_id === 'string' && body.tenant_id) {
        const raw = dePrefixId(body.tenant_id);
        const { data: t } = await db.from('platform_tenants').select('id').eq('project_id', projectId).eq('id', raw).maybeSingle();
        const tenant = t ?? (await db.from('platform_tenants').select('id').eq('project_id', projectId).eq('external_id', body.tenant_id).maybeSingle()).data;
        if (!tenant) return fail(404, 'Tenant not found', 'tenant_id');
        tenantId = tenant.id as string;
    }

    const { count } = await db.from('agent_run_schedules').select('id', { count: 'exact', head: true }).eq('project_id', projectId);
    if ((count ?? 0) >= MAX_SCHEDULES_PER_PROJECT) return fail(402, `A project can have up to ${MAX_SCHEDULES_PER_PROJECT.toLocaleString()} schedules`);

    const { data, error } = await db.from('agent_run_schedules').insert({
        project_id: projectId,
        agent_id: agentId,
        tenant_id: tenantId,
        installation_id: installationId,
        external_user_id: checked.fields.external_user_id ?? null,
        name: checked.fields.name ?? null,
        cron: checked.fields.cron,
        timezone,
        input: checked.fields.input ?? {},
        metadata: checked.fields.metadata ?? {},
        enabled: checked.fields.enabled ?? true,
        max_retries: checked.fields.max_retries ?? 0,
        ...(checked.fields.tools ? { tools: checked.fields.tools } : {}),
        next_run_at: next.next,
    }).select('*').single();
    if (error || !data) return addGatewayHeaders(embeddedError(500, 'internal_error', 'Could not create the schedule', { requestId }), { requestId });
    return addGatewayHeaders(NextResponse.json(serializeSchedule(data as ScheduleRow), { status: 201 }), { requestId });
}

/** A next_cursor this endpoint returned: [created_at, id] as base64url JSON. */
function decodeScheduleCursor(raw: string | null): { createdAt: string; id: string } | null | 'invalid' {
    if (!raw) return null;
    try {
        const [createdAt, id] = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as [unknown, unknown];
        if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) return 'invalid';
        if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return 'invalid';
        return { createdAt, id };
    } catch {
        return 'invalid';
    }
}

/**
 * GET    /v1/agents/:agentId/schedules/:scheduleId   The schedule and its recent runs.
 * PATCH  /v1/agents/:agentId/schedules/:scheduleId   Change cron, timezone, input, enabled, ...
 * DELETE /v1/agents/:agentId/schedules/:scheduleId   Stop and remove it (its runs stay).
 */
import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { validateGatewayRequest, addGatewayHeaders, handleCorsPreFlight } from '@/lib/gateway-middleware';
import { embeddedError, dePrefixId, withPrefix } from '@/lib/embedded/http';
import { serializeSchedule, type ScheduleRow } from '@/lib/embedded/run-schedules';
import { checkScheduleFields, scheduleNext } from '@/lib/embedded/schedule-input';

type Params = { params: Promise<{ agentId: string; scheduleId: string }> };

export async function OPTIONS() {
    return handleCorsPreFlight();
}

async function load(req: NextRequest, ctx: Params) {
    const requestId = crypto.randomUUID();
    const validation = await validateGatewayRequest(req);
    if (!validation.success) return { response: validation.response };
    if (validation.context.keyType !== 'secret') return { response: addGatewayHeaders(embeddedError(403, 'secret_key_required', 'This operation requires a secret project key', { requestId }), { requestId }) };
    const { agentId, scheduleId } = await ctx.params;
    const db = createAdminClient();
    const id = dePrefixId(scheduleId);
    if (!/^[0-9a-f-]{36}$/i.test(id)) return { response: addGatewayHeaders(embeddedError(404, 'invalid_request_error', 'Schedule not found', { requestId }), { requestId }) };
    const { data } = await db.from('agent_run_schedules').select('*').eq('project_id', validation.context.projectId).eq('agent_id', agentId).eq('id', id).maybeSingle();
    if (!data) return { response: addGatewayHeaders(embeddedError(404, 'invalid_request_error', 'Schedule not found', { requestId }), { requestId }) };
    return { requestId, db, row: data as ScheduleRow };
}

export async function GET(req: NextRequest, ctx: Params) {
    const l = await load(req, ctx);
    if ('response' in l) return l.response;
    const { data: runs } = await l.db.from('embedded_runs').select('id, status, error, created_at, completed_at')
        .eq('schedule_id', l.row.id).order('created_at', { ascending: false }).limit(20);
    return addGatewayHeaders(NextResponse.json({
        ...serializeSchedule(l.row),
        recent_runs: ((runs ?? []) as Array<Record<string, unknown>>).map((r) => ({
            id: withPrefix('run', r.id as string), status: r.status, error: r.error ?? null, created_at: r.created_at, completed_at: r.completed_at ?? null,
        })),
    }), { requestId: l.requestId });
}

export async function PATCH(req: NextRequest, ctx: Params) {
    const l = await load(req, ctx);
    if ('response' in l) return l.response;
    const { requestId, db, row } = l;
    const fail = (status: number, message: string, param?: string) => addGatewayHeaders(embeddedError(status, 'invalid_request_error', message, { requestId, ...(param ? { param } : {}) }), { requestId });
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Body must be a JSON object');
    const checked = checkScheduleFields(body, false);
    if (!checked.ok) return fail(400, checked.message, checked.param);
    const update: Record<string, unknown> = { ...checked.fields, updated_at: new Date().toISOString() };
    const cron = checked.fields.cron ?? row.cron;
    const timezone = checked.fields.timezone ?? row.timezone;
    const enabling = checked.fields.enabled === true && !row.enabled;
    if (checked.fields.cron !== undefined || checked.fields.timezone !== undefined || enabling) {
        // A new time, or turning it back on: the next slot from now (missed slots aren't made up).
        const next = scheduleNext(cron, timezone);
        if (!next.ok) return fail(400, next.message, 'cron');
        update.next_run_at = next.next;
        update.retry_attempt = 0;
    }
    const { data, error } = await db.from('agent_run_schedules').update(update).eq('id', row.id).select('*').single();
    if (error || !data) return addGatewayHeaders(embeddedError(500, 'internal_error', 'Could not update the schedule', { requestId }), { requestId });
    return addGatewayHeaders(NextResponse.json(serializeSchedule(data as ScheduleRow)), { requestId });
}

export async function DELETE(req: NextRequest, ctx: Params) {
    const l = await load(req, ctx);
    if ('response' in l) return l.response;
    const { error } = await l.db.from('agent_run_schedules').delete().eq('id', l.row.id);
    if (error) return addGatewayHeaders(embeddedError(500, 'internal_error', 'Could not delete the schedule', { requestId: l.requestId }), { requestId: l.requestId });
    return addGatewayHeaders(NextResponse.json({ id: serializeSchedule(l.row).id, deleted: true }), { requestId: l.requestId });
}

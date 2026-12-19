/**
 * Agent runs on a schedule.
 *
 * A schedule (agent_run_schedules) names an agent, an optional tenant /
 * installation / end user, a five-field cron in a time zone, and the run's
 * input. The cron tick (app/api/cron/agent-schedules) claims what's due and
 * starts each run the way POST /v1/agents/:id/runs does: same admission
 * (agent active, tenant active, plan not paused, project spend cap, rate,
 * concurrency, spend gate), same execution (lib/embedded/run-execution.ts), same webhooks. A
 * call that needs a person's approval, or to one of the schedule's own tools,
 * makes the run wait (requires_action) until it is answered
 * (lib/embedded/run-pauses.ts). A failed run is tried again up to
 * max_retries times, about ten minutes apart.
 */
import type { createAdminClient } from '@/lib/supabaseAdmin';
import { nextCronTime, parseCron } from '@/lib/embedded/cron';

type Admin = ReturnType<typeof createAdminClient>;

export const RETRY_AFTER_MS = 10 * 60_000;
/** Most runs one tick starts, and how many at once. */
const TICK_BATCH = 50;
const TICK_CONCURRENCY = 4;

export interface ScheduleRow {
    id: string; project_id: string; agent_id: string;
    tenant_id: string | null; installation_id: string | null; external_user_id: string | null;
    name: string | null; cron: string; timezone: string; input: unknown; metadata: Record<string, unknown>;
    tools?: unknown[] | null;
    enabled: boolean; max_retries: number; retry_attempt: number;
    next_run_at: string | null; last_run_at: string | null; last_run_id: string | null;
    last_status: string | null; last_error: string | null; created_at: string; updated_at: string;
}

/** When a schedule fires next after `after`, or null if its cron never matches. */
export function computeNextRun(cron: string, timezone: string, after = new Date()): string | null {
    const next = nextCronTime(parseCron(cron), timezone, after);
    return next ? next.toISOString() : null;
}

/** Claim and start what's due, until `deadline`. */
export async function runDueSchedules(db: Admin, deadline: number): Promise<{ started: number; skipped: number; failed: number }> {
    const counts = { started: 0, skipped: 0, failed: 0 };
    const now = new Date();
    const { data, error } = await db.from('agent_run_schedules')
        .select('*')
        .eq('enabled', true)
        .lte('next_run_at', now.toISOString())
        .order('next_run_at', { ascending: true })
        .limit(TICK_BATCH);
    // A failed read (say, the table isn't there) must fail the tick, not look like nothing due.
    if (error) throw new Error(`Could not read due schedules: ${error.message}`);
    const due = (data ?? []) as ScheduleRow[];
    const queue = [...due];
    await Promise.all(Array.from({ length: Math.min(TICK_CONCURRENCY, queue.length) }, async () => {
        for (let schedule = queue.shift(); schedule && Date.now() < deadline; schedule = queue.shift()) {
            const outcome = await fireSchedule(db, schedule, now).catch((error) => {
                console.error('[Schedules] fire failed', schedule!.id, error);
                return 'failed' as const;
            });
            counts[outcome]++;
        }
    }));
    return counts;
}

async function fireSchedule(db: Admin, schedule: ScheduleRow, now: Date): Promise<'started' | 'skipped' | 'failed'> {
    // Claim: move next_run_at on first, so two ticks never start the same slot.
    let next: string | null;
    try {
        next = computeNextRun(schedule.cron, schedule.timezone, now);
    } catch (error) {
        await db.from('agent_run_schedules').update({ enabled: false, last_status: 'invalid', last_error: error instanceof Error ? error.message : 'Invalid schedule', updated_at: now.toISOString() }).eq('id', schedule.id);
        return 'skipped';
    }
    const { data: claimed } = await db.from('agent_run_schedules')
        .update({ next_run_at: next, last_run_at: now.toISOString(), updated_at: now.toISOString() })
        .eq('id', schedule.id).eq('next_run_at', schedule.next_run_at as string).eq('enabled', true)
        .select('id');
    if (!claimed || claimed.length === 0) return 'skipped';

    const refusal = await admit(db, schedule);
    if (refusal) {
        await db.from('agent_run_schedules').update({ last_status: 'skipped', last_error: refusal, retry_attempt: 0 }).eq('id', schedule.id);
        return 'skipped';
    }

    const { encodeRunRequest } = await import('@/lib/embedded/run-request');
    const { resolveAgentRuntimeConfig } = await import('@/lib/embedded/agents');
    let versionId: string | null = null;
    let updateChannel: string | null = null;
    if (schedule.installation_id) {
        const { data: ins } = await db.from('agent_installations').select('agent_version_id, update_channel').eq('id', schedule.installation_id).maybeSingle();
        versionId = (ins?.agent_version_id as string | null) ?? null;
        updateChannel = (ins?.update_channel as string | null) ?? null;
    }
    const runtime = await resolveAgentRuntimeConfig(db as never, { agentId: schedule.agent_id, installationVersionId: versionId, updateChannel });
    const { data: run, error } = await db.from('embedded_runs').insert({
        project_id: schedule.project_id,
        tenant_id: schedule.tenant_id,
        external_user_id: schedule.external_user_id,
        agent_id: schedule.agent_id,
        agent_version_id: runtime.versionId,
        installation_id: schedule.installation_id,
        status: 'queued',
        input_ref: encodeRunRequest(schedule.input ?? {}, undefined, 'background', schedule.tools ?? undefined),
        schedule_id: schedule.id,
    } as never).select('id').single();
    if (error || !run) {
        await db.from('agent_run_schedules').update({ last_status: 'failed', last_error: (error?.message ?? 'Could not create the run').slice(0, 500) }).eq('id', schedule.id);
        return 'failed';
    }
    const runId = (run as { id: string }).id;
    const { appendRunEvent } = await import('@/lib/embedded/runs');
    const { scheduleEmbeddedWebhook } = await import('@/lib/embedded/dispatch-webhook');
    await appendRunEvent(db as never, runId, 'run.queued', { run_id: runId, mode: 'background', schedule_id: schedule.id });
    scheduleEmbeddedWebhook(schedule.project_id, 'run.queued', { run_id: runId, agent_id: schedule.agent_id, mode: 'background', schedule_id: schedule.id });
    await db.from('agent_run_schedules').update({ last_run_id: runId, last_status: 'queued', last_error: null }).eq('id', schedule.id);

    const { executeRun } = await import('@/lib/embedded/run-execution');
    await executeRun(runId);

    const { data: done } = await db.from('embedded_runs').select('status, error').eq('id', runId).maybeSingle();
    const status = (done?.status as string | undefined) ?? 'unknown';
    if (status === 'failed' && schedule.retry_attempt < schedule.max_retries) {
        // Try again soon, before the next regular slot.
        const retryAt = new Date(Date.now() + RETRY_AFTER_MS).toISOString();
        await db.from('agent_run_schedules').update({
            last_status: status, last_error: ((done?.error as string | null) ?? null)?.slice(0, 500) ?? null,
            retry_attempt: schedule.retry_attempt + 1,
            next_run_at: next && next < retryAt ? next : retryAt,
        }).eq('id', schedule.id);
    } else {
        await db.from('agent_run_schedules').update({
            last_status: status, last_error: status === 'failed' ? ((done?.error as string | null) ?? 'Run failed').slice(0, 500) : null,
            retry_attempt: 0,
        }).eq('id', schedule.id);
    }
    return 'started';
}

/** Why the run can't start now, or null. The same gates a run request passes. */
async function admit(db: Admin, schedule: ScheduleRow): Promise<string | null> {
    const { data: agent } = await db.from('agents').select('id, project_id, is_active').eq('id', schedule.agent_id).maybeSingle();
    if (!agent || (agent.project_id as string) !== schedule.project_id) return 'Agent not found';
    if ((agent.is_active as boolean | null) === false) return 'Agent is disabled';
    if (schedule.tenant_id) {
        const { data: tenant } = await db.from('platform_tenants').select('status').eq('id', schedule.tenant_id).maybeSingle();
        if (!tenant || (tenant.status as string) !== 'active') return 'Tenant is not active';
    }
    if (schedule.installation_id) {
        const { data: ins } = await db.from('agent_installations').select('status').eq('id', schedule.installation_id).maybeSingle();
        if (!ins || (ins.status as string) !== 'active') return 'Installation is not active';
    }
    const { data: project } = await db.from('projects').select('organization_id, organizations(subscription_tier)').eq('id', schedule.project_id).maybeSingle();
    const organizationId = (project?.organization_id as string | undefined) ?? '';
    const tier = (((project as { organizations?: { subscription_tier?: string } | null } | null)?.organizations?.subscription_tier) ?? 'free') as import('@/lib/entitlements').SubscriptionTier;
    const { pausedPlanBody } = await import('@/lib/billing/plan-gate');
    const paused = await pausedPlanBody(organizationId, db as never);
    if (paused) return paused.message;
    // The project's monthly spend cap. A run request meets it in the gateway
    // (lib/gateway-middleware.ts); a scheduled run has no request, so it is
    // checked here, or a capped project would keep spending on its schedules.
    const { checkSpendCap } = await import('@/lib/budgets');
    const cap = await checkSpendCap(schedule.project_id);
    if (!cap.allowed) return cap.reason || 'Monthly spend cap has been reached.';
    const { checkRunRate, checkRunConcurrency } = await import('@/lib/embedded/limits');
    const rate = await checkRunRate(schedule.installation_id ?? schedule.tenant_id ?? schedule.project_id, tier);
    if (!rate.ok) return rate.message;
    const concurrency = await checkRunConcurrency(db as never, schedule.installation_id, schedule.tenant_id, tier);
    if (!concurrency.ok) return concurrency.message;
    const { enforceSpendGate } = await import('@/lib/embedded/budgets');
    const budget = await enforceSpendGate(db as never, { projectId: schedule.project_id, tenantId: schedule.tenant_id, installationId: schedule.installation_id, agentId: schedule.agent_id });
    if (!budget.ok) return budget.message;
    // A schedule for one of the project's customers runs only within their plan, when the project charges them.
    const customer = schedule.external_user_id?.trim();
    if (customer) {
        const { projectBillsEndUsers, checkEndUserQuota, endUserRefusal } = await import('@/lib/end-user-billing');
        if (await projectBillsEndUsers(schedule.project_id)) {
            const quota = await checkEndUserQuota(schedule.project_id, customer);
            if (!quota.allowed) return endUserRefusal(quota).message;
        }
    }
    return null;
}

export function serializeSchedule(row: ScheduleRow) {
    return {
        id: `sch_${row.id}`,
        object: 'agent_schedule',
        agent_id: row.agent_id,
        tenant_id: row.tenant_id ? `ten_${row.tenant_id}` : null,
        installation_id: row.installation_id ? `ins_${row.installation_id}` : null,
        external_user_id: row.external_user_id,
        name: row.name,
        cron: row.cron,
        timezone: row.timezone,
        input: row.input,
        tools: row.tools ?? [],
        metadata: row.metadata ?? {},
        enabled: row.enabled,
        max_retries: row.max_retries,
        next_run_at: row.enabled ? row.next_run_at : null,
        last_run_at: row.last_run_at,
        last_run_id: row.last_run_id ? `run_${row.last_run_id}` : null,
        last_status: row.last_status,
        last_error: row.last_error,
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
}

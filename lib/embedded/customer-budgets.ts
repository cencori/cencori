/**
 * Customer spend budgets for agents, as the console reads and writes them.
 *
 * A customer's budget for one agent lives on the agent's installation for
 * them, or, for the agent's own website and WhatsApp visitors (who have no
 * installation), on the customer (`platform_tenants.metadata.budget`).
 * Enforcement is lib/embedded/budgets.ts: every run, turn and tool step.
 *
 * Used by the agent's Customers page (embedded-agents/studio) and the
 * organization's Cost control page.
 */
import type { createAdminClient } from '@/lib/supabaseAdmin';
import { budgetSpend, parseBudget } from '@/lib/embedded/budgets';

type Admin = ReturnType<typeof createAdminClient>;

export type BudgetTarget = {
    kind: 'installation' | 'tenant';
    id: string;
    tenantId: string;
    status: string;
    raw: unknown;
    metadata?: Record<string, unknown>;
};

export type CustomerBudgetView = {
    tenant_id: string;
    scope: 'installation' | 'tenant';
    paused: boolean;
    budget: { max_spend_usd: number; window: 'rolling' | 'calendar_month'; window_days?: number; action: 'pause' | 'alert' } | null;
    spent: number | null;
    since: string | null;
};

/** The agent a website or WhatsApp customer belongs to, from its external id. */
export const channelOwner = (externalId: string) => /^(?:widget|whatsapp):(.+)$/.exec(externalId)?.[1] ?? null;

/** Every customer of one agent that can hold a budget for it. */
export async function budgetTargets(db: Admin, projectId: string, agentId: string): Promise<BudgetTarget[]> {
    const [installations, tenants] = await Promise.all([
        db.from('agent_installations').select('id,tenant_id,status,budget').eq('project_id', projectId).eq('agent_id', agentId).limit(500),
        db.from('platform_tenants').select('id,external_id,status,metadata').eq('project_id', projectId).in('external_id', [`widget:${agentId}`, `whatsapp:${agentId}`]),
    ]);
    if (installations.error) throw new Error(installations.error.message);
    if (tenants.error) throw new Error(tenants.error.message);
    const targets: BudgetTarget[] = (installations.data ?? []).map((row) => ({
        kind: 'installation', id: row.id as string, tenantId: row.tenant_id as string, status: row.status as string, raw: row.budget,
    }));
    const installed = new Set(targets.map((target) => target.tenantId));
    for (const row of tenants.data ?? []) {
        if (installed.has(row.id as string) || channelOwner(row.external_id as string) !== agentId) continue;
        const metadata = (row.metadata ?? {}) as Record<string, unknown>;
        targets.push({ kind: 'tenant', id: row.id as string, tenantId: row.id as string, status: row.status as string, raw: metadata.budget, metadata });
    }
    return targets;
}

/** A target's budget and what it has spent in its current window. */
export async function viewBudget(db: Admin, projectId: string, target: BudgetTarget): Promise<CustomerBudgetView> {
    const budget = parseBudget(target.raw);
    const usage = budget
        ? await budgetSpend(db, { projectId, installationId: target.kind === 'installation' ? target.id : null, tenantId: target.tenantId }, budget)
        : null;
    return {
        tenant_id: target.tenantId,
        scope: target.kind,
        paused: target.kind === 'installation' ? target.status === 'disabled' : target.status === 'suspended',
        budget: budget ? { max_spend_usd: budget.max_spend_usd, window: budget.window ?? 'rolling', window_days: budget.window_days, action: budget.action ?? 'pause' } : null,
        spent: usage?.spent ?? null,
        since: usage?.since ?? null,
    };
}

export type BudgetInput = { max_spend_usd?: unknown; window?: unknown; window_days?: unknown; action?: unknown } | null | undefined;

/**
 * Set, change or remove (null) one customer's budget for an agent, and resume
 * them when `resume` is set and the budget had paused them.
 */
export async function setCustomerBudget(
    db: Admin,
    opts: { projectId: string; agentId: string; tenantId: string; budget: BudgetInput; resume?: boolean },
): Promise<{ ok: true; budget: Record<string, unknown> | null } | { ok: false; status: number; message: string }> {
    const target = (await budgetTargets(db, opts.projectId, opts.agentId)).find((item) => item.tenantId === opts.tenantId);
    if (!target) return { ok: false, status: 404, message: 'Install this agent for the customer before giving them a budget.' };
    let budget: Record<string, unknown> | null = null;
    if (opts.budget !== null && opts.budget !== undefined) {
        const max = Number(opts.budget.max_spend_usd);
        if (!Number.isFinite(max) || max <= 0 || max > 1_000_000) return { ok: false, status: 400, message: 'Enter a budget between $0.01 and $1,000,000.' };
        const window = opts.budget.window === 'rolling' ? 'rolling' : 'calendar_month';
        const days = Math.round(Number(opts.budget.window_days));
        if (window === 'rolling' && (!Number.isFinite(days) || days < 1 || days > 365)) return { ok: false, status: 400, message: 'Choose a window of 1 to 365 days.' };
        budget = {
            max_spend_usd: Math.round(max * 100) / 100,
            window,
            ...(window === 'rolling' ? { window_days: days } : { timezone: 'UTC' }),
            action: opts.budget.action === 'alert' ? 'alert' : 'pause',
        };
    }
    if (target.kind === 'installation') {
        const patch: Record<string, unknown> = { budget: budget ?? {} };
        if (opts.resume && target.status === 'disabled') patch.status = 'active';
        const { error } = await db.from('agent_installations').update(patch).eq('project_id', opts.projectId).eq('id', target.id);
        if (error) return { ok: false, status: 502, message: 'Could not save this budget.' };
    } else {
        const metadata = { ...(target.metadata ?? {}) };
        if (budget) metadata.budget = budget; else delete metadata.budget;
        const patch: Record<string, unknown> = { metadata };
        if (opts.resume && target.status === 'suspended') patch.status = 'active';
        const { error } = await db.from('platform_tenants').update(patch).eq('project_id', opts.projectId).eq('id', target.id);
        if (error) return { ok: false, status: 502, message: 'Could not save this budget.' };
    }
    return { ok: true, budget };
}

/**
 * The current billing period's usage for an organization, read from the daily
 * rollups (usage_period_state and usage_period_summary in
 * database/brimble/8500_usage_billing.sql). See period-spend-view.ts.
 */
import { createAdminClient } from '@/lib/supabaseAdmin';
import { includedUsageForTier } from '@/lib/entitlements';
import { CENCORI_PAID_PLANS, isPaidPlanTier } from '@/lib/billing/plans';
import { lagosDay } from '@/lib/billing/period';
import { buildPeriodSpend, type PeriodSpend, type PeriodState, type SummaryRow } from '@/lib/billing/period-spend-view';

type Admin = ReturnType<typeof createAdminClient>;

export type { PeriodSpend } from '@/lib/billing/period-spend-view';

/** The period's bounds and standing; null when the database can't say. */
export async function getPeriodState(organizationId: string, db: Admin = createAdminClient()): Promise<PeriodState | null> {
    const { data, error } = await db.rpc('usage_period_state' as never, { p_org_id: organizationId } as never);
    if (error || !data) {
        if (error) console.error('[PeriodSpend] Could not read the period:', error.message);
        return null;
    }
    return data as PeriodState;
}

/** The usage rows between the period's first and last Lagos day; by day for the CSV. */
export async function getPeriodRows(organizationId: string, state: PeriodState, byDay: boolean, db: Admin = createAdminClient()): Promise<SummaryRow[] | null> {
    const { data, error } = await db.rpc('usage_period_summary' as never, {
        p_org_id: organizationId,
        p_from: lagosDay(new Date(state.starts)),
        p_to: lagosDay(new Date(state.ends)),
        p_by_day: byDay,
    } as never);
    if (error) {
        console.error('[PeriodSpend] Could not read usage:', error.message);
        return null;
    }
    return (data as SummaryRow[] | null) ?? [];
}

/** Names for the projects and API keys the rows mention. */
export async function getSourceNames(rows: SummaryRow[], db: Admin = createAdminClient()): Promise<{ projects: Record<string, string>; apiKeys: Record<string, string> }> {
    const projectIds = [...new Set(rows.map((r) => r.project_id).filter((v): v is string => !!v))];
    const keyIds = [...new Set(rows.map((r) => r.api_key_id).filter((v): v is string => !!v))];
    const projects: Record<string, string> = {};
    const apiKeys: Record<string, string> = {};
    if (projectIds.length) {
        const { data } = await db.from('projects').select('id, name').in('id', projectIds.slice(0, 500));
        for (const p of (data ?? []) as Array<{ id: string; name: string | null }>) projects[p.id] = p.name || p.id;
    }
    if (keyIds.length) {
        const { data } = await db.from('api_keys').select('id, name').in('id', keyIds.slice(0, 500));
        for (const k of (data ?? []) as Array<{ id: string; name: string | null }>) apiKeys[k.id] = k.name || k.id;
    }
    return { projects, apiKeys };
}

export async function getPeriodSpend(
    organizationId: string,
    tier: string | null | undefined,
    db: Admin = createAdminClient(),
    now: Date = new Date(),
): Promise<PeriodSpend | null> {
    const state = await getPeriodState(organizationId, db);
    if (!state) return null;
    const rows = await getPeriodRows(organizationId, state, false, db);
    if (!rows) return null;
    const names = await getSourceNames(rows, db);
    return buildPeriodSpend({
        state,
        rows,
        includedAllowanceUsd: includedUsageForTier(tier),
        planUsd: isPaidPlanTier(tier) ? CENCORI_PAID_PLANS[tier].prices.month / 100 : 0,
        projectNames: names.projects,
        apiKeyNames: names.apiKeys,
        now,
    });
}

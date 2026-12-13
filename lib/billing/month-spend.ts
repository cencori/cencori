/**
 * The month's running total for the Billing page and GET /v1/billing/current-month:
 * what usage has cost so far this month, by service, what included usage paid,
 * and where the month will land at the current pace.
 *
 * The sums come from usage_month_summary (database/brimble/8700_usage_month_summary.sql),
 * over the usage ledger. Months are Lagos months, like included usage and the spending cap.
 */
import { createAdminClient } from '@/lib/supabaseAdmin';
import { currentIncludedPeriod } from '@/lib/billing/included-usage';
import { buildMonthSpend, type MonthSpend, type SummaryRow } from '@/lib/billing/month-spend-view';

export { buildMonthSpend, monthProgress } from '@/lib/billing/month-spend-view';
export type { MonthSpend, MonthServiceSpend } from '@/lib/billing/month-spend-view';

/** This month's spend for an organization; null when the summary can't be read. */
export async function getMonthSpend(
    organizationId: string,
    tier: string | null | undefined,
    db: ReturnType<typeof createAdminClient> = createAdminClient(),
    now: Date = new Date(),
): Promise<MonthSpend | null> {
    const period = currentIncludedPeriod(now);
    const { data, error } = await db.rpc('usage_month_summary' as never, { p_org_id: organizationId, p_period: period } as never);
    if (error || !data) {
        if (error) console.error('[MonthSpend] Could not read the month summary:', error.message);
        return null;
    }
    return buildMonthSpend(data as { period: string; services: SummaryRow[] }, tier, now);
}

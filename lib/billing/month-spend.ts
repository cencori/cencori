/**
 * The month's running total for the Billing page and GET /v1/billing/current-month:
 * what usage has cost so far this month, by service, what included usage paid,
 * and where the month will land at the current pace.
 *
 * The sums come from usage_month_summary (database/brimble/8700_usage_month_summary.sql),
 * over the usage ledger. Months are Lagos months, like included usage and the spending cap.
 */
import { createAdminClient } from '@/lib/supabaseAdmin';
import { includedUsageForTier } from '@/lib/entitlements';
import { currentIncludedPeriod } from '@/lib/billing/included-usage';
import { USAGE_SERVICES, USAGE_SERVICE_LABELS, type UsageService } from '@/lib/billing/usage-service';

export interface MonthServiceSpend {
    service: UsageService;
    label: string;
    amountUsd: number;
    includedUsd: number;
    charges: number;
}

export interface MonthSpend {
    period: string;
    /** Everything usage cost this month, before included usage. */
    totalUsd: number;
    /** What included usage paid. */
    includedUsd: number;
    /** What's left to pay for: total less included usage. */
    billableUsd: number;
    /** The plan's monthly included usage, 0 when it has none. */
    includedAllowanceUsd: number;
    services: MonthServiceSpend[];
    /** Where billableUsd lands at the month's end at the current pace; null in its first day. */
    projectedBillableUsd: number | null;
    projectedTotalUsd: number | null;
    daysElapsed: number;
    daysInMonth: number;
}

type SummaryRow = { service?: string; amount_usd?: number | string; included_usd?: number | string; charges?: number | string };

const round = (n: number) => Math.round(n * 100) / 100;
const LAGOS_OFFSET_MS = 60 * 60 * 1000; // UTC+1 all year: Lagos keeps no daylight saving.

/** How far into its Lagos month "now" is, in days, and how long the month is. */
export function monthProgress(period: string, now: Date = new Date()): { daysElapsed: number; daysInMonth: number } {
    const [year, month] = period.split('-').map(Number);
    const start = Date.UTC(year, month - 1, 1) - LAGOS_OFFSET_MS;
    const end = Date.UTC(year, month, 1) - LAGOS_OFFSET_MS;
    const day = 24 * 60 * 60 * 1000;
    const daysInMonth = Math.round((end - start) / day);
    const daysElapsed = Math.min(daysInMonth, Math.max(0, (now.getTime() - start) / day));
    return { daysElapsed, daysInMonth };
}

function asService(value: string | undefined): UsageService {
    return (USAGE_SERVICES as readonly string[]).includes(value ?? '') ? (value as UsageService) : 'other';
}

/** Build the month's view from the database's per-service sums. */
export function buildMonthSpend(
    summary: { period: string; services: SummaryRow[] },
    tier: string | null | undefined,
    now: Date = new Date(),
): MonthSpend {
    const merged = new Map<UsageService, MonthServiceSpend>();
    for (const row of summary.services ?? []) {
        const service = asService(row.service);
        const entry = merged.get(service) ?? { service, label: USAGE_SERVICE_LABELS[service], amountUsd: 0, includedUsd: 0, charges: 0 };
        entry.amountUsd += Number(row.amount_usd) || 0;
        entry.includedUsd += Number(row.included_usd) || 0;
        entry.charges += Number(row.charges) || 0;
        merged.set(service, entry);
    }
    const services = [...merged.values()]
        .map((s) => ({ ...s, amountUsd: round(s.amountUsd), includedUsd: round(s.includedUsd) }))
        .filter((s) => s.amountUsd > 0)
        .sort((a, b) => b.amountUsd - a.amountUsd);

    const totalUsd = round(services.reduce((sum, s) => sum + s.amountUsd, 0));
    const includedUsd = round(services.reduce((sum, s) => sum + s.includedUsd, 0));
    const billableUsd = round(Math.max(0, totalUsd - includedUsd));
    const includedAllowanceUsd = includedUsageForTier(tier);

    const { daysElapsed, daysInMonth } = monthProgress(summary.period, now);
    // A pace read from less than a day of usage says little.
    const current = summary.period === currentIncludedPeriod(now);
    const canProject = current && daysElapsed >= 1;
    const projectedTotalUsd = canProject ? round(Math.max(totalUsd, (totalUsd / daysElapsed) * daysInMonth)) : null;
    const projectedBillableUsd = projectedTotalUsd === null
        ? null
        : round(Math.max(billableUsd, projectedTotalUsd - Math.max(includedAllowanceUsd, includedUsd)));

    return {
        period: summary.period,
        totalUsd,
        includedUsd,
        billableUsd,
        includedAllowanceUsd,
        services,
        projectedBillableUsd,
        projectedTotalUsd,
        daysElapsed: round(daysElapsed),
        daysInMonth,
    };
}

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

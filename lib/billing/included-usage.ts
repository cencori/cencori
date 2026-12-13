/**
 * The month's included usage as the console shows it. The database applies
 * it when a charge lands (database/brimble/8500_included_usage.sql); this
 * reads the same columns the same way.
 */
import { includedUsageForTier } from '@/lib/entitlements';

/** The included-usage month, as the database counts it: Africa/Lagos time, "YYYY-MM". */
export function currentIncludedPeriod(now: Date = new Date()): string {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit' }).formatToParts(now);
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    return `${year}-${month}`;
}

export interface IncludedUsageView {
    allowance: number;
    remaining: number;
}

/** Null when the plan includes no usage. */
export function includedUsageView(
    tier: string | null | undefined,
    period: string | null | undefined,
    usedUsd: number | string | null | undefined,
    now: Date = new Date(),
): IncludedUsageView | null {
    const allowance = includedUsageForTier(tier);
    if (!(allowance > 0)) return null;
    const used = period === currentIncludedPeriod(now) ? Number(usedUsd) || 0 : 0;
    return { allowance, remaining: Math.max(0, allowance - used) };
}

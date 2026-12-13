/**
 * The period's included usage as the console shows it. The database applies
 * it when a charge lands (database/brimble/8500_usage_billing.sql); this
 * reads the same columns the same way, by billing period (lib/billing/period.ts).
 */
import { includedUsageForTier } from '@/lib/entitlements';
import { billingPeriod } from '@/lib/billing/period';

export interface IncludedUsageView {
    allowance: number;
    remaining: number;
}

/** Null when the plan includes no usage. */
export function includedUsageView(
    tier: string | null | undefined,
    org: { usage_period_key?: string | null; included_usage_used_usd?: number | string | null; billing_anchor_at?: string | null } | null | undefined,
    now: Date = new Date(),
): IncludedUsageView | null {
    const allowance = includedUsageForTier(tier);
    if (!(allowance > 0)) return null;
    const current = billingPeriod(org?.billing_anchor_at ?? null, now).key;
    const used = org?.usage_period_key === current ? Number(org?.included_usage_used_usd) || 0 : 0;
    return { allowance, remaining: Math.max(0, allowance - used) };
}

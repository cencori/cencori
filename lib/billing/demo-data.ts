/**
 * Sample billing data for previewing the Billing page: open it with ?demo=1
 * outside production. Nothing is read from or written to the database or
 * Bachs; buttons act on this data in the browser only.
 */
import { buildMonthSpend, type MonthSpend } from '@/lib/billing/month-spend-view';
import { currentIncludedPeriod } from '@/lib/billing/included-usage';
import type { SavedCard } from '@/lib/billing/saved-cards';

/** Demo mode is a preview tool: never in production. */
export function isBillingDemo(param: string | null | undefined): boolean {
    return param === '1' && process.env.NODE_ENV !== 'production';
}

export function demoMonthSpend(now: Date = new Date()): MonthSpend {
    return buildMonthSpend({
        period: currentIncludedPeriod(now),
        services: [
            { service: 'models', amount_usd: 84.12, included_usd: 5, charges: 18240 },
            { service: 'web', amount_usd: 12.4, included_usd: 0, charges: 1240 },
            { service: 'voice', amount_usd: 6.75, included_usd: 0, charges: 312 },
            { service: 'vision', amount_usd: 3.1, included_usd: 0, charges: 96 },
            { service: 'apps', amount_usd: 1.2, included_usd: 0, charges: 410 },
            { service: 'memory', amount_usd: 0.9, included_usd: 0, charges: 2210 },
            { service: 'images', amount_usd: 0, included_usd: 0, charges: 0 },
        ],
    }, 'pro', now);
}

export const DEMO_CARDS: SavedCard[] = [
    { id: 'pm_demo_mastercard', brand: 'mastercard', last4: '8680', expMonth: 7, expYear: 2030, currency: 'USD', isDefault: true, expired: false },
    { id: 'pm_demo_verve', brand: 'verve', last4: '4081', expMonth: 3, expYear: 2028, currency: 'NGN', isDefault: false, expired: false },
    { id: 'pm_demo_visa', brand: 'visa', last4: '4242', expMonth: 9, expYear: 2026, currency: 'USD', isDefault: false, expired: true },
];

/** Spend counts what's paid beyond included usage: the demo month's billable total. */
export function demoSpendingCap(now: Date = new Date()) {
    return { capUsd: 150, spendUsd: demoMonthSpend(now).billableUsd, canEdit: true };
}

export const DEMO_INCLUDED = { allowance: 5, remaining: 0 };

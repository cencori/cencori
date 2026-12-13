import { describe, expect, it } from 'vitest';
import { includedUsageView } from '@/lib/billing/included-usage';

describe('included usage view', () => {
    const anchor = '2026-11-21T09:00:00Z';
    const now = new Date('2026-12-13T12:00:00Z');

    it('counts what this period used', () => {
        expect(includedUsageView('pro', { usage_period_key: '2026-11-21', included_usage_used_usd: '1.75', billing_anchor_at: anchor }, now)).toEqual({ allowance: 5, remaining: 3.25 });
    });

    it('starts fresh in a new period', () => {
        expect(includedUsageView('pro', { usage_period_key: '2026-10-21', included_usage_used_usd: 5, billing_anchor_at: anchor }, now)).toEqual({ allowance: 5, remaining: 5 });
        expect(includedUsageView('pro', { usage_period_key: '2026-11-21', included_usage_used_usd: 5, billing_anchor_at: anchor }, new Date('2026-12-21T00:30:00Z'))).toEqual({ allowance: 5, remaining: 5 });
        expect(includedUsageView('team', null, now)).toEqual({ allowance: 5, remaining: 5 });
    });

    it('never goes below zero, and is null for plans without it', () => {
        expect(includedUsageView('pro', { usage_period_key: '2026-11-21', included_usage_used_usd: 9, billing_anchor_at: anchor }, now)).toEqual({ allowance: 5, remaining: 0 });
        expect(includedUsageView('free', null, now)).toBeNull();
        expect(includedUsageView('enterprise', null, now)).toBeNull();
    });
});

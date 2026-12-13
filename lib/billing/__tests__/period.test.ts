import { describe, expect, it } from 'vitest';
import { billingPeriod, lagosDay, periodProgress } from '@/lib/billing/period';

// The same cases the database's billing_period passed (8500_usage_billing.sql).
describe('billing period', () => {
    const anchor21 = '2026-11-21T09:00:00Z';
    it('runs from the renewal day to the same day next month', () => {
        const p = billingPeriod(anchor21, new Date('2026-12-13T11:00:00Z'));
        expect(p.key).toBe('2026-11-21');
        expect(p.starts.toISOString()).toBe('2026-11-20T23:00:00.000Z');
        expect(p.ends.toISOString()).toBe('2026-12-20T23:00:00.000Z');
    });

    it('turns over at midnight Lagos time on the renewal day', () => {
        expect(billingPeriod(anchor21, new Date('2026-12-20T22:59:00Z')).key).toBe('2026-11-21');
        expect(billingPeriod(anchor21, new Date('2026-12-20T23:30:00Z')).key).toBe('2026-12-21');
    });

    it('clamps an anchor past the end of a short month', () => {
        const anchor31 = '2026-01-31T09:00:00Z';
        const feb = billingPeriod(anchor31, new Date('2027-02-15T11:00:00Z'));
        expect(feb.key).toBe('2027-01-31');
        expect(feb.ends.toISOString()).toBe('2027-02-27T23:00:00.000Z');
        const mar = billingPeriod(anchor31, new Date('2027-03-05T11:00:00Z'));
        expect(mar.key).toBe('2027-02-28');
        expect(mar.ends.toISOString()).toBe('2027-03-30T23:00:00.000Z');
    });

    it('runs on calendar months without an anchor, across the year end', () => {
        expect(billingPeriod(null, new Date('2026-12-13T11:00:00Z')).key).toBe('2026-12-01');
        const jan = billingPeriod(null, new Date('2026-12-31T23:30:00Z'));
        expect(jan.key).toBe('2027-01-01');
        expect(billingPeriod('2026-12-21T09:00:00Z', new Date('2027-01-05T00:00:00Z')).key).toBe('2026-12-21');
    });

    it('reads Lagos days and progress', () => {
        expect(lagosDay(new Date('2026-11-30T23:30:00Z'))).toBe('2026-12-01');
        const p = billingPeriod(anchor21, new Date('2026-12-13T11:00:00Z'));
        expect(periodProgress(p, new Date('2026-12-01T23:00:00Z'))).toEqual({ daysElapsed: 11, daysInPeriod: 30 });
    });
});

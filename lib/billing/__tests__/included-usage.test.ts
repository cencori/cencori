import { describe, expect, it } from 'vitest';
import { currentIncludedPeriod, includedUsageView } from '@/lib/billing/included-usage';

describe('included usage view', () => {
    it('counts the month on Lagos time', () => {
        // 23:30 UTC on 31 Dec is already 1 Jan in Lagos (UTC+1).
        expect(currentIncludedPeriod(new Date('2026-12-31T23:30:00Z'))).toBe('2027-01');
        expect(currentIncludedPeriod(new Date('2026-12-31T22:30:00Z'))).toBe('2026-12');
    });

    it('shows what is left this month on Pro', () => {
        const now = new Date('2026-12-13T12:00:00Z');
        expect(includedUsageView('pro', '2026-12', '1.75', now)).toEqual({ allowance: 5, remaining: 3.25 });
    });

    it("resets when the stored use is last month's", () => {
        const now = new Date('2026-12-13T12:00:00Z');
        expect(includedUsageView('pro', '2026-11', 5, now)).toEqual({ allowance: 5, remaining: 5 });
        expect(includedUsageView('team', null, null, now)).toEqual({ allowance: 5, remaining: 5 });
    });

    it('never goes below zero, and is null on plans that include none', () => {
        const now = new Date('2026-12-13T12:00:00Z');
        expect(includedUsageView('pro', '2026-12', 9, now)).toEqual({ allowance: 5, remaining: 0 });
        expect(includedUsageView('free', '2026-12', 0, now)).toBeNull();
        expect(includedUsageView('enterprise', '2026-12', 0, now)).toBeNull();
    });
});

import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabaseAdmin', () => ({ createAdminClient: () => ({}) }));

import { buildMonthSpend, getMonthSpend, monthProgress } from '@/lib/billing/month-spend';

const summary = {
    period: '2026-12',
    services: [
        { service: 'web', amount_usd: 1.5, included_usd: 0, charges: 3 },
        { service: 'models', amount_usd: '13', included_usd: '5', charges: '40' },
        { service: 'tensor-legacy', amount_usd: 0.25, included_usd: 0, charges: 1 },
        { service: 'other', amount_usd: 0.25, included_usd: 0, charges: 1 },
    ],
};

describe('month spend', () => {
    it('measures the month in Lagos time', () => {
        // Dec 1 00:00 WAT is Nov 30 23:00 UTC.
        expect(monthProgress('2026-12', new Date('2026-11-30T23:00:00Z'))).toEqual({ daysElapsed: 0, daysInMonth: 31 });
        expect(monthProgress('2026-12', new Date('2026-12-11T23:00:00Z')).daysElapsed).toBe(11);
        expect(monthProgress('2027-02', new Date('2027-02-10T00:00:00Z')).daysInMonth).toBe(28);
    });

    it('totals by service, takes included usage off, and folds unknown services into Other', () => {
        const spend = buildMonthSpend(summary, 'pro', new Date('2026-12-11T23:00:00Z'));
        expect(spend.totalUsd).toBe(15);
        expect(spend.includedUsd).toBe(5);
        expect(spend.billableUsd).toBe(10);
        expect(spend.includedAllowanceUsd).toBe(5);
        expect(spend.services.map((s) => [s.service, s.amountUsd, s.charges])).toEqual([
            ['models', 13, 40],
            ['web', 1.5, 3],
            ['other', 0.5, 2],
        ]);
    });

    it('projects the month at the pace so far, with included usage taken once', () => {
        // $15 in 11 days → $42.27 over 31 days; less the $5 included.
        const spend = buildMonthSpend(summary, 'pro', new Date('2026-12-11T23:00:00Z'));
        expect(spend.projectedTotalUsd).toBe(42.27);
        expect(spend.projectedBillableUsd).toBe(37.27);
    });

    it('takes no included usage off a plan without it', () => {
        const spend = buildMonthSpend({ period: '2026-12', services: [{ service: 'models', amount_usd: 10, included_usd: 0, charges: 1 }] }, 'free', new Date('2026-12-16T11:00:00Z')) // 15.5 days in;
        expect(spend.billableUsd).toBe(10);
        expect(spend.projectedBillableUsd).toBe(20);
    });

    it('waits a day before projecting, and never projects a past month', () => {
        expect(buildMonthSpend(summary, 'pro', new Date('2026-12-01T10:00:00Z')).projectedBillableUsd).toBeNull();
        expect(buildMonthSpend({ ...summary, period: '2026-11' }, 'pro', new Date('2026-12-11T23:00:00Z')).projectedBillableUsd).toBeNull();
    });

    it('shows an empty month as zero', () => {
        const spend = buildMonthSpend({ period: '2026-12', services: [] }, 'pro', new Date('2026-12-11T23:00:00Z'));
        expect(spend).toMatchObject({ totalUsd: 0, billableUsd: 0, projectedBillableUsd: 0, services: [] });
    });

    it('asks the database for the current Lagos month', async () => {
        const rpc = vi.fn().mockResolvedValue({ data: summary, error: null });
        const spend = await getMonthSpend('org', 'pro', { rpc } as never, new Date('2026-11-30T23:30:00Z'));
        expect(rpc).toHaveBeenCalledWith('usage_month_summary', { p_org_id: 'org', p_period: '2026-12' });
        expect(spend?.billableUsd).toBe(10);
        rpc.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
        expect(await getMonthSpend('org', 'pro', { rpc } as never)).toBeNull();
    });
});

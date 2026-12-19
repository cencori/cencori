import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabaseAdmin', () => ({ createAdminClient: () => ({}) }));

import { INVOICE_FEE_PERCENT, invoiceItemLabel, lastCompletePeriod, parsePeriod } from '../invoice-generation';

const iso = (d: Date) => d.toISOString().slice(0, 10);

describe('invoice periods', () => {
    const now = new Date('2026-12-18T15:30:00Z'); // a Friday

    it('daily is yesterday, end exclusive', () => {
        const p = lastCompletePeriod('daily', now);
        expect([iso(p.start), iso(p.end)]).toEqual(['2026-12-17', '2026-12-18']);
    });

    it('weekly is the last full Monday-to-Monday week', () => {
        const p = lastCompletePeriod('weekly', now);
        expect([iso(p.start), iso(p.end)]).toEqual(['2026-12-07', '2026-12-14']);
    });

    it('monthly is last month, across a year end too', () => {
        expect([lastCompletePeriod('monthly', now)].map((p) => [iso(p.start), iso(p.end)])[0]).toEqual(['2026-11-01', '2026-12-01']);
        const jan = lastCompletePeriod('monthly', new Date('2027-01-05T00:00:00Z'));
        expect([iso(jan.start), iso(jan.end)]).toEqual(['2026-12-01', '2027-01-01']);
    });

    it('rejects a period that is empty or malformed', () => {
        expect(parsePeriod('2026-12-01', '2026-12-01')).toBeNull();
        expect(parsePeriod('2026-12-10', '2026-12-01')).toBeNull();
        expect(parsePeriod('12/01/2026', '2026-12-31')).toBeNull();
        expect(parsePeriod('2026-12-01', '2027-01-01')).not.toBeNull();
    });
});

describe('invoice details', () => {
    it('the fee is 1% of a paid invoice', () => {
        expect(INVOICE_FEE_PERCENT).toBe(1);
    });

    it('names each line in plain words', () => {
        expect(invoiceItemLabel('requests')).toBe('AI usage');
        expect(invoiceItemLabel('runtime.runs')).toBe('Agent runs');
        expect(invoiceItemLabel('some.new_meter')).toBe('Some new meter');
    });
});

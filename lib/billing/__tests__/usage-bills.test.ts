import { beforeEach, describe, expect, it, vi } from 'vitest';

const chargeSavedCard = vi.fn();
const getPayment = vi.fn();
vi.mock('@/lib/bachsClient', () => ({ chargeSavedCard, getPayment }));
const chargeStripeCard = vi.fn();
const recordStripePayment = vi.fn();
vi.mock('@/lib/billing/stripe', () => ({ chargeStripeCard, getStripePayment: vi.fn() }));
vi.mock('@/lib/billing/stripe-events', () => ({ recordStripePayment }));
const sendUsageBillEmail = vi.fn();
vi.mock('@/lib/billing/usage-bill-emails', () => ({ sendUsageBillEmail }));
vi.mock('@/lib/supabaseAdmin', () => ({ createAdminClient: () => { throw new Error('pass a db'); } }));

const {
    billCharge, chargeBill, composeUsageInvoice, handleUsageBillCollection, parseBillReference, paymentOutcome,
} = await import('@/lib/billing/usage-bills');

const BILL_ID = '11111111-2222-3333-4444-555555555555';
const bill = (over: Record<string, unknown> = {}) => ({
    id: BILL_ID, organization_id: 'org', number: 'CEN-U-1001', kind: 'period', period_key: '2026-11-21',
    period_starts: '2026-11-20T23:00:00Z', period_ends: '2026-12-20T23:00:00Z', usage_usd: '4.50', currency: 'USD',
    fx_rate: 1, amount: null, charged_amount: null, status: 'processing', bachs_payment_id: null, attempts: 1,
    next_attempt_at: null, failure_code: null, failure_message: null, failed_at: null,
    lines: [{ category: 'web', amount_usd: 6, included_usd: 1.5 }], notified: {}, created_at: '2026-12-21T00:07:00Z', paid_at: null,
    ...over,
});

function fakeDb(tables: Record<string, unknown>, rpcResults: Record<string, unknown> = {}) {
    const updates: Array<{ table: string; values: Record<string, unknown> }> = [];
    const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
        const r = rpcResults[name];
        return { data: typeof r === 'function' ? (r as (a: unknown) => unknown)(args) : r ?? { success: true }, error: null };
    });
    const from = (table: string) => {
        let op = 'select';
        const q: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'neq', 'not', 'lte', 'gt', 'order', 'limit', 'in']) q[m] = () => q;
        q.update = (values: Record<string, unknown>) => { op = 'update'; updates.push({ table, values }); return q; };
        q.maybeSingle = async () => ({ data: tables[table] ?? null, error: null });
        q.then = (resolve: (v: unknown) => unknown) => resolve({ data: op === 'update' ? null : [].concat((tables[table] ?? []) as never), error: null });
        return q;
    };
    return { db: { from, rpc } as never, rpc, updates };
}

beforeEach(() => {
    chargeSavedCard.mockReset();
    getPayment.mockReset();
    sendUsageBillEmail.mockReset();
});

describe('usage bill helpers', () => {
    it('charges USD, or naira at ₦1,500/$ on a naira card', () => {
        expect(billCharge(4.5, 'USD')).toEqual({ currency: 'USD', fxRate: 1, amount: '4.50' });
        expect(billCharge(4.5, null)).toEqual({ currency: 'USD', fxRate: 1, amount: '4.50' });
        expect(billCharge(4.5, 'ngn')).toEqual({ currency: 'NGN', fxRate: 1500, amount: '6750.00' });
    });

    it('reads payment statuses and references', () => {
        expect(paymentOutcome('succeeded')).toBe('paid');
        expect(paymentOutcome('failed')).toBe('failed');
        expect(paymentOutcome('open')).toBeNull();
        expect(parseBillReference(`usage_bill:${BILL_ID}:3`)).toEqual({ billId: BILL_ID, attempt: 3 });
        expect(parseBillReference('topup:abc')).toBeNull();
    });
});

describe('chargeBill', () => {
    it('marks the attempt, then charges the default card with a per-attempt key', async () => {
        const { db, updates } = fakeDb(
            { usage_bills: bill(), billing_accounts: { bachs_customer_id: 'cus_1', default_payment_method_id: 'pm_1', card_currency: 'NGN' } },
            { settle_usage_bill: { success: true, attempt: 2 } },
        );
        chargeSavedCard.mockResolvedValue({ payment_id: 'pay_1', status: 'open' });
        expect(await chargeBill(BILL_ID, db)).toBe('sent');
        expect(chargeSavedCard).toHaveBeenCalledWith(expect.objectContaining({
            customer: 'cus_1', amount: '6750.00', currency: 'NGN',
            reference: `usage_bill:${BILL_ID}:2`, idempotencyKey: `usage-bill-${BILL_ID}-2`,
            metadata: expect.objectContaining({ purchase_type: 'usage_bill', bill_id: BILL_ID }),
        }));
        expect(updates.map((u) => u.values)).toEqual(expect.arrayContaining([
            expect.objectContaining({ currency: 'NGN', fx_rate: 1500, amount: 6750 }),
            expect.objectContaining({ bachs_payment_id: 'pay_1' }),
        ]));
    });

    it('settles straight away when the charge comes back paid', async () => {
        const { db, rpc } = fakeDb(
            { usage_bills: bill(), billing_accounts: { bachs_customer_id: 'cus_1', default_payment_method_id: 'pm_1', card_currency: 'USD' } },
            { settle_usage_bill: (a: { p_status: string }) => (a.p_status === 'processing' ? { success: true, attempt: 1 } : { success: true }) },
        );
        chargeSavedCard.mockResolvedValue({ payment_id: 'pay_2', status: 'succeeded', amount: '5.12' });
        expect(await chargeBill(BILL_ID, db)).toBe('paid');
        expect(rpc).toHaveBeenLastCalledWith('settle_usage_bill', expect.objectContaining({ p_status: 'paid', p_payment_id: 'pay_2', p_charged_amount: 5.12 }));
    });

    it('charges a dollar card on Stripe, and records the payment', async () => {
        const { db, rpc } = fakeDb(
            { usage_bills: bill(), billing_accounts: { bachs_customer_id: 'cust_1', stripe_customer_id: 'cus_1', card_provider: 'stripe', default_payment_method_id: 'pm_1', card_currency: 'USD' } },
            { settle_usage_bill: (a: { p_status: string }) => (a.p_status === 'processing' ? { success: true, attempt: 1 } : { success: true }) },
        );
        chargeStripeCard.mockResolvedValue({ payment_id: 'pi_1', status: 'succeeded', amount: '4.50' });
        expect(await chargeBill(BILL_ID, db)).toBe('paid');
        expect(chargeSavedCard).not.toHaveBeenCalled();
        expect(chargeStripeCard).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'cus_1', paymentMethodId: 'pm_1', amount: '4.50', idempotencyKey: `usage-bill-${BILL_ID}-1` }));
        expect(rpc).toHaveBeenLastCalledWith('settle_usage_bill', expect.objectContaining({ p_payment_id: 'pi_1', p_charged_amount: 4.5 }));
        expect(recordStripePayment).toHaveBeenCalledWith('pi_1', { organizationId: 'org', productType: 'usage_bill' }, db);
    });

    it('fails without a saved card, and emails for a new one', async () => {
        const { db, rpc } = fakeDb(
            { usage_bills: bill(), billing_accounts: null },
            { settle_usage_bill: (a: { p_status: string }) => (a.p_status === 'processing' ? { success: true, attempt: 1 } : { success: true, first_failure: true }) },
        );
        expect(await chargeBill(BILL_ID, db)).toBe('failed');
        expect(chargeSavedCard).not.toHaveBeenCalled();
        expect(rpc).toHaveBeenLastCalledWith('settle_usage_bill', expect.objectContaining({ p_status: 'failed', p_failure_code: 'card_required' }));
        expect(sendUsageBillEmail).toHaveBeenCalledWith(db, expect.anything(), 'card_update', expect.objectContaining({ code: 'card_required' }));
    });

    it('leaves a bill alone while an attempt is in progress', async () => {
        const { db } = fakeDb({}, { settle_usage_bill: { success: false, error_code: 'in_progress' } });
        expect(await chargeBill(BILL_ID, db)).toBe('busy');
        expect(chargeSavedCard).not.toHaveBeenCalled();
    });
});

describe('usage bill webhooks', () => {
    const event = (over: Record<string, unknown> = {}) => ({
        charge_id: 'ch_1', checkout_id: null, reference: `usage_bill:${BILL_ID}:1`, status: 'succeeded', amount: '5.12',
        currency: 'USD', product_cart: null, customer: { id: 'cus_1', email: 'x' }, metadata: {}, ...over,
    }) as never;

    it("ignores events that aren't a usage bill's", async () => {
        const { db } = fakeDb({});
        expect(await handleUsageBillCollection(event({ reference: 'topup_1' }), true, db)).toBe(false);
    });

    it('settles a paid bill', async () => {
        const { db, rpc } = fakeDb({ usage_bills: bill({ bachs_payment_id: 'pay_1' }) });
        expect(await handleUsageBillCollection(event(), true, db)).toBe(true);
        expect(rpc).toHaveBeenCalledWith('settle_usage_bill', expect.objectContaining({ p_status: 'paid', p_payment_id: 'pay_1' }));
    });

    it("ignores an older attempt's failure", async () => {
        const { db, rpc } = fakeDb({ usage_bills: bill({ attempts: 2 }) });
        expect(await handleUsageBillCollection(event(), false, db)).toBe(true);
        expect(rpc).not.toHaveBeenCalled();
    });

    it('records a failure with its code', async () => {
        const { db, rpc } = fakeDb({ usage_bills: bill() }, { settle_usage_bill: { success: true, first_failure: true, next_attempt_at: '2026-12-22T00:07:00Z' } });
        await handleUsageBillCollection(event({ failure_code: 'insufficient_funds', reason: 'Insufficient funds' }), false, db);
        expect(rpc).toHaveBeenCalledWith('settle_usage_bill', expect.objectContaining({ p_status: 'failed', p_failure_code: 'insufficient_funds' }));
        expect(sendUsageBillEmail).toHaveBeenCalledWith(db, expect.anything(), 'payment_failed', expect.objectContaining({ nextAttemptAt: '2026-12-22T00:07:00Z' }));
    });
});

describe('usage invoice', () => {
    const org = { id: 'org', slug: 'acme', name: 'Acme' } as never;

    it('lists usage by category and the card fee', () => {
        const doc = composeUsageInvoice(org, bill({ status: 'paid', charged_amount: 5.12, paid_at: '2026-12-21T00:08:00Z' }) as never);
        expect(doc.number).toBe('CEN-U-1001');
        expect(doc.lines).toEqual([
            { title: 'Web', detail: 'Usage, Nov 21, 2026 to Dec 20, 2026', amountUsd: 4.5 },
            { title: 'Card Processing Fee', detail: 'Charged by our payment processor', amountUsd: 0.62 },
        ]);
        expect(doc.totalUsd).toBe(5.12);
    });

    it('falls back to one usage line when credits covered part of the period, and notes a naira charge', () => {
        const doc = composeUsageInvoice(org, bill({
            status: 'paid', usage_usd: 2, currency: 'NGN', fx_rate: 1500, charged_amount: 3750,
            lines: [{ category: 'web', amount_usd: 6, included_usd: 0 }],
        }) as never);
        expect(doc.lines[0]).toMatchObject({ title: 'Usage', amountUsd: 2 });
        expect(doc.lines[1]).toMatchObject({ title: 'Card Processing Fee', amountUsd: 0.5 });
        expect(doc.notes?.at(-1)).toBe('Charged ₦3,750.00 to your card at ₦1,500 per dollar.');
    });
});

describe('billing afterwards by default', () => {
    it('is turned on by the hourly run only once platform prices start', async () => {
        const { runUsageBilling } = await import('@/lib/billing/usage-bills');
        const before = fakeDb({}, { run_period_bills: [], pause_overdue_postpaid: [], enable_default_postpaid: ['a', 'b'] });
        expect((await runUsageBilling(before.db, new Date('2026-12-20T00:00:00Z'))).defaulted_on).toBe(0);
        expect(before.rpc).not.toHaveBeenCalledWith('enable_default_postpaid', expect.anything());

        const after = fakeDb({}, { run_period_bills: [], pause_overdue_postpaid: [], enable_default_postpaid: ['a', 'b'] });
        expect((await runUsageBilling(after.db, new Date('2027-01-01T01:00:00Z'))).defaulted_on).toBe(2);
        expect(after.rpc).toHaveBeenCalledWith('enable_default_postpaid', {});
    });
});

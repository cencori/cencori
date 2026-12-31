import { beforeEach, describe, expect, it, vi } from 'vitest';
import Stripe from 'stripe';

const SECRET = vi.hoisted(() => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_unused';
    return process.env.STRIPE_BILLING_WEBHOOK_SECRET = 'whsec_test';
});

const api = vi.hoisted(() => ({ subscription: null as unknown, cancel: vi.fn(), topup: vi.fn(), adopt: vi.fn(), record: vi.fn(), bachsCancel: vi.fn() }));
type Row = Record<string, unknown>;
const store: Record<string, Row[]> = {};

vi.mock('@/lib/billing/stripe', async (original) => {
    const real = await original<typeof import('@/lib/billing/stripe')>();
    const { webhooks } = real.stripeBilling();
    return {
        ...real,
        cancelStripeSubscription: api.cancel,
        stripeBilling: () => ({
            webhooks,
            subscriptions: { retrieve: async () => api.subscription },
            setupIntents: { retrieve: async () => ({ payment_method: 'pm_new' }) },
            invoicePayments: { list: async () => ({ data: [{ payment: { payment_intent: 'pi_1' } }] }) },
            paymentIntents: { retrieve: async () => ({ id: 'pi_1', amount_received: 2000, currency: 'usd', created: 1, latest_charge: { created: 1, billing_details: { email: 'a@example.com' }, balance_transaction: { fee: 88, net: 1912, currency: 'usd' } } }) },
        }),
    };
});
vi.mock('@/lib/bachsClient', async (original) => ({
    ...(await original<typeof import('@/lib/bachsClient')>()),
    getSubscription: async () => ({ status: 'paused' }),
    cancelSubscription: api.bachsCancel,
}));
vi.mock('@/lib/billing/paid-credit-topups', () => ({ applyPaidCreditTopup: api.topup }));
vi.mock('@/lib/billing/saved-cards', () => ({ adoptCard: api.adopt }));
vi.mock('@/lib/billing/payments-ledger', () => ({ recordPaymentSafely: api.record }));
vi.mock('@/lib/supabaseAdmin', () => ({
    createAdminClient: () => ({
        from: (name: string) => {
            const rows = (store[name] ??= []);
            const filters: Array<(row: Row) => boolean> = [];
            let patch: Row | null = null;
            const run = () => {
                const found = rows.filter((row) => filters.every((f) => f(row)));
                if (patch) found.forEach((row) => Object.assign(row, patch));
                return found;
            };
            const query = {
                select: () => query,
                eq: (key: string, value: unknown) => { filters.push((row) => row[key] === value); return query; },
                update: (value: Row) => { patch = value; return query; },
                insert: async (row: Row) => { rows.push(row); return { error: null }; },
                upsert: async (row: Row) => { rows.push({ ...row }); return { error: null }; },
                maybeSingle: async () => ({ data: run()[0] ? { ...run()[0] } : null, error: null }),
                then: (done: (value: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(done),
            };
            return query;
        },
    }),
}));

import { POST } from '@/app/api/billing/stripe-webhook/route';

let events = 0;
const send = async (type: string, object: unknown, secret = SECRET) => {
    const payload = JSON.stringify({ id: `evt_${++events}`, object: 'event', type, data: { object } });
    const signature = new Stripe('sk_test_unused').webhooks.generateTestHeaderString({ payload, secret });
    return (await POST(new Request('http://x', { method: 'POST', body: payload, headers: { 'stripe-signature': signature } }) as never)).status;
};
const subscription = (over: Row = {}) => ({
    id: 'sub_new', status: 'active', customer: 'cus_1', metadata: { org_id: 'o1', tier: 'pro' }, default_payment_method: 'pm_1',
    items: { data: [{ current_period_start: 1_800_000_000, current_period_end: 1_802_592_000, price: { recurring: { interval: 'month' } } }] }, ...over,
});
const org = () => store.organizations[0];

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    store.organizations = [{ id: 'o1', subscription_tier: 'free', subscription_id: null, billing_provider: null, bachs_customer_id: null }];
    store.webhook_events = [];
    store.retired_card_subscriptions = [];
    api.subscription = subscription();
});

describe('Pro on Stripe', () => {
    it('gives Pro for the paid period and keeps the card', async () => {
        expect(await send('checkout.session.completed', { id: 'cs_0', mode: 'subscription', subscription: 'sub_new', customer: 'cus_1', metadata: { org_id: 'o1' } })).toBe(200);
        expect(org()).toMatchObject({ subscription_tier: 'pro', subscription_status: 'active', billing_provider: 'stripe', subscription_id: 'sub_new', stripe_customer_id: 'cus_1', subscription_current_period_end: new Date(1_802_592_000_000).toISOString() });
        expect(api.adopt).toHaveBeenCalledWith('o1', { bachs: null, stripe: 'cus_1' }, { provider: 'stripe', id: 'pm_1' }, expect.anything());
    });

    it('is sent again when the card could not be saved, keeping Pro', async () => {
        const done = { id: 'cs_0', mode: 'subscription', subscription: 'sub_new', customer: 'cus_1', metadata: { org_id: 'o1' } };
        api.adopt.mockRejectedValueOnce(new Error('down'));
        expect(await send('checkout.session.completed', done)).toBe(500);
        expect(org().subscription_tier).toBe('pro');
        expect(await send('checkout.session.completed', done)).toBe(200);
        expect(api.adopt).toHaveBeenCalledTimes(2);
    });

    it('replaces a card subscription on Bachs, which is canceled there', async () => {
        Object.assign(org(), { subscription_tier: 'pro', subscription_id: 'bachs_sub', billing_provider: 'bachs', bachs_customer_id: 'cust_1' });
        api.subscription = subscription({ status: 'trialing' });
        await send('customer.subscription.created', { id: 'sub_new' });
        expect(org()).toMatchObject({ billing_provider: 'stripe', subscription_id: 'sub_new', subscription_status: 'active' });
        expect(store.retired_card_subscriptions[0]).toMatchObject({ subscription_id: 'bachs_sub', provider: 'bachs', canceled_at: expect.any(String) });
        expect(api.bachsCancel).toHaveBeenCalledWith('bachs_sub', expect.any(String));
    });

    it('keeps Pro on a failed renewal, for the grace period to run', async () => {
        await send('customer.subscription.created', { id: 'sub_new' });
        api.subscription = subscription({ status: 'past_due' });
        await send('invoice.payment_failed', { id: 'in_1', parent: { subscription_details: { subscription: 'sub_new' } } });
        expect(org()).toMatchObject({ subscription_tier: 'pro', subscription_status: 'past_due' });
    });

    it('goes to Free when it ends', async () => {
        await send('customer.subscription.created', { id: 'sub_new' });
        api.subscription = subscription({ status: 'canceled' });
        await send('customer.subscription.deleted', { id: 'sub_new' });
        expect(org()).toMatchObject({ subscription_tier: 'free', subscription_status: 'cancelled' });
    });

    it.each([['an older one ending', 'canceled'], ['one never paid for', 'incomplete']])('ignores %s', async (_name, status) => {
        Object.assign(org(), { subscription_tier: 'pro', subscription_id: 'sub_current', billing_provider: 'stripe' });
        const before = { ...org() };
        api.subscription = subscription({ status });
        expect(await send('customer.subscription.updated', { id: 'sub_new' })).toBe(200);
        expect(org()).toEqual(before);
    });

    it('records a paid invoice with its fee, and not a free one', async () => {
        const invoice = { id: 'in_1', amount_paid: 2000, customer: 'cus_1', parent: { subscription_details: { subscription: 'sub_new', metadata: { org_id: 'o1' } } } };
        await send('invoice.paid', invoice);
        expect(api.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ provider: 'stripe', provider_payment_id: 'pi_1', organization_id: 'o1', product_type: 'subscription', billing_interval: 'month', amount_usd: 20, processing_fee: 0.88 }), 'Stripe');
        api.record.mockClear();
        await send('invoice.paid', { ...invoice, amount_paid: 0 });
        expect(api.record).not.toHaveBeenCalled();
    });
});

describe('credits and cards on Stripe', () => {
    const session = { id: 'cs_1', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_1', currency: 'usd', amount_total: 5000, metadata: { org_id: 'o1', purchase_type: 'credits_topup', pack: 'growth' } };

    it('adds the credit a pack buys', async () => {
        expect(await send('checkout.session.completed', session)).toBe(200);
        expect(api.topup).toHaveBeenCalledWith(expect.objectContaining({ provider: 'stripe', paymentReference: 'pi_1', organizationId: 'o1', amountUsd: 47.25 }));
    });

    it('adds nothing for the wrong amount, or before it is paid', async () => {
        expect(await send('checkout.session.completed', { ...session, amount_total: 100 })).toBe(500);
        expect(await send('checkout.session.completed', { ...session, payment_status: 'unpaid' })).toBe(200);
        expect(api.topup).not.toHaveBeenCalled();
    });

    it('uses a card saved without a payment', async () => {
        await send('checkout.session.completed', { id: 'cs_2', mode: 'setup', setup_intent: 'seti_1', customer: 'cus_1', metadata: { org_id: 'o1', purchase_type: 'card_setup' } });
        expect(api.adopt).toHaveBeenCalledWith('o1', expect.anything(), { provider: 'stripe', id: 'pm_new' }, expect.anything());
    });

    it('refuses an event Stripe did not sign', async () => {
        expect(await send('checkout.session.completed', session, 'whsec_other')).toBe(400);
        expect(api.topup).not.toHaveBeenCalled();
    });
});

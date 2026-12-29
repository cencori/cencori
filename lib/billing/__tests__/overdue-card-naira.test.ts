import { beforeEach, describe, expect, it, vi } from 'vitest';

const bachs = vi.hoisted(() => ({ event: null as unknown, charge: null as unknown, getSubscription: vi.fn(), cancelSubscription: vi.fn() }));
type Row = Record<string, unknown>;
const store: Record<string, Row[]> = {};

vi.mock('@/lib/bachsClient', async (original) => ({
    ...(await original<typeof import('@/lib/bachsClient')>()),
    verifyBachsWebhook: () => bachs.event,
    getCharge: async () => bachs.charge,
    getSubscription: bachs.getSubscription,
    cancelSubscription: bachs.cancelSubscription,
    getProductTypeFromId: () => 'subscription',
    getSubscriptionTierFromProductId: () => 'pro',
}));
vi.mock('@/lib/billing/usage-bills', () => ({ handleUsageBillCollection: async () => false }));
vi.mock('@/lib/tensor-renewals', () => ({ handleRenewalCollection: async () => false }));
vi.mock('@/lib/tensor-subscription-events', () => ({
    handleTensorSubscriptionLifecycle: async () => false,
    handleTensorSubscriptionInvoice: async () => false,
}));
vi.mock('@/lib/billing/payments-ledger', () => ({ bachsPaymentRow: () => null, recordPaymentSafely: async () => undefined }));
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
                select: () => query, limit: () => query,
                eq: (key: string, value: unknown) => { filters.push((row) => row[key] === value); return query; },
                is: (key: string, value: unknown) => { filters.push((row) => (row[key] ?? null) === value); return query; },
                update: (value: Row) => { patch = value; return query; },
                insert: async (row: Row) => { rows.push(row); return { error: null }; },
                upsert: async (row: Row) => { if (!rows.some((r) => r.subscription_id === row.subscription_id)) rows.push({ ...row }); return { error: null }; },
                maybeSingle: async () => ({ data: run()[0] ? { ...run()[0] } : null, error: null }),
                then: (done: (value: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(done),
            };
            return query;
        },
    }),
}));

import { POST } from '@/app/api/billing/webhook/route';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { cancelRetiredSubscriptions } from '@/lib/billing/retired-subscriptions';
import { canBuyNairaPass } from '@/lib/billing/naira-plan-pass';

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const metadata = { org_id: 'o1', purchase_type: 'plan_pass_ngn', tier: 'pro', interval: 'month' };
let events = 0;
const send = async (type: string, data: unknown) => {
    bachs.event = { id: `evt_${++events}`, type, data };
    return (await POST(new Request('http://x', { method: 'POST', body: '{}' }) as never)).status;
};
const pay = () => send('collection.succeeded', { charge_id: 'ch_1', checkout_id: 'co_1', metadata, customer: { id: 'cus_1' }, product_cart: null });
const oldSubscription = { subscription_id: 'sub_old', product_id: 'p', status: 'canceled', customer: { customer_id: 'cus_1' }, metadata: { org_id: 'o1' }, current_period_start: at(-33), current_period_end: at(-3) };
const org = () => store.organizations[0];

describe('an overdue card subscriber pays for Pro in naira', () => {
    beforeEach(() => {
        store.organizations = [{ id: 'o1', account_type: null, subscription_tier: 'pro', subscription_status: 'active', subscription_id: 'sub_old', billing_provider: 'bachs', bachs_customer_id: 'cus_1', subscription_current_period_end: at(-3) }];
        store.webhook_events = [];
        store.retired_card_subscriptions = [];
        bachs.charge = { charge_id: 'ch_1', status: 'succeeded', amount: '20000.00', currency: 'NGN', metadata, product_cart: [] };
        bachs.getSubscription.mockReset().mockResolvedValue({ id: 'sub_old', status: 'paused' });
        bachs.cancelSubscription.mockReset().mockResolvedValue(undefined);
    });

    it('gets a month from now, and the card subscription is canceled', async () => {
        expect(await pay()).toBe(200);
        expect(org()).toMatchObject({ subscription_tier: 'pro', subscription_status: 'active', subscription_id: null });
        expect(Date.parse(org().subscription_current_period_end as string)).toBeGreaterThan(Date.now() + 27 * DAY);
        expect(bachs.cancelSubscription).toHaveBeenCalledWith('sub_old', expect.any(String));
        expect(store.retired_card_subscriptions[0].canceled_at).toBeTruthy();
    });

    it("keeps that Pro when the old subscription's webhooks arrive afterwards", async () => {
        await pay();
        const paid = { ...org() };
        for (const type of ['customer.subscription.updated', 'customer.subscription.deleted']) expect(await send(type, oldSubscription)).toBe(200);
        for (const type of ['invoice.payment_failed', 'invoice.paid']) {
            expect(await send(type, { subscription: { subscription_id: 'sub_old' }, charge: null, period_start: at(-3), period_end: at(27) })).toBe(200);
        }
        expect(org()).toEqual(paid);
    });

    it('still gives Pro when Bachs refuses the cancel, and cancels on a later run', async () => {
        bachs.cancelSubscription.mockRejectedValueOnce(new Error('Bachs API error 403'));
        expect(await pay()).toBe(200);
        expect(org().subscription_id).toBeNull();
        expect(store.retired_card_subscriptions[0].canceled_at ?? null).toBeNull();
        expect(await cancelRetiredSubscriptions(createAdminClient())).toEqual({ canceled: 1, failed: 0 });
        expect(await cancelRetiredSubscriptions(createAdminClient())).toEqual({ canceled: 0, failed: 0 });
    });

    it('does not cancel one that already ended at Bachs', async () => {
        bachs.getSubscription.mockResolvedValue({ id: 'sub_old', status: 'canceled' });
        await pay();
        expect(bachs.cancelSubscription).not.toHaveBeenCalled();
        expect(store.retired_card_subscriptions[0].canceled_at).toBeTruthy();
    });

    it('leaves a card subscription that is paid alone', async () => {
        org().subscription_current_period_end = at(10);
        expect(canBuyNairaPass(org())).toBe(false);
        await pay();
        expect(org().subscription_id).toBe('sub_old');
        expect(bachs.cancelSubscription).not.toHaveBeenCalled();
    });

    it("still ends Pro when a current subscription is canceled", async () => {
        await send('customer.subscription.deleted', oldSubscription);
        expect(org().subscription_tier).toBe('free');
    });
});

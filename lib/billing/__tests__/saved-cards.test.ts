import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BachsSavedPaymentMethod } from '@/lib/bachsClient';

const { list, setDefault, remove, stripeList, stripeDefault, stripeRemove } = vi.hoisted(() => ({
    list: vi.fn(),
    setDefault: vi.fn(),
    remove: vi.fn(),
    stripeList: vi.fn(),
    stripeDefault: vi.fn(),
    stripeRemove: vi.fn(),
}));
vi.mock('@/lib/bachsClient', () => ({
    listSavedPaymentMethods: list,
    setDefaultPaymentMethod: setDefault,
    removePaymentMethod: remove,
}));
vi.mock('@/lib/billing/stripe', () => ({ listStripeCards: stripeList, setDefaultStripeCard: stripeDefault, removeStripeCard: stripeRemove }));
vi.mock('@/lib/supabaseAdmin', () => ({ createAdminClient: () => { throw new Error('pass a db'); } }));

import { handlePaymentMethodSaved, makeDefaultCard, removeCard, savedEventCustomerId, syncSavedCards, toSavedCard, usableCards } from '@/lib/billing/saved-cards';

function pm(over: Partial<BachsSavedPaymentMethod>): BachsSavedPaymentMethod {
    return {
        id: 'pm_1', customer_id: 'cust_1', type: 'card', card_brand: 'visa', card_last4: '4242',
        card_exp_month: 12, card_exp_year: 2030, currency: 'USD', status: 'active', is_default: true,
        created_at: '2026-12-13T10:00:00Z', ...over,
    };
}

function fakeDb(orgs: Array<{ id: string; bachs_customer_id: string | null }>, recorded: Record<string, unknown> | null = null) {
    const upserts: Array<Record<string, unknown>> = [];
    const db = {
        upserts,
        from(table: string) {
            if (table === 'billing_accounts') {
                const account = {
                    select: () => account,
                    eq: () => account,
                    maybeSingle: async () => ({ data: recorded, error: null }),
                    upsert: async (row: Record<string, unknown>) => { upserts.push(row); return { error: null }; },
                };
                return account;
            }
            const filters: Array<[string, unknown]> = [];
            const chain = {
                select: () => chain,
                limit: () => chain,
                eq: (col: string, val: unknown) => { filters.push([col, val]); return chain; },
                maybeSingle: async () => ({
                    data: orgs.find((o) => filters.every(([c, v]) => (o as Record<string, unknown>)[c] === v)) ?? null,
                    error: null,
                }),
            };
            return chain;
        },
    };
    return db;
}

describe('saved cards', () => {
    beforeEach(() => vi.clearAllMocks());

    it('marks a card expired only after its expiry month', () => {
        const now = new Date('2026-12-13T00:00:00Z');
        expect(toSavedCard(pm({ card_exp_month: 12, card_exp_year: 2026 }), now).expired).toBe(false);
        expect(toSavedCard(pm({ card_exp_month: 11, card_exp_year: 2026 }), now).expired).toBe(true);
        expect(toSavedCard(pm({ card_exp_month: 1, card_exp_year: 2025 }), now).expired).toBe(true);
    });

    it('keeps active cards only, default first', () => {
        const out = usableCards([
            pm({ id: 'a', is_default: false }),
            pm({ id: 'b', status: 'deleted', is_default: false }),
            pm({ id: 'c', is_default: true }),
        ]);
        expect(out.map((c) => c.id)).toEqual(['c', 'a']);
    });

    it('records the default card in billing_accounts', async () => {
        list.mockResolvedValueOnce([pm({ id: 'pm_x', is_default: false }), pm({ id: 'pm_d', card_last4: '0341' })]);
        const db = fakeDb([]);
        const cards = await syncSavedCards('org', { bachs: 'cust_1', stripe: null }, db as never);
        expect(cards.map((c) => c.id)).toEqual(['pm_d', 'pm_x']);
        expect(db.upserts[0]).toMatchObject({ organization_id: 'org', bachs_customer_id: 'cust_1', default_payment_method_id: 'pm_d', card_last4: '0341' });
    });

    it('clears the default card when the last one is removed', async () => {
        remove.mockResolvedValueOnce(undefined);
        list.mockResolvedValueOnce([pm({})]).mockResolvedValueOnce([]);
        const db = fakeDb([]);
        expect(await removeCard('org', { bachs: 'cust_1', stripe: null }, 'pm_1', db as never)).toEqual([]);
        expect(remove).toHaveBeenCalledWith('cust_1', 'pm_1');
        expect(db.upserts[0]).toMatchObject({ default_payment_method_id: null, card_last4: null });
    });

    const both = { bachs: 'cust_1', stripe: 'cus_1' };

    it('lists cards from both, keeping the recorded default', async () => {
        list.mockResolvedValueOnce([pm({ id: 'pm_naira', currency: 'NGN' })]);
        stripeList.mockResolvedValueOnce([pm({ id: 'pm_dollar' })]);
        const db = fakeDb([], { default_payment_method_id: 'pm_naira', card_provider: 'bachs' });
        const cards = await syncSavedCards('org', both, db as never);
        expect(cards.map((c) => [c.id, c.isDefault])).toEqual([['pm_naira', true], ['pm_dollar', false]]);
        expect(db.upserts[0]).toMatchObject({ card_provider: 'bachs', stripe_customer_id: 'cus_1' });
    });

    it('makes a Stripe card the default there and on record', async () => {
        list.mockResolvedValue([pm({ id: 'pm_naira' })]);
        stripeList.mockResolvedValue([pm({ id: 'pm_dollar', is_default: false })]);
        const db = fakeDb([], { default_payment_method_id: 'pm_naira', card_provider: 'bachs' });
        const cards = await makeDefaultCard('org', both, 'pm_dollar', db as never);
        expect(stripeDefault).toHaveBeenCalledWith('cus_1', 'pm_dollar');
        expect(cards[0]).toMatchObject({ id: 'pm_dollar', isDefault: true });
        expect(db.upserts[0]).toMatchObject({ card_provider: 'stripe', default_payment_method_id: 'pm_dollar' });
    });

    it("refuses a card that isn't the organization's", async () => {
        list.mockResolvedValue([]);
        stripeList.mockResolvedValue([pm({})]);
        await expect(removeCard('org', both, 'pm_someone_elses', fakeDb([]) as never)).rejects.toThrow('No such card');
        expect(stripeRemove).not.toHaveBeenCalled();
    });

    it('shows what it can when one provider is down, without changing the record', async () => {
        list.mockRejectedValueOnce(new Error('Bachs is down'));
        stripeList.mockResolvedValueOnce([pm({ id: 'pm_dollar' })]);
        const db = fakeDb([], { default_payment_method_id: 'pm_naira', card_provider: 'bachs' });
        expect(await syncSavedCards('org', both, db as never)).toHaveLength(1);
        expect(db.upserts).toEqual([]);
    });

    it('reads the customer from any of the shapes the event may use', () => {
        expect(savedEventCustomerId({ customer_id: 'a' })).toBe('a');
        expect(savedEventCustomerId({ customer: 'b' })).toBe('b');
        expect(savedEventCustomerId({ customer: { id: 'c' } })).toBe('c');
        expect(savedEventCustomerId({ customer: { customer_id: 'd' } })).toBe('d');
        expect(savedEventCustomerId({})).toBeNull();
    });

    it('syncs the organization a payment_method.saved event belongs to', async () => {
        list.mockResolvedValue([pm({})]);
        const db = fakeDb([{ id: 'org', bachs_customer_id: 'cust_1' }]);
        expect(await handlePaymentMethodSaved({ customer_id: 'cust_1', payment_method_id: 'pm_1' }, db as never)).toBe(true);
        expect(list).toHaveBeenCalledWith('cust_1');
        expect(db.upserts[0]).toMatchObject({ organization_id: 'org' });
    });

    it('falls back to the checkout org_id, and ignores customers of no organization', async () => {
        list.mockResolvedValue([pm({})]);
        const db = fakeDb([{ id: 'org', bachs_customer_id: 'cust_1' }]);
        expect(await handlePaymentMethodSaved({ metadata: { org_id: 'org' } }, db as never)).toBe(true);
        expect(await handlePaymentMethodSaved({ customer_id: 'cust_tensor' }, fakeDb([]) as never)).toBe(false);
    });
});

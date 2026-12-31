import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({ role: 'admin', account: null as Record<string, unknown> | null, accountError: null as { message: string } | null }));
const { list, setup } = vi.hoisted(() => ({ list: vi.fn(), setup: vi.fn() }));

vi.mock('@/lib/bachsClient', async (original) => ({ ...(await original<Record<string, unknown>>()), listSavedPaymentMethods: list }));
vi.mock('@/lib/billing/stripe', () => ({ ensureStripeCustomer: async () => 'cus_1', cardSetupCheckout: setup }));
vi.mock('@/lib/supabaseServer', () => ({ createServerClient: async () => ({}) }));
vi.mock('@/lib/auth/get-auth-user', () => ({ getAuthUser: async () => ({ data: { user: { id: 'u1', email: 'a@example.com', user_metadata: {} } }, error: null }) }));
vi.mock('@/lib/supabaseAdmin', () => ({
    createAdminClient: () => ({
        from: (table: string) => {
            const q = {
                select: () => q,
                eq: () => q,
                maybeSingle: async () => {
                    if (table === 'organizations') return { data: { id: 'o1', slug: 'org', name: 'Org', owner_id: 'someone', billing_email: null, bachs_customer_id: 'cust_1' }, error: null };
                    if (table === 'organization_members') return { data: { role: state.role }, error: null };
                    return { data: state.account, error: state.accountError };
                },
            };
            return q;
        },
    }),
}));

import { GET, POST } from '@/app/api/billing/cards/route';

const read = () => GET(new NextRequest('http://localhost/api/billing/cards?orgId=o1'));
const add = () => POST(new NextRequest('http://localhost/api/billing/cards', { method: 'POST', body: JSON.stringify({ orgId: 'o1' }) }));

beforeEach(() => {
    Object.assign(state, { role: 'admin', account: null, accountError: null });
    list.mockReset().mockRejectedValue(new Error('Bachs API error 403: missing required scope'));
    setup.mockReset().mockResolvedValue('https://pay.example/setup');
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('the cards list when the provider cannot be read', () => {
    it('still lets an admin add a card', async () => {
        const response = await read();
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ cards: [], canManage: true });
        expect(await (await add()).json()).toEqual({ url: 'https://pay.example/setup' });
    });

    it('shows the card on record', async () => {
        state.account = { default_payment_method_id: 'pm_1', card_brand: 'visa', card_last4: '4242', card_exp_month: 12, card_exp_year: 2090, card_currency: 'USD' };
        expect((await (await read()).json()).cards).toEqual([{ id: 'pm_1', brand: 'visa', last4: '4242', expMonth: 12, expYear: 2090, currency: 'USD', isDefault: true, expired: false }]);
    });

    it('fails only when the record cannot be read either', async () => {
        state.accountError = { message: 'down' };
        expect((await read()).status).toBe(502);
    });

    it('does not let a member add a card', async () => {
        state.role = 'member';
        expect(await (await read()).json()).toMatchObject({ canManage: false });
        expect((await add()).status).toBe(403);
        expect(setup).not.toHaveBeenCalled();
    });
});

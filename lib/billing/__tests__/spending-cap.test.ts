import { beforeEach, describe, expect, it, vi } from 'vitest';

const { store, triggerWebhooks, sendEmail, rpc } = vi.hoisted(() => ({
    store: new Map<string, string>(),
    triggerWebhooks: vi.fn().mockResolvedValue(undefined),
    sendEmail: vi.fn().mockResolvedValue(undefined),
    rpc: vi.fn(),
}));

vi.mock('@/lib/redis', () => ({
    createRedisClient: () => ({
        get: vi.fn(async (key: string) => store.get(key) ?? null),
        set: vi.fn(async (key: string, value: string) => { store.set(key, value); return 'OK'; }),
        del: vi.fn(async (key: string) => { store.delete(key); return 1; }),
    }),
}));

function table(name: string) {
    const rows: Record<string, unknown[]> = {
        organizations: [{ name: 'Acme' }],
        projects: [{ id: 'p1' }, { id: 'p2' }],
        organization_members: [{ profiles: { email: 'owner@acme.test' } }],
    };
    const result = { data: rows[name] ?? [], error: null };
    const chain: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'limit']) chain[m] = () => chain;
    chain.maybeSingle = async () => ({ data: (rows[name] ?? [])[0] ?? null, error: null });
    chain.then = (resolve: (v: unknown) => unknown) => resolve(result);
    return chain;
}
vi.mock('@/lib/supabaseAdmin', () => ({ createAdminClient: () => ({ from: table, rpc }) }));
vi.mock('@/lib/webhooks/trigger', () => ({ triggerWebhooks }));
vi.mock('@/lib/email/sendbyte', () => ({ sendEmail }));
vi.mock('@/lib/billing/org-admin-emails', () => ({ organizationAdminEmails: async () => ['owner@acme.test'] }));

async function load() {
    vi.resetModules();
    process.env.UPSTASH_REDIS_REST_URL = 'https://redis.test';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'token';
    return import('@/lib/billing/spending-cap');
}

describe('spending cap', () => {
    beforeEach(() => {
        store.clear();
        vi.clearAllMocks();
    });

    it('alerts once per level by email and webhook, without pausing before 100%', async () => {
        const cap = await load();
        await cap.handleCapCharge('org', { period: '2026-12', spend_usd: 50, spending_cap_usd: 100, alert_pct: 50, cap_reached: false });
        expect(sendEmail).toHaveBeenCalledTimes(1);
        expect(sendEmail.mock.calls[0][0].subject).toBe('Acme has used 50% of its Cencori spending cap');
        expect(triggerWebhooks).toHaveBeenCalledTimes(2);
        expect(triggerWebhooks).toHaveBeenCalledWith('p1', 'spending_cap.threshold', expect.objectContaining({ level: 50, spend_usd: 50, spending_cap_usd: 100, cap_reached: false }));
        expect(await cap.isSpendingCapReached('org')).toBe(false);
    });

    it('pauses paid calls at 100%, and the cap can be lifted', async () => {
        const cap = await load();
        await cap.handleCapCharge('org', { period: '2026-12', spend_usd: 101, spending_cap_usd: 100, alert_pct: 100, cap_reached: true });
        expect(sendEmail.mock.calls[0][0].subject).toBe('Acme reached its $100.00 Cencori spending cap');
        expect(await cap.isSpendingCapReached('org')).toBe(true);

        rpc.mockResolvedValueOnce({ data: { success: true, spend_usd: 101, cap_reached: false }, error: null });
        expect(await cap.setSpendingCap('org', 200)).toEqual({ ok: true, spend_usd: 101, cap_reached: false });
        expect(rpc).toHaveBeenCalledWith('set_spending_cap', { p_org_id: 'org', p_cap_usd: 200 });
        expect(await cap.isSpendingCapReached('org')).toBe(false);
    });

    it('shares the flag between servers through Redis', async () => {
        const first = await load();
        await first.handleCapCharge('org', { period: '2026-12', cap_reached: true });
        const second = await load();
        expect(await second.isSpendingCapReached('org')).toBe(true);
        expect(await second.isSpendingCapReached('other-org')).toBe(false);
    });

    it('sends nothing for a charge that crossed no level', async () => {
        const cap = await load();
        await cap.handleCapCharge('org', { period: '2026-12', spend_usd: 10, spending_cap_usd: 100, alert_pct: null, cap_reached: false });
        expect(sendEmail).not.toHaveBeenCalled();
        expect(triggerWebhooks).not.toHaveBeenCalled();
    });

    it('reports a refused cap', async () => {
        const cap = await load();
        rpc.mockResolvedValueOnce({ data: { success: false, error_message: 'Cap must be above zero' }, error: null });
        expect(await cap.setSpendingCap('org', 0)).toEqual({ ok: false, error: 'Cap must be above zero' });
    });
});

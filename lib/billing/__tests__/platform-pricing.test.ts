import { beforeEach, describe, expect, it, vi } from 'vitest';

const deductCredits = vi.fn(async () => true);
const recordFreeUsage = vi.fn(async () => undefined);
vi.mock('@/lib/credits', () => ({ deductCredits, recordFreeUsage }));

let existingCharge: { id: string } | null = null;
let tier: string | null = 'pro';
vi.mock('@/lib/supabaseAdmin', () => ({
    createAdminClient: () => ({
        from: (table: string) => {
            const q = {
                select: () => q,
                eq: () => q,
                maybeSingle: async () => ({
                    data: table === 'organizations' ? { subscription_tier: tier } : existingCharge,
                }),
            };
            return q;
        },
    }),
}));

const { chargePlatformUsage, platformCharge, platformPricesLive, PLATFORM_PRICES_START } = await import('@/lib/billing/platform-pricing');

const LIVE = new Date('2027-02-01T00:00:00Z');
const BEFORE = new Date('2026-12-20T00:00:00Z');

describe('platform prices', () => {
    beforeEach(() => {
        deductCredits.mockClear();
        recordFreeUsage.mockClear();
        existingCharge = null;
        tier = 'pro';
    });

    it('start on the notice date', () => {
        expect(platformPricesLive(new Date(Date.parse(PLATFORM_PRICES_START) - 1))).toBe(false);
        expect(platformPricesLive(new Date(PLATFORM_PRICES_START))).toBe(true);
    });

    it('charge the agent browser and its proxy data from launch, before the notice date', () => {
        expect(platformCharge('web.agent_browser', 10, BEFORE)).toBe(0.05);
        expect(platformCharge('web.proxy_data', 5, BEFORE)).toBe(0.1);
        expect(platformCharge('web.browse', 10, BEFORE)).toBe(0);
        expect(platformCharge('web.agent_browser', 10, new Date('2026-12-18T23:59:59Z'))).toBe(0);
    });

    it('price by quantity', () => {
        expect(platformCharge('runtime.runs', 1, LIVE)).toBe(0.005);
        expect(platformCharge('memory.searches', 2, LIVE)).toBe(0.01);
        expect(platformCharge('vision.documents', 10, LIVE)).toBe(0.03);
        expect(platformCharge('observability.traces', 100_000, LIVE)).toBe(8);
        expect(platformCharge('runtime.runs', 0, LIVE)).toBe(0);
        expect(platformCharge('runtime.runs', 1, BEFORE)).toBe(0);
    });

    it('charges the meter with its usage record', async () => {
        const amount = await chargePlatformUsage({
            organizationId: 'org', meter: 'apps.tool_calls', reference: 'r1', endpoint: 'apps/gmail', detail: 'gmail', projectId: 'p', now: LIVE,
        });
        expect(amount).toBe(0.001);
        expect(deductCredits).toHaveBeenCalledWith('org', 0.001, 'Usage charge: apps/gmail', 'r1', expect.objectContaining({
            meter: 'apps.tool_calls', category: 'apps', detail: 'gmail', project_id: 'p', quantity: 1, unit: 'calls',
        }));
    });

    it('records at $0 before prices start, and on Enterprise', async () => {
        await chargePlatformUsage({ organizationId: 'org', meter: 'runtime.runs', reference: 'r2', now: BEFORE });
        tier = 'enterprise';
        await chargePlatformUsage({ organizationId: 'org', meter: 'runtime.runs', reference: 'r3', now: LIVE });
        expect(deductCredits).not.toHaveBeenCalled();
        expect(recordFreeUsage).toHaveBeenCalledTimes(2);
    });

    it('never charges the same reference twice', async () => {
        existingCharge = { id: 'tx' };
        expect(await chargePlatformUsage({ organizationId: 'org', meter: 'runtime.runs', reference: 'r4', now: LIVE })).toBe(0);
        expect(deductCredits).not.toHaveBeenCalled();
    });
});

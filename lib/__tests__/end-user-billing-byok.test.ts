import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const mockRpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabaseAdmin', () => ({
    createAdminClient: () => ({ rpc: mockRpc }),
}));

import { recordEndUserUsageAsync, resellerCostBasisUsd } from '@/lib/end-user-billing';

describe('BYOK end-user billing', () => {
    beforeEach(() => {
        mockRpc.mockReset();
        mockRpc.mockResolvedValue({ data: { recorded: true, charge: 0.012, currency: 'USD' }, error: null });
    });

    it('marks up the provider cost when Cencori charges nothing (own key)', () => {
        expect(resellerCostBasisUsd({ providerUsd: 0.01, cencoriChargeUsd: 0 })).toBe(0.01);
    });

    it('marks up what Cencori charged when it charged something', () => {
        expect(resellerCostBasisUsd({ providerUsd: 0.01, cencoriChargeUsd: 0.015 })).toBe(0.015);
        expect(resellerCostBasisUsd({ providerUsd: Number.NaN, cencoriChargeUsd: Number.NaN })).toBe(0);
    });

    it('converts a legacy queued task into a ledger event with a stable ref', async () => {
        await recordEndUserUsageAsync({
            projectId: 'project-1',
            externalUserId: 'customer-1',
            requestId: 'req-9',
            tokens: { prompt: 800, completion: 200, total: 1000 },
            cost: { providerUsd: 0.01, cencoriChargeUsd: 0 },
        } as never);

        expect(mockRpc).toHaveBeenCalledWith('record_end_user_usage', expect.objectContaining({
            p_project_id: 'project-1',
            p_external_user_id: 'customer-1',
            p_prompt_tokens: 800,
            p_completion_tokens: 200,
            p_provider_cost_usd: 0.01,
            p_cost_basis_usd: 0.01,
        }));
        const args = mockRpc.mock.calls[0][1];
        expect(typeof args.p_ref).toBe('string');
        expect(args.p_ref.length).toBeGreaterThan(0);
    });
});

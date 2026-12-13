import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc, invalidateCreditsBalance, setCachedCreditsBalance } = vi.hoisted(() => ({
  rpc: vi.fn(),
  invalidateCreditsBalance: vi.fn().mockResolvedValue(undefined),
  setCachedCreditsBalance: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  createAdminClient: () => ({ rpc }),
}));
vi.mock('@/lib/config-cache', () => ({
  getCachedCreditsBalance: vi.fn().mockResolvedValue(null),
  invalidateCreditsBalance,
  setCachedCreditsBalance,
}));

import { deductCredits } from '@/lib/credits';

describe('credit deduction cache', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('invalidates rather than caching an RPC result that can arrive out of order', async () => {
    rpc.mockResolvedValue({ data: [{ success: true, new_balance: 8 }], error: null });
    expect(await deductCredits('org-1', 1, 'test')).toBe(true);
    expect(invalidateCreditsBalance).toHaveBeenCalledWith('org-1');
    expect(setCachedCreditsBalance).not.toHaveBeenCalled();
  });

  it('charges through charge_organization_usage with the meter read from the description', async () => {
    rpc.mockResolvedValue({ data: { success: true, new_balance: 3, included: 1 }, error: null });
    expect(await deductCredits('org-1', 1, 'Usage charge: web/search', 'req-1')).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('charge_organization_usage', expect.objectContaining({
      p_org_id: 'org-1', p_amount: 1, p_reference_id: 'req-1',
      p_usage: expect.objectContaining({ meter: 'web.searches', category: 'web', endpoint: 'web/search', quantity: 1 }),
    }));
  });

  it('uses the usage it is given over the description', async () => {
    rpc.mockResolvedValue({ data: { success: true }, error: null });
    await deductCredits('org-1', 1, 'Usage charge: API', 'req-2', { meter: 'voice.tts', category: 'voice', detail: 'sonic-2' });
    expect(rpc).toHaveBeenCalledWith('charge_organization_usage', expect.objectContaining({
      p_usage: { meter: 'voice.tts', category: 'voice', detail: 'sonic-2' },
    }));
  });

  it('falls back to charge_organization_credits before the migration has run, keeping the meter', async () => {
    rpc
      .mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'not found' } })
      .mockResolvedValueOnce({ data: { success: true, shortfall: 0 }, error: null });
    expect(await deductCredits('org-1', 2, 'Usage charge: audio/transcriptions', 'req-3')).toBe(true);
    expect(rpc).toHaveBeenNthCalledWith(2, 'charge_organization_credits', expect.objectContaining({
      p_metadata: { service: 'voice', meter: 'voice.stt' },
    }));
  });

  it('refuses rather than falls back on any other database error', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: '57014', message: 'canceling statement' } });
    expect(await deductCredits('org-1', 1, 'Usage charge: API', 'req-4')).toBe(false);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

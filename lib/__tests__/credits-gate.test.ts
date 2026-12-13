import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { getCachedCreditsBalance, rpc } = vi.hoisted(() => ({ getCachedCreditsBalance: vi.fn(), rpc: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ createAdminClient: () => ({ rpc }) }));
const { isSpendingCapReached } = vi.hoisted(() => ({ isSpendingCapReached: vi.fn() }));
vi.mock('@/lib/billing/spending-cap', () => ({ isSpendingCapReached }));
vi.mock('@/lib/config-cache', () => ({
  getCachedCreditsBalance,
  invalidateCreditsBalance: vi.fn(),
  setCachedCreditsBalance: vi.fn().mockResolvedValue(undefined),
}));

async function load() {
  vi.resetModules();
  return import('@/lib/credits');
}

describe('getCreditsBalanceForGate', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getCachedCreditsBalance.mockReset();
    rpc.mockReset();
    rpc.mockResolvedValue({ data: 0, error: null });
    isSpendingCapReached.mockReset();
    isSpendingCapReached.mockResolvedValue(false);
  });
  afterEach(() => vi.useRealTimers());

  it('reuses a healthy balance for a few seconds, then reads again', async () => {
    const { getCreditsBalanceForGate } = await load();
    getCachedCreditsBalance.mockResolvedValueOnce(25).mockResolvedValueOnce(24);
    expect(await getCreditsBalanceForGate('org')).toBe(25);
    expect(await getCreditsBalanceForGate('org')).toBe(25);
    expect(getCachedCreditsBalance).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(10_001);
    expect(await getCreditsBalanceForGate('org')).toBe(24);
    expect(getCachedCreditsBalance).toHaveBeenCalledTimes(2);
  });

  it('always reads fresh when the balance is low', async () => {
    const { getCreditsBalanceForGate } = await load();
    getCachedCreditsBalance.mockResolvedValueOnce(0.5).mockResolvedValueOnce(0);
    expect(await getCreditsBalanceForGate('org')).toBe(0.5);
    expect(await getCreditsBalanceForGate('org')).toBe(0);
    expect(getCachedCreditsBalance).toHaveBeenCalledTimes(2);
  });

  it("adds what's left of included usage when the wallet is low", async () => {
    const { getCreditsBalanceForGate } = await load();
    getCachedCreditsBalance.mockResolvedValueOnce(-0.07);
    rpc.mockResolvedValueOnce({ data: { included_remaining_usd: 5, postpaid_headroom_usd: 0 }, error: null });
    expect(await getCreditsBalanceForGate('org')).toBeCloseTo(4.93);
    expect(rpc).toHaveBeenCalledWith('billing_headroom', { p_org_id: 'org' });
  });

  it('adds what is left under the credit limit with billing afterwards on', async () => {
    const { getCreditsBalanceForGate } = await load();
    getCachedCreditsBalance.mockResolvedValueOnce(0);
    rpc.mockResolvedValueOnce({ data: { included_remaining_usd: '0', postpaid_headroom_usd: '38.5' }, error: null });
    expect(await getCreditsBalanceForGate('org')).toBeCloseTo(38.5);
  });

  it("doesn't read included usage while the wallet alone answers the gate", async () => {
    const { getCreditsBalanceForGate } = await load();
    getCachedCreditsBalance.mockResolvedValueOnce(25);
    expect(await getCreditsBalanceForGate('org')).toBe(25);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('counts no included usage before the migration has run', async () => {
    const { getCreditsBalanceForGate } = await load();
    getCachedCreditsBalance.mockResolvedValueOnce(0);
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'not found' } });
    expect(await getCreditsBalanceForGate('org')).toBe(0);
  });

  it('reads zero once the organization reaches its own spending cap, whatever its balance', async () => {
    const { getCreditsBalanceForGate } = await load();
    isSpendingCapReached.mockResolvedValueOnce(true);
    getCachedCreditsBalance.mockResolvedValueOnce(250);
    expect(await getCreditsBalanceForGate('org')).toBe(0);
  });
});

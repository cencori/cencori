import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const mockRpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabaseAdmin', () => ({
    createAdminClient: () => ({ rpc: mockRpc }),
}));

import { END_USER_FX, endUserRefusal, gateEndUser, parseQuotaResult, recordEndUserUsageAsync } from '../end-user-billing';
import { CREDIT_NGN_PER_USD } from '../billing/credit-pricing';
import { cleanRatePlanInput, cleanTiers } from '../rate-plan-input';

// Pricing itself (markup, flat fee, tiers, naira, spend limits, dedupe) lives
// in SQL: record_end_user_usage and check_end_user_quota in
// database/brimble/9400_end_user_billing_v2.sql. These test the code around it.

describe('parseQuotaResult', () => {
    it('reads spend in the plan currency and defaults unknown currencies to USD', () => {
        const ngn = parseQuotaResult({ allowed: true, currency: 'ngn', daily_spend: '32', daily_spend_limit: 30 });
        expect(ngn.currency).toBe('NGN');
        expect(ngn.dailySpend).toBe(32);
        expect(ngn.dailySpendLimit).toBe(30);
        expect(parseQuotaResult({ allowed: true, currency: 'EUR' }).currency).toBe('USD');
    });

    it('refuses a model outside the plan', () => {
        const result = parseQuotaResult({ allowed: true, allowed_models: ['gpt-4o-mini'] }, 'claude-opus-5');
        expect(result.allowed).toBe(false);
        expect(endUserRefusal(result)).toMatchObject({ status: 403, code: 'end_user_model_not_allowed' });
    });

    it('allows a plan model written with an older name, a prefix or other capitals', () => {
        const allows = (listed: string, model: string) => parseQuotaResult({ allowed: true, allowed_models: [listed] }, model).allowed;
        expect(allows('gpt-5.3', 'gpt-5.3-chat-latest')).toBe(true);
        expect(allows('cencori/gpt-5.4', 'gpt-5.4')).toBe(true);
        expect(allows(' GPT-5.4 ', 'gpt-5.4')).toBe(true);
        expect(allows('gpt-5.4', 'gpt-5.4-mini')).toBe(false);
    });

    it('treats a missing answer as not allowed (fails closed)', () => {
        expect(parseQuotaResult({}).allowed).toBe(false);
    });
});

describe('endUserRefusal', () => {
    const base = parseQuotaResult({ allowed: false });
    it('maps each reason to one status and code', () => {
        expect(endUserRefusal({ ...base, reason: 'quota_check_unavailable' })).toMatchObject({ status: 503, code: 'end_user_quota_unavailable' });
        expect(endUserRefusal({ ...base, reason: 'user_blocked' })).toMatchObject({ status: 403, code: 'end_user_blocked' });
        expect(endUserRefusal({ ...base, reason: 'monthly_spend_limit_exceeded', retryAfterSeconds: 60 })).toMatchObject({ status: 429, code: 'end_user_quota_exceeded', retryAfterSeconds: 60 });
    });
});

describe('gateEndUser', () => {
    beforeEach(() => mockRpc.mockReset());

    it('does nothing when the project does not charge its customers', async () => {
        expect(await gateEndUser({ projectId: 'p', environment: 'production', endUserBillingEnabled: false })).toBeNull();
        expect(mockRpc).not.toHaveBeenCalled();
    });

    it('requires a customer when it does', async () => {
        expect(await gateEndUser({ projectId: 'p', environment: 'production', endUserBillingEnabled: true })).toMatchObject({ status: 400, code: 'end_user_required' });
    });

    it('checks the customer and puts them on the context', async () => {
        mockRpc.mockResolvedValue({ data: { allowed: true }, error: null });
        const ctx: Parameters<typeof gateEndUser>[0] = { projectId: 'p', environment: 'test', endUserBillingEnabled: true, tags: { endUserId: 'from-header' } };
        expect(await gateEndUser(ctx, { bodyUser: ' alice ' })).toBeNull();
        expect(ctx.billedEndUserId).toBe('alice');
        expect(mockRpc).toHaveBeenCalledWith('check_end_user_quota', { p_project_id: 'p', p_external_user_id: 'alice', p_environment: 'test' });
    });

    it('refuses when the check fails', async () => {
        mockRpc.mockResolvedValue({ data: null, error: { message: 'down' } });
        expect(await gateEndUser({ projectId: 'p', environment: 'production', endUserBillingEnabled: true, tags: { endUserId: 'bob' } })).toMatchObject({ status: 503 });
    });
});

describe('recordEndUserUsageAsync', () => {
    beforeEach(() => {
        mockRpc.mockReset();
        mockRpc.mockResolvedValue({ data: { recorded: false, reason: 'duplicate' }, error: null });
    });

    it('sends the naira rate so naira plans are priced at the credit rate', async () => {
        expect(END_USER_FX.NGN).toBe(CREDIT_NGN_PER_USD);
        const outcome = await recordEndUserUsageAsync({ projectId: 'p', externalUserId: 'u', ref: 'req:1', kind: 'platform', meter: 'runtime.runs', costBasisUsd: 0.004 });
        expect(outcome.recorded).toBe(false);
        expect(mockRpc).toHaveBeenCalledWith('record_end_user_usage', expect.objectContaining({ p_ref: 'req:1', p_kind: 'platform', p_fx: { NGN: CREDIT_NGN_PER_USD }, p_environment: 'production' }));
    });

    it('throws when the database refuses, so the queue keeps the event', async () => {
        mockRpc.mockResolvedValue({ data: null, error: { message: 'no fx rate' } });
        await expect(recordEndUserUsageAsync({ projectId: 'p', externalUserId: 'u', ref: 'req:2', costBasisUsd: 1 })).rejects.toBeTruthy();
    });
});

describe('cleanRatePlanInput', () => {
    it('accepts USD and NGN only', () => {
        expect(cleanRatePlanInput({ currency: 'ngn' })).toEqual({ ok: true, fields: { currency: 'NGN' } });
        expect(cleanRatePlanInput({ currency: 'EUR' }).ok).toBe(false);
    });

    it('keeps a 0% markup as 0', () => {
        expect(cleanRatePlanInput({ markup_percentage: 0 })).toEqual({ ok: true, fields: { markup_percentage: 0 } });
    });

    it('needs tiers for a tiered plan, in order, the last open-ended', () => {
        expect(cleanRatePlanInput({ pricing_model: 'tiered' }).ok).toBe(false);
        expect(cleanTiers([{ up_to: 1000, unit_amount: 0.01 }, { up_to: null, unit_amount: 0.005 }])).toHaveLength(2);
        expect(typeof cleanTiers([{ up_to: 1000, unit_amount: 0.01 }, { up_to: 500, unit_amount: 0.005 }, { up_to: null, unit_amount: 0 }])).toBe('string');
        expect(typeof cleanTiers([{ up_to: 1000, unit_amount: 0.01 }])).toBe('string');
    });

    it('rejects negative limits and allows null for none', () => {
        expect(cleanRatePlanInput({ daily_cost_limit_usd: -1 }).ok).toBe(false);
        expect(cleanRatePlanInput({ daily_cost_limit_usd: null })).toEqual({ ok: true, fields: { daily_cost_limit_usd: null } });
    });
});

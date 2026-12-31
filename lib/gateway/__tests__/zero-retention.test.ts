import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    expectRetentionNotice, keepsNoText, mayFallBackTo, rememberZeroRetention, retentionNotice,
    setRetentionHeaders, settleRetentionNotice, takeRetentionNotice,
} from '@/lib/gateway/zero-retention';
import { hasZeroRetention } from '@/lib/providers/zero-retention';
import { addGatewayHeaders, logGatewayRequest, type GatewayContext } from '@/lib/gateway-middleware';
import { storeResponse } from '@/lib/gateway/v1-responses-store';
import { hasFeature } from '@/lib/entitlements';
import { NextResponse } from 'next/server';

const ON = 'project-on';
const OFF = 'project-off';

/** Records every row written, whatever the table. */
function recorder() {
    const rows: Array<{ table: string; row: Record<string, unknown> }> = [];
    const client = {
        from: (table: string) => {
            const write = (row: Record<string, unknown>) => {
                rows.push({ table, row });
                const done = Promise.resolve({ data: { id: 'row' }, error: null });
                return Object.assign(done, { select: () => ({ single: () => done }) });
            };
            return { insert: write, upsert: write };
        },
    };
    return { rows, client };
}

const context = (projectId: string, client: unknown, requestId = 'req-1') => ({
    supabase: client, projectId, organizationId: '', apiKeyId: 'key', environment: 'production', requestId,
    startTime: Date.now(), clientIp: '1.1.1.1', countryCode: 'NG', sponsoredModels: null, fullySponsoredKey: false,
}) as unknown as GatewayContext;

const call = {
    endpoint: '/v1/chat/completions', status: 'success' as const, promptTokens: 5, completionTokens: 7, totalTokens: 12,
    cencoriChargeUsd: 0.01, providerCostUsd: 0.008,
    requestPayload: { messages: [{ role: 'user', content: 'my secret' }] }, responsePayload: { content: 'their secret' },
};

beforeEach(() => {
    rememberZeroRetention(ON, true);
    rememberZeroRetention(OFF, false);
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('which models keep nothing', () => {
    it('counts only providers that keep nothing, or have agreed to', () => {
        expect(hasZeroRetention('cerebras', 'gpt-oss-120b')).toBe(true);
        expect(hasZeroRetention('perplexity', 'sonar-pro')).toBe(true);
        expect(hasZeroRetention('deepseek', 'deepseek-v4-pro')).toBe(false);
        expect(hasZeroRetention('unheard-of', 'x')).toBe(false);
    });
    it('is part of Enterprise only', () => {
        expect((['free', 'pro', 'team', 'enterprise'] as const).filter((t) => hasFeature(t, 'zeroDataRetention'))).toEqual(['enterprise']);
    });
});

describe('what is written', () => {
    it('keeps the figures and none of the text', async () => {
        const { rows, client } = recorder();
        await logGatewayRequest(context(ON, client), { ...call, provider: 'cerebras', model: 'gpt-oss-120b' });
        const row = rows.find((r) => r.table === 'ai_requests')!.row;
        expect(JSON.stringify(rows)).not.toContain('secret');
        expect(row).toMatchObject({ total_tokens: 12, cencori_charge_usd: 0.01, request_payload: {}, response_payload: null });
        expect(row.metadata).toMatchObject({ zero_data_retention: true });
    });
    it('changes nothing for other projects', async () => {
        const { rows, client } = recorder();
        await logGatewayRequest(context(OFF, client), { ...call, provider: 'cerebras', model: 'gpt-oss-120b' });
        expect(rows.find((r) => r.table === 'ai_requests')!.row).toMatchObject({ request_payload: call.requestPayload, response_payload: call.responsePayload });
    });
    it('stores no response to continue from', async () => {
        const { rows, client } = recorder();
        await storeResponse(client as never, ON, 'org', { id: 'resp_1' } as never);
        expect(rows).toEqual([]);
        await storeResponse(client as never, OFF, 'org', { id: 'resp_1' } as never);
        expect(rows).toHaveLength(1);
    });
    it('goes back to normal when turned off', () => {
        rememberZeroRetention(ON, false);
        expect(keepsNoText(ON)).toBe(false);
    });
});

describe('the warning', () => {
    const headersFor = (requestId: string) => addGatewayHeaders(NextResponse.json({}), { requestId }).headers;

    it('names a model whose provider may keep the request, and still answers', async () => {
        const { client } = recorder();
        expectRetentionNotice('r1', ON);
        await logGatewayRequest(context(ON, client, 'r1'), { ...call, provider: 'deepseek', model: 'deepseek-v4-pro' });
        const headers = headersFor('r1');
        expect(headers.get('X-Cencori-Data-Retention')).toBe('provider_may_retain');
        expect(headers.get('X-Cencori-Data-Retention-Warning')).toContain('deepseek-v4-pro does not support zero data retention');
    });
    it('says zero, without a warning, for one that keeps nothing', async () => {
        const { client } = recorder();
        expectRetentionNotice('r2', ON);
        await logGatewayRequest(context(ON, client, 'r2'), { ...call, provider: 'cerebras', model: 'gpt-oss-120b' });
        const headers = headersFor('r2');
        expect(headers.get('X-Cencori-Data-Retention')).toBe('zero');
        expect(headers.get('X-Cencori-Data-Retention-Warning')).toBeNull();
    });
    it('warns until the model is known, and is not changed by lookups made for the request', () => {
        expectRetentionNotice('r3', ON);
        expect(takeRetentionNotice('r3')?.status).toBe('provider_may_retain');
        expectRetentionNotice('r4', ON);
        settleRetentionNotice('r4', retentionNotice(ON, 'deepseek', 'deepseek-v4-pro', false));
        settleRetentionNotice('r4', retentionNotice(ON, 'cerebras', 'gpt-oss-120b', false));
        expect(takeRetentionNotice('r4')?.status).toBe('provider_may_retain');
    });
    it('is not sent to other projects', () => {
        expectRetentionNotice('r5', OFF);
        expect(headersFor('r5').get('X-Cencori-Data-Retention')).toBeNull();
    });
    it("leaves a customer's own key to their agreement", () => {
        const notice = retentionNotice(ON, 'cerebras', 'gpt-oss-120b', true);
        expect(notice).toMatchObject({ status: 'provider_may_retain', warning: expect.stringContaining('your own provider key') });
    });
    it('survives a model name a header cannot carry', () => {
        const headers = new Headers();
        expect(() => setRetentionHeaders(headers, retentionNotice(ON, 'custom', 'modèle-日本', false))).not.toThrow();
    });
});

describe('fallback', () => {
    const zdr = { provider: 'cerebras', model: 'gpt-oss-120b', ownKey: false };
    const keeps = { provider: 'openai', model: 'gpt-5.4-mini', ownKey: false };
    it('never moves a protected request to a provider that keeps it', () => {
        expect(mayFallBackTo({ projectId: ON, from: zdr, to: keeps })).toBe(false);
        expect(mayFallBackTo({ projectId: ON, from: zdr, to: { provider: 'perplexity', model: 'sonar', ownKey: false } })).toBe(true);
    });
    it('leaves everything else as it was', () => {
        expect(mayFallBackTo({ projectId: ON, from: keeps, to: { ...keeps, provider: 'google' } })).toBe(true);
        expect(mayFallBackTo({ projectId: OFF, from: zdr, to: keeps })).toBe(true);
    });
});

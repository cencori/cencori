// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { gzipSync } from 'zlib';
import { NextRequest } from 'next/server';
import { ProtobufTraceSerializer } from '@opentelemetry/otlp-transformer';
import { agentRun, toJson, toProtobuf } from './otel-fixtures';

const upsert = vi.fn();
const loadApiKeyConfig = vi.fn();
const checkRateLimit = vi.fn();
const reserveSpans = vi.fn();
const chargePlatformUsage = vi.fn();
let pricesLive = false;

vi.mock('@/lib/supabaseAdmin', () => ({ createAdminClient: () => ({ from: () => ({ upsert }) }) }));
vi.mock('@/lib/gateway-middleware', () => ({ loadApiKeyConfig: (...args: unknown[]) => loadApiKeyConfig(...args) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: (...args: unknown[]) => checkRateLimit(...args) }));
vi.mock('@/lib/traces/quota', () => ({ reserveSpans: (...args: unknown[]) => reserveSpans(...args) }));
vi.mock('@/lib/billing/platform-pricing', () => ({
    chargePlatformUsage: (...args: unknown[]) => chargePlatformUsage(...args),
    platformPricesLive: () => pricesLive,
}));
vi.mock('@/lib/providers/pricing', () => ({
    getPricingFromDB: async () => ({ inputPer1KTokens: 0.001, outputPer1KTokens: 0.002, cencoriMarkupPercentage: 0 }),
}));

const { POST } = await import('@/app/api/v1/traces/route');

const LLM = { 'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': 'openai', 'gen_ai.request.model': 'gpt-4o-mini', 'gen_ai.usage.input_tokens': 1000, 'gen_ai.usage.output_tokens': 1000 };

function post(body: BodyInit, headers: Record<string, string> = {}) {
    return POST(new NextRequest('https://api.cencori.com/api/v1/traces', {
        method: 'POST',
        headers: { Authorization: 'Bearer csk_test_123', 'Content-Type': 'application/x-protobuf', ...headers },
        body,
    }));
}

beforeEach(() => {
    upsert.mockReset().mockResolvedValue({ error: null });
    loadApiKeyConfig.mockReset().mockResolvedValue({
        data: { id: 'key-1', project_id: 'proj-1', key_type: 'secret', projects: { organizations: { id: 'org-1', subscription_tier: 'pro' } } },
        error: null,
    });
    reserveSpans.mockReset().mockImplementation(async (_org: string, _tier: string, count: number) => ({ accepted: count, limit: 250_000, resetsAt: '2026-12-01T00:00:00.000Z' }));
    checkRateLimit.mockReset().mockResolvedValue({ allowed: true, reset: Date.now() + 60_000 });
    chargePlatformUsage.mockReset().mockResolvedValue(0);
    pricesLive = false;
});

describe('POST /v1/traces', () => {
    it('stores a protobuf export and answers with an empty response', async () => {
        const res = await post(toProtobuf(agentRun(LLM)));
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('application/x-protobuf');
        expect(new Uint8Array(await res.arrayBuffer())).toHaveLength(0);
        const rows = upsert.mock.calls[0][0];
        expect(rows).toHaveLength(3);
        expect(rows.find((r: { span_type: string }) => r.span_type === 'llm')).toMatchObject({ project_id: 'proj-1', api_key_id: 'key-1', cost_usd: 0.003 });
        expect(upsert.mock.calls[0][1]).toEqual({ onConflict: 'project_id,trace_id,span_id', ignoreDuplicates: true });
    });

    it('takes gzip and JSON', async () => {
        expect((await post(gzipSync(toProtobuf(agentRun(LLM))), { 'Content-Encoding': 'gzip' })).status).toBe(200);
        const json = await post(JSON.stringify(toJson(agentRun(LLM))), { 'Content-Type': 'application/json' });
        expect(json.status).toBe(200);
        expect(await json.json()).toEqual({});
        expect(upsert).toHaveBeenCalledTimes(2);
    });

    it('reports spans it could not take as a partial success, in either encoding', async () => {
        const json = toJson(agentRun(LLM));
        json.resourceSpans[0].scopeSpans[0].spans[0].traceId = '00000000000000000000000000000000';
        const res = await post(JSON.stringify(json), { 'Content-Type': 'application/json' });
        expect((await res.json()).partialSuccess.rejectedSpans).toBe('1');

        // One span with an all-zero span id, encoded by the SDK's serializer; the reply read back by
        // the SDK's own response decoder, as an exporter would.
        const spans = agentRun(LLM);
        const broken = Object.assign(Object.create(Object.getPrototypeOf(spans[0])), spans[0], {
            spanContext: () => ({ ...spans[0].spanContext(), spanId: '0000000000000000' }),
        });
        const proto = await post(toProtobuf([broken, ...spans.slice(1)]));
        expect(proto.status).toBe(200);
        const reply = ProtobufTraceSerializer.deserializeResponse(new Uint8Array(await proto.arrayBuffer()));
        expect(Number(reply.partialSuccess?.rejectedSpans)).toBe(1);
        expect(reply.partialSuccess?.errorMessage).toMatch(/invalid trace id, span id or start time/);
        expect(upsert.mock.calls[1][0]).toHaveLength(2);
    });

    it("stores only what fits in the plan's month, and says so without asking for a retry", async () => {
        reserveSpans.mockImplementationOnce(async () => ({ accepted: 1, limit: 10_000, resetsAt: '2026-12-01T00:00:00.000Z' }));
        const res = await post(JSON.stringify(toJson(agentRun(LLM))), { 'Content-Type': 'application/json' });
        expect(res.status).toBe(200);
        const { partialSuccess } = await res.json();
        expect(partialSuccess.rejectedSpans).toBe('2');
        expect(partialSuccess.errorMessage).toContain('10,000 spans this month are used up');
        expect(partialSuccess.errorMessage).toContain('2026-12-01');
        expect(reserveSpans).toHaveBeenCalledWith('org-1', 'pro', 3);
        expect(upsert.mock.calls[0][0]).toHaveLength(1);
    });

    it('on a paid plan once prices start, stores spans over the allowance and charges them', async () => {
        pricesLive = true;
        reserveSpans.mockImplementationOnce(async () => ({ accepted: 1, limit: 250_000, resetsAt: '2026-12-01T00:00:00.000Z' }));
        const res = await post(JSON.stringify(toJson(agentRun(LLM))), { 'Content-Type': 'application/json' });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({});
        expect(upsert.mock.calls[0][0]).toHaveLength(3);
        expect(chargePlatformUsage).toHaveBeenCalledWith(expect.objectContaining({
            organizationId: 'org-1', meter: 'observability.traces', quantity: 2, projectId: 'proj-1', tier: 'pro',
        }));
        expect(chargePlatformUsage.mock.calls[0][0].reference).toMatch(/^traces:/);
    });

    it('on Free, still refuses spans over the allowance after prices start', async () => {
        pricesLive = true;
        loadApiKeyConfig.mockResolvedValueOnce({
            data: { id: 'key-1', project_id: 'proj-1', key_type: 'secret', projects: { organizations: { id: 'org-1', subscription_tier: 'free' } } },
            error: null,
        });
        reserveSpans.mockImplementationOnce(async () => ({ accepted: 1, limit: 10_000, resetsAt: '2026-12-01T00:00:00.000Z' }));
        const res = await post(JSON.stringify(toJson(agentRun(LLM))), { 'Content-Type': 'application/json' });
        expect((await res.json()).partialSuccess.rejectedSpans).toBe('2');
        expect(chargePlatformUsage).not.toHaveBeenCalled();
    });

    it('refuses what it cannot take, with the status exporters act on', async () => {
        const body = toProtobuf(agentRun(LLM));
        expect((await POST(new NextRequest('https://x/api/v1/traces', { method: 'POST', body, headers: { 'Content-Type': 'application/x-protobuf' } }))).status).toBe(401);

        loadApiKeyConfig.mockResolvedValueOnce({ data: null, error: null });
        expect((await post(body)).status).toBe(401);

        loadApiKeyConfig.mockResolvedValueOnce({ data: { id: 'k', project_id: 'p', key_type: 'publishable' }, error: null });
        expect((await post(body)).status).toBe(403);

        expect((await post(body, { 'Content-Type': 'text/plain' })).status).toBe(415);
        expect((await post(body, { 'Content-Encoding': 'br' })).status).toBe(415);
        expect((await post(body.subarray(0, body.length - 5))).status).toBe(400);
        expect((await post('{not json', { 'Content-Type': 'application/json' })).status).toBe(400);
        expect((await post(Buffer.from('not gzip'), { 'Content-Encoding': 'gzip' })).status).toBe(400);

        checkRateLimit.mockResolvedValueOnce({ allowed: false, reset: Date.now() + 30_000 });
        const limited = await post(body);
        expect(limited.status).toBe(429);
        expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);

        upsert.mockResolvedValueOnce({ error: { message: 'db down' } });
        const failed = await post(body);
        expect(failed.status).toBe(503);
        expect(failed.headers.get('retry-after')).toBe('10');
    });
});

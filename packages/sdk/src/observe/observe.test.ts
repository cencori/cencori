// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gunzipSync } from 'node:zlib';
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { SpanKind, SpanStatusCode, context, trace } from '@opentelemetry/api';
import { ExportResultCode } from '@opentelemetry/core';
import { CencoriSpanExporter, toOtlpJson } from './exporter';

function spans() {
    const memory = new InMemorySpanExporter();
    const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(memory)] });
    const tracer = provider.getTracer('t', '1.0.0');
    const parent = tracer.startSpan('parent', { kind: SpanKind.SERVER });
    const ctx = trace.setSpan(context.active(), parent);
    const child = tracer.startSpan('child', { kind: SpanKind.CLIENT, attributes: { 'llm.model_name': 'gpt-4o', 'llm.token_count.prompt': 12, ratio: 0.5, tags: ['a', 'b'], ok: true } }, ctx);
    child.setStatus({ code: SpanStatusCode.ERROR, message: 'boom' });
    child.addEvent('note', { detail: 'x'.repeat(2000) });
    child.end();
    parent.end();
    return memory.getFinishedSpans();
}

const exportOnce = (exporter: CencoriSpanExporter, list = spans()) =>
    new Promise<{ code: number }>((resolve) => exporter.export(list, resolve));

describe('toOtlpJson', () => {
    it('writes OTLP/JSON the ingest endpoint reads', () => {
        const json = toOtlpJson(spans());
        const scope = json.resourceSpans[0].scopeSpans[0];
        expect(scope.scope).toEqual({ name: 't', version: '1.0.0' });
        const child = scope.spans.find((s) => s.name === 'child')!;
        const parent = scope.spans.find((s) => s.name === 'parent')!;
        expect(child.parentSpanId).toBe(parent.spanId);
        expect(child.kind).toBe(3); // OTLP CLIENT
        expect(parent.kind).toBe(2); // OTLP SERVER
        expect(child.status).toEqual({ code: 2, message: 'boom' });
        expect(child.attributes).toEqual(expect.arrayContaining([
            { key: 'llm.model_name', value: { stringValue: 'gpt-4o' } },
            { key: 'llm.token_count.prompt', value: { intValue: '12' } },
            { key: 'ratio', value: { doubleValue: 0.5 } },
            { key: 'ok', value: { boolValue: true } },
            { key: 'tags', value: { arrayValue: { values: [{ stringValue: 'a' }, { stringValue: 'b' }] } } },
        ]));
        expect(BigInt(child.endTimeUnixNano)).toBeGreaterThanOrEqual(BigInt(child.startTimeUnixNano));
        expect(child.traceId).toMatch(/^[0-9a-f]{32}$/);
    });
});

describe('CencoriSpanExporter', () => {
    const fetchMock = vi.fn();
    beforeEach(() => {
        fetchMock.mockReset();
        vi.stubGlobal('fetch', fetchMock);
        vi.stubEnv('CENCORI_API_KEY', 'csk_env');
        vi.stubEnv('CENCORI_BASE_URL', '');
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        vi.useRealTimers();
    });

    it('posts gzipped OTLP/JSON with the key from the environment', async () => {
        fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
        expect((await exportOnce(new CencoriSpanExporter({ baseUrl: 'https://cencori.test/' }))).code).toBe(ExportResultCode.SUCCESS);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://cencori.test/api/v1/traces');
        expect(init.headers).toMatchObject({ Authorization: 'Bearer csk_env', 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
        expect(JSON.parse(gunzipSync(init.body).toString()).resourceSpans[0].scopeSpans[0].spans).toHaveLength(2);
    });

    it('reads the key at send time, so a .env loaded after import still works', async () => {
        vi.stubEnv('CENCORI_API_KEY', '');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const exporter = new CencoriSpanExporter();
        expect((await exportOnce(exporter)).code).toBe(ExportResultCode.FAILED);
        expect((await exportOnce(exporter)).code).toBe(ExportResultCode.FAILED);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(fetchMock).not.toHaveBeenCalled();
        vi.stubEnv('CENCORI_API_KEY', 'csk_later');
        fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
        expect((await exportOnce(exporter)).code).toBe(ExportResultCode.SUCCESS);
        expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer csk_later');
        warn.mockRestore();
    });

    it('retries once on a rate limit or server error, and not on a refusal', async () => {
        vi.useFakeTimers();
        fetchMock.mockResolvedValueOnce(new Response('', { status: 429, headers: { 'retry-after': '2' } }))
            .mockResolvedValueOnce(new Response('{}', { status: 200 }));
        const pending = exportOnce(new CencoriSpanExporter());
        await vi.advanceTimersByTimeAsync(2000);
        expect((await pending).code).toBe(ExportResultCode.SUCCESS);
        expect(fetchMock).toHaveBeenCalledTimes(2);

        fetchMock.mockReset().mockResolvedValue(new Response('{"error":"Invalid API key."}', { status: 401 }));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect((await exportOnce(new CencoriSpanExporter())).code).toBe(ExportResultCode.FAILED);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain('401');
        warn.mockRestore();
    });
});

describe('observe', () => {
    it('does nothing when switched off', async () => {
        vi.stubEnv('CENCORI_OBSERVE', 'false');
        const { observe } = await import('./index');
        expect(observe()).toBe(false);
        expect((globalThis as Record<symbol, unknown>)[Symbol.for('cencori.observe.state')]).toBeUndefined();
        vi.unstubAllEnvs();
    });
});

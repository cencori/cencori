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

describe('content and service name', () => {
    function withContent() {
        const memory = new InMemorySpanExporter();
        const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(memory)] });
        const span = provider.getTracer('t').startSpan('chat', { attributes: {
            'llm.model_name': 'gpt-4o', 'llm.token_count.prompt': 5,
            'input.value': 'secret question', 'output.value': 'secret answer',
            'llm.input_messages.0.message.content': 'secret question', 'gen_ai.prompt.0.content': 'x',
            'ai.prompt.messages': '[]', 'ai.response.text': 'y', 'ai.toolCall.args': '{}',
        } });
        span.addEvent('gen_ai.user.message', { content: 'secret' });
        span.addEvent('retry');
        span.end();
        return memory.getFinishedSpans();
    }

    it('drops prompts, replies and tool arguments when content capture is off', () => {
        const span = toOtlpJson(withContent(), { captureContent: false }).resourceSpans[0].scopeSpans[0].spans[0];
        expect(span.attributes.map((a) => a.key)).toEqual(['llm.model_name', 'llm.token_count.prompt']);
        expect(span.events.map((e) => e.name)).toEqual(['retry']);
        const kept = toOtlpJson(withContent()).resourceSpans[0].scopeSpans[0].spans[0];
        expect(kept.attributes).toHaveLength(9);
    });

    it('names the service', () => {
        const resource = toOtlpJson(withContent(), { serviceName: 'billing-bot' }).resourceSpans[0].resource.attributes;
        expect(resource).toContainEqual({ key: 'service.name', value: { stringValue: 'billing-bot' } });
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

    it('takes options given after it was made, as observe() does after the import started it', async () => {
        fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
        const exporter = new CencoriSpanExporter();
        exporter.configure({ apiKey: 'csk_configured', captureContent: false, baseUrl: undefined });
        await exportOnce(exporter);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://cencori.com/api/v1/traces');
        expect(init.headers.Authorization).toBe('Bearer csk_configured');
    });

    it('drops content when CENCORI_OBSERVE_CONTENT=false', async () => {
        vi.stubEnv('CENCORI_OBSERVE_CONTENT', 'false');
        fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
        await exportOnce(new CencoriSpanExporter());
        const body = fetchMock.mock.calls[0][1].body;
        const json = JSON.parse((Buffer.isBuffer(body) ? gunzipSync(body) : Buffer.from(body)).toString());
        const keys = json.resourceSpans[0].scopeSpans[0].spans.flatMap((s: { attributes: Array<{ key: string }> }) => s.attributes.map((a) => a.key));
        expect(keys).not.toContain('input.value');
        expect(keys).toContain('llm.model_name');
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

describe('withContext', () => {
    it('puts only what was given on spans', async () => {
        vi.stubEnv('CENCORI_OBSERVE', '');
        const { observe, withContext, trace, flush } = await import('./index');
        observe();
        const state = (globalThis as Record<symbol, { exporter: CencoriSpanExporter } | undefined>)[Symbol.for('cencori.observe.state')]!;
        const sent: ReturnType<typeof spans> = [];
        vi.spyOn(state.exporter, 'export').mockImplementation((batch, done) => { sent.push(...batch); done({ code: ExportResultCode.SUCCESS }); });
        withContext({ userId: 'u1' }, () => trace('a', () => 1));
        withContext({ userId: 'u2', metadata: { plan: 'pro' }, tags: ['x'] }, () => withContext({ tags: ['y'] }, () => trace('b', () => 2)));
        await flush();
        const a = sent.find((s) => s.name === 'a')!;
        const b = sent.find((s) => s.name === 'b')!;
        expect(a.attributes['user.id']).toBe('u1');
        expect(a.attributes).not.toHaveProperty('metadata');
        expect(a.attributes).not.toHaveProperty('tag.tags');
        expect(b.attributes).toMatchObject({ 'user.id': 'u2', 'tag.tags': ['x', 'y'], metadata: '{"plan":"pro"}' });
        vi.unstubAllEnvs();
    });
});

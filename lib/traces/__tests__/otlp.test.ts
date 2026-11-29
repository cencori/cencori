import { describe, expect, it } from 'vitest';
import { decodeOtlpJson, decodeOtlpProtobuf, OtlpDecodeError } from '@/lib/traces/otlp';
import { agentRun, recordSpans, toJson, toProtobuf } from './otel-fixtures';

const LLM = {
    'gen_ai.operation.name': 'chat',
    'gen_ai.provider.name': 'openai',
    'gen_ai.request.model': 'gpt-4o-mini',
    'gen_ai.usage.input_tokens': 1200,
    'gen_ai.usage.output_tokens': 80,
    'gen_ai.request.temperature': 0.2,
    'gen_ai.response.finish_reasons': ['stop'],
    'llm.is_streaming': false,
};

describe('decodeOtlpProtobuf', () => {
    it('reads spans exactly as the OpenTelemetry SDK exports them', () => {
        const recorded = agentRun(LLM);
        const spans = decodeOtlpProtobuf(toProtobuf(recorded));
        expect(spans).toHaveLength(3);

        const agent = spans.find((s) => s.name === 'invoke_agent support')!;
        const llm = spans.find((s) => s.name === 'chat gpt-4o-mini')!;
        const tool = spans.find((s) => s.name === 'execute_tool lookup_order')!;
        const original = recorded.find((s) => s.name === 'chat gpt-4o-mini')!;

        expect(llm.traceId).toBe(original.spanContext().traceId);
        expect(llm.spanId).toBe(original.spanContext().spanId);
        expect(llm.traceId).toBe(agent.traceId);
        expect(llm.parentSpanId).toBe(agent.spanId);
        expect(agent.parentSpanId).toBeNull();
        expect(llm.kind).toBe(3);
        expect(llm.attributes).toMatchObject({
            'gen_ai.request.model': 'gpt-4o-mini',
            'gen_ai.usage.input_tokens': 1200,
            'gen_ai.request.temperature': 0.2,
            'gen_ai.response.finish_reasons': ['stop'],
            'llm.is_streaming': false,
        });
        expect(BigInt(llm.endTimeUnixNano)).toBeGreaterThanOrEqual(BigInt(llm.startTimeUnixNano));
        expect(BigInt(llm.startTimeUnixNano) / BigInt(1_000_000)).toBeGreaterThan(BigInt(Date.now() - 60_000));
        expect(tool.status).toEqual({ code: 2, message: 'order not found' });
        expect(llm.resource['service.name']).toBe('support-bot');
        expect(llm.scope).toEqual({ name: 'test-instrumentation', version: '1.2.3' });
    });

    it('reads events', () => {
        const spans = decodeOtlpProtobuf(toProtobuf(recordSpans((tracer) => {
            const span = tracer.startSpan('chat');
            span.addEvent('gen_ai.user.message', { content: 'Where is my order?' });
            span.end();
        })));
        expect(spans[0].events).toEqual([expect.objectContaining({ name: 'gen_ai.user.message', attributes: { content: 'Where is my order?' } })]);
    });

    it('takes an empty export, and refuses a corrupt one', () => {
        expect(decodeOtlpProtobuf(new Uint8Array())).toEqual([]);
        const bytes = toProtobuf(agentRun(LLM));
        expect(() => decodeOtlpProtobuf(bytes.subarray(0, bytes.length - 7))).toThrow(OtlpDecodeError);
    });
});

describe('decodeOtlpJson', () => {
    it('reads the same spans from the JSON encoding', () => {
        const recorded = agentRun(LLM);
        const fromJson = decodeOtlpJson(toJson(recorded));
        const fromProto = decodeOtlpProtobuf(toProtobuf(recorded));
        const key = (s: { spanId: string }) => s.spanId;
        expect([...fromJson].sort((a, b) => key(a).localeCompare(key(b)))).toEqual([...fromProto].sort((a, b) => key(a).localeCompare(key(b))));
    });

    it('accepts snake_case keys and base64 ids', () => {
        const spans = decodeOtlpJson({
            resource_spans: [{
                resource: { attributes: [{ key: 'service.name', value: { string_value: 'py-app' } }] },
                scope_spans: [{
                    scope: { name: 'openinference.instrumentation.langchain' },
                    spans: [{
                        trace_id: Buffer.from('0af7651916cd43dd8448eb211c80319c', 'hex').toString('base64'),
                        span_id: Buffer.from('b7ad6b7169203331', 'hex').toString('base64'),
                        name: 'ChatOpenAI',
                        kind: 1,
                        start_time_unix_nano: '1764400000000000000',
                        end_time_unix_nano: 1764400001500000000,
                        attributes: [{ key: 'llm.token_count.prompt', value: { int_value: '42' } }],
                    }],
                }],
            }],
        });
        expect(spans[0]).toMatchObject({
            traceId: '0af7651916cd43dd8448eb211c80319c',
            spanId: 'b7ad6b7169203331',
            startTimeUnixNano: '1764400000000000000',
            attributes: { 'llm.token_count.prompt': 42 },
            resource: { 'service.name': 'py-app' },
        });
    });

    it('refuses what is not an object', () => {
        expect(() => decodeOtlpJson(null)).toThrow(OtlpDecodeError);
        expect(decodeOtlpJson({})).toEqual([]);
    });
});

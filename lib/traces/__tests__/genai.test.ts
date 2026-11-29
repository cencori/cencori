import { describe, expect, it } from 'vitest';
import { extractGenAi, normalizeProvider, storedAttributes } from '@/lib/traces/genai';
import { priceRows, spansToRows } from '@/lib/traces/ingest';
import { decodeOtlpProtobuf, type OtlpSpan } from '@/lib/traces/otlp';
import { agentRun, toProtobuf } from './otel-fixtures';

function span(attributes: OtlpSpan['attributes'], extra: Partial<OtlpSpan> = {}): OtlpSpan {
    const now = BigInt(Date.now()) * BigInt(1_000_000);
    return {
        traceId: '0af7651916cd43dd8448eb211c80319c', spanId: 'b7ad6b7169203331', parentSpanId: null, name: 'span', kind: 1,
        startTimeUnixNano: now.toString(), endTimeUnixNano: (now + BigInt(1_500_000_000)).toString(),
        attributes, events: [], status: { code: 0, message: null }, resource: {}, scope: { name: null, version: null },
        ...extra,
    };
}

describe('extractGenAi', () => {
    it('reads OpenTelemetry GenAI', () => {
        expect(extractGenAi(span({
            'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': 'openai',
            'gen_ai.request.model': 'gpt-4o', 'gen_ai.response.model': 'gpt-4o-2024-08-06',
            'gen_ai.usage.input_tokens': 100, 'gen_ai.usage.output_tokens': 20,
            'gen_ai.input.messages': '[{"role":"user","parts":[{"type":"text","content":"Hi"}]}]',
            'gen_ai.output.messages': '[{"role":"assistant","parts":[{"type":"text","content":"Hello"}]}]',
            'gen_ai.conversation.id': 'conv_1', 'user.id': 'u1',
        }))).toEqual({
            spanType: 'llm', model: 'gpt-4o-2024-08-06', provider: 'openai', inputTokens: 100, outputTokens: 20,
            endUserId: 'u1', sessionId: 'conv_1', agentName: null, toolName: null,
            input: '[{"role":"user","parts":[{"type":"text","content":"Hi"}]}]',
            output: '[{"role":"assistant","parts":[{"type":"text","content":"Hello"}]}]',
        });
    });

    it('reads OpenLLMetry indexed prompts and completions', () => {
        const ai = extractGenAi(span({
            'gen_ai.system': 'Anthropic', 'gen_ai.request.model': 'claude-sonnet-4-5', 'llm.request.type': 'chat',
            'gen_ai.prompt.1.role': 'user', 'gen_ai.prompt.1.content': 'Second',
            'gen_ai.prompt.0.role': 'system', 'gen_ai.prompt.0.content': 'Be brief',
            'gen_ai.completion.0.role': 'assistant', 'gen_ai.completion.0.content': 'Done',
            'gen_ai.usage.prompt_tokens': '30', 'gen_ai.usage.completion_tokens': 5,
            'traceloop.association.properties.user_id': 'u9',
        }));
        expect(ai).toMatchObject({ spanType: 'llm', provider: 'anthropic', inputTokens: 30, outputTokens: 5, endUserId: 'u9' });
        expect(JSON.parse(ai.input!)).toEqual([{ role: 'system', content: 'Be brief' }, { role: 'user', content: 'Second' }]);
        expect(JSON.parse(ai.output!)).toEqual([{ role: 'assistant', content: 'Done' }]);
    });

    it('reads OpenInference (LangChain, LlamaIndex)', () => {
        expect(extractGenAi(span({
            'openinference.span.kind': 'LLM', 'llm.model_name': 'gemini-2.5-flash', 'llm.provider': 'google',
            'llm.token_count.prompt': 12, 'llm.token_count.completion': 3,
            'llm.input_messages.0.message.role': 'user', 'llm.input_messages.0.message.content': 'Hey',
            'output.value': 'Hi there', 'session.id': 's1',
        }))).toMatchObject({ spanType: 'llm', model: 'gemini-2.5-flash', provider: 'google', inputTokens: 12, outputTokens: 3, output: 'Hi there', sessionId: 's1' });
        expect(extractGenAi(span({ 'openinference.span.kind': 'CHAIN', 'input.value': 'q', 'output.value': 'a', 'llm.token_count.prompt': 5 })))
            .toMatchObject({ spanType: 'chain', input: 'q', output: 'a', inputTokens: null });
        expect(extractGenAi(span({ 'openinference.span.kind': 'TOOL', 'tool.name': 'search' }))).toMatchObject({ spanType: 'tool', toolName: 'search' });
    });

    it('reads content parts and tool calls', () => {
        const ai = extractGenAi(span({
            'openinference.span.kind': 'LLM',
            'llm.output_messages.0.message.role': 'assistant',
            'llm.output_messages.0.message.contents.1.message_content.text': ' there',
            'llm.output_messages.0.message.contents.0.message_content.text': 'Hi',
            'llm.output_messages.1.message.role': 'assistant',
            'llm.output_messages.1.message.tool_calls.0.tool_call.function.name': 'lookup_order',
            'llm.output_messages.1.message.tool_calls.0.tool_call.function.arguments': '{"id":7}',
            'gen_ai.completion.0.role': 'assistant',
        }));
        expect(JSON.parse(ai.output!)).toEqual([
            { role: 'assistant', content: 'Hi there' },
            { role: 'assistant', tool_calls: [{ name: 'lookup_order', arguments: '{"id":7}' }] },
        ]);
        expect(JSON.parse(extractGenAi(span({
            'gen_ai.completion.0.role': 'assistant',
            'gen_ai.completion.0.tool_calls.0.name': 'search',
            'gen_ai.completion.0.tool_calls.0.arguments': '{}',
        })).output!)).toEqual([{ role: 'assistant', tool_calls: [{ name: 'search', arguments: '{}' }] }]);
    });

    it('reads the Vercel AI SDK, counting tokens on the model call only', () => {
        const inner = extractGenAi(span({
            'ai.operationId': 'ai.generateText.doGenerate', 'ai.model.id': 'gpt-4o-mini', 'ai.model.provider': 'openai.chat',
            'ai.usage.promptTokens': 50, 'ai.usage.completionTokens': 9, 'ai.prompt.messages': '[{"role":"user","content":"Hi"}]',
            'ai.response.text': 'Hello!', 'ai.telemetry.metadata.userId': 'u3',
        }));
        expect(inner).toMatchObject({ spanType: 'llm', model: 'gpt-4o-mini', provider: 'openai', inputTokens: 50, outputTokens: 9, output: 'Hello!', endUserId: 'u3' });
        const outer = extractGenAi(span({ 'ai.operationId': 'ai.generateText', 'ai.model.id': 'gpt-4o-mini', 'ai.usage.promptTokens': 50 }));
        expect(outer).toMatchObject({ spanType: 'chain', inputTokens: null });
        expect(extractGenAi(span({ 'ai.operationId': 'ai.toolCall', 'ai.toolCall.name': 'weather', 'ai.toolCall.args': '{"city":"Lagos"}', 'ai.toolCall.result': '31C' })))
            .toMatchObject({ spanType: 'tool', toolName: 'weather', input: '{"city":"Lagos"}', output: '31C' });
    });

    it('reads content from events (older GenAI semconv)', () => {
        const ai = extractGenAi(span({ 'gen_ai.operation.name': 'chat' }, {
            events: [
                { name: 'gen_ai.user.message', timeUnixNano: '0', attributes: { content: 'Hello?' } },
                { name: 'gen_ai.choice', timeUnixNano: '0', attributes: { message: '{"content":"Hi"}' } },
            ],
        }));
        expect(JSON.parse(ai.input!)).toEqual([{ role: 'user', content: 'Hello?' }]);
        expect(JSON.parse(ai.output!)).toEqual([{ role: 'assistant', content: { content: 'Hi' } }]);
    });

    it('calls a plain span other', () => {
        expect(extractGenAi(span({ 'http.method': 'GET' })).spanType).toBe('other');
    });
});

describe('normalizeProvider', () => {
    it('maps instrumentation names onto the price list', () => {
        expect(normalizeProvider('gcp.vertex_ai')).toBe('google');
        expect(normalizeProvider('azure.ai.openai')).toBe('openai');
        expect(normalizeProvider('anthropic.messages')).toBe('anthropic');
        expect(normalizeProvider('aws.bedrock')).toBe('aws');
        expect(normalizeProvider(null)).toBeNull();
    });
});

describe('storedAttributes', () => {
    it('leaves content out and cuts long values', () => {
        expect(storedAttributes({
            'gen_ai.prompt.0.content': 'secret prompt', 'input.value': 'x', 'ai.prompt.messages': '[]',
            'gen_ai.request.model': 'm', long: 'y'.repeat(5000),
        })).toEqual({ 'gen_ai.request.model': 'm', long: `${'y'.repeat(4096)}…` });
    });
});

describe('spansToRows and priceRows', () => {
    it('turns an SDK export into rows, priced', async () => {
        const spans = decodeOtlpProtobuf(toProtobuf(agentRun({
            'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': 'openai', 'gen_ai.request.model': 'gpt-4o-mini',
            'gen_ai.usage.input_tokens': 1000, 'gen_ai.usage.output_tokens': 500,
        })));
        const { rows, rejected } = spansToRows(spans, { projectId: 'p1', apiKeyId: 'k1' });
        expect(rejected).toBe(0);
        await priceRows(rows, async (provider, model) => (provider === 'openai' && model === 'gpt-4o-mini' ? { inputPer1KTokens: 0.00015, outputPer1KTokens: 0.0006 } : null));

        const llm = rows.find((r) => r.span_type === 'llm')!;
        expect(llm).toMatchObject({ project_id: 'p1', api_key_id: 'k1', model: 'gpt-4o-mini', provider: 'openai', input_tokens: 1000, output_tokens: 500, cost_usd: 0.00045, kind: 3, service_name: 'support-bot', scope_name: 'test-instrumentation' });
        expect(llm.duration_ms).toBeGreaterThanOrEqual(0);
        const agent = rows.find((r) => r.span_type === 'agent')!;
        expect(agent).toMatchObject({ agent_name: 'support', end_user_id: 'user_42', session_id: 'chat_7', parent_span_id: null, cost_usd: null });
        expect(llm.parent_span_id).toBe(agent.span_id);
        expect(rows.find((r) => r.span_type === 'tool')).toMatchObject({ tool_name: 'lookup_order', status_code: 2, status_message: 'order not found' });
    });

    it('rejects spans with bad ids or no start time', () => {
        const good = span({});
        const { rows, rejected } = spansToRows([
            good,
            { ...good, traceId: '0'.repeat(32) },
            { ...good, spanId: 'xyz' },
            { ...good, startTimeUnixNano: '0' },
            { ...good, spanId: 'b7ad6b7169203332', endTimeUnixNano: '0' },
        ], { projectId: 'p', apiKeyId: null });
        expect(rejected).toBe(3);
        expect(rows).toHaveLength(2);
        expect(rows[1]).toMatchObject({ end_time: null, duration_ms: null });
        expect(rows[0].duration_ms).toBe(1500);
    });

    it('leaves the cost unknown without a price', async () => {
        const { rows } = spansToRows([span({ 'gen_ai.operation.name': 'chat', 'gen_ai.system': 'aws.bedrock', 'gen_ai.request.model': 'x', 'gen_ai.usage.input_tokens': 5 })], { projectId: 'p', apiKeyId: null });
        await priceRows(rows, async () => null);
        expect(rows[0].cost_usd).toBeNull();
    });
});

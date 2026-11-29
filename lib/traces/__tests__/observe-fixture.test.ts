import { describe, expect, it } from 'vitest';
import { decodeOtlpJson } from '@/lib/traces/otlp';
import { spansToRows } from '@/lib/traces/ingest';
import capture from './fixtures/cencori-observe-node.json';

// What `cencori/observe` (packages/sdk/src/observe) actually sent for a Node app that made two
// OpenAI calls (one streamed) and an Anthropic call inside a trace() step, under withContext.
describe('a cencori/observe export', () => {
    const { rows, rejected } = spansToRows(decodeOtlpJson(capture), { projectId: 'p', apiKeyId: null });
    const llm = rows.filter((r) => r.span_type === 'llm');

    it('keeps every span, under one trace', () => {
        expect(rejected).toBe(0);
        expect(rows).toHaveLength(4);
        expect(new Set(rows.map((r) => r.trace_id)).size).toBe(1);
        const step = rows.find((r) => r.name === 'answer-ticket')!;
        expect(step).toMatchObject({ span_type: 'agent', parent_span_id: null, input: 'ticket T-1', output: 'done', service_name: 'support-bot' });
        expect(llm.every((r) => r.parent_span_id === step.span_id)).toBe(true);
    });

    it('reads model, provider, tokens, user and session from every model call', () => {
        expect(llm.map((r) => [r.provider, r.model, r.input_tokens, r.output_tokens])).toEqual(expect.arrayContaining([
            ['openai', 'gpt-4o-mini', 42, 7],
            ['openai', 'gpt-4o-mini', 9, 2],
            ['anthropic', 'claude-sonnet-4-5', 21, 4],
        ]));
        expect(rows.every((r) => r.end_user_id === 'user_42' && r.session_id === 'chat_7')).toBe(true);
    });

    it('keeps what was asked and answered', () => {
        const first = llm.find((r) => r.input_tokens === 42)!;
        expect(JSON.parse(first.input!)).toEqual([{ role: 'system', content: 'Be brief' }, { role: 'user', content: 'Where is my order?' }]);
        expect(first.output).toContain('Your order ships Monday.');
        expect(llm.find((r) => r.provider === 'anthropic')!.output).toContain('Bonjour!');
    });
});

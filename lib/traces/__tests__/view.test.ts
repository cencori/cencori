import { describe, expect, it } from 'vitest';
import { otelTrace, previewText, SYNTHETIC_ROOT_ID, type StoredSpan } from '@/lib/traces/view';
import { decodeOtlpJson } from '@/lib/traces/otlp';
import { spansToRows } from '@/lib/traces/ingest';
import { timeScale } from '@/lib/sessions/trace-spans';
import capture from './fixtures/cencori-observe-node.json';

const t0 = Date.parse('2026-11-29T10:00:00Z');
const at = (ms: number) => new Date(t0 + ms).toISOString();

function row(id: string, parent: string | null, startMs: number, endMs: number, extra: Partial<StoredSpan> = {}): StoredSpan {
    return {
        span_id: id, parent_span_id: parent, name: id, span_type: 'chain', start_time: at(startMs), end_time: at(endMs),
        duration_ms: endMs - startMs, status_code: 0, status_message: null, service_name: 'bot', model: null, provider: null,
        input_tokens: null, output_tokens: null, cost_usd: null, end_user_id: null, session_id: null, agent_name: null, tool_name: null,
        ...extra,
    };
}

describe('otelTrace', () => {
    it('draws a real cencori/observe trace as one tree', () => {
        const rows = spansToRows(decodeOtlpJson(capture), { projectId: 'p', apiKeyId: null }).rows as unknown as StoredSpan[];
        const { spans, summary } = otelTrace(rows);
        expect(spans[0]).toMatchObject({ name: 'answer-ticket', kind: 'session', parentId: null, depth: 0 });
        expect(spans.slice(1).map((s) => [s.kind, s.depth, s.parentId === spans[0].id])).toEqual([
            ['generation', 1, true], ['generation', 1, true], ['generation', 1, true],
        ]);
        expect(spans.find((s) => s.detail === 'claude-sonnet-4-5')).toBeTruthy();
        expect(summary).toMatchObject({
            name: 'answer-ticket', status: 'completed', spans: 4, modelCalls: 3,
            inputTokens: 42 + 9 + 21, outputTokens: 7 + 2 + 4, users: ['user_42'], sessions: ['chat_7'], services: ['support-bot'],
            syntheticRootId: null,
        });
        expect(timeScale(spans).span).toBeGreaterThan(0);
    });

    it('puts several roots, and spans whose parent was never sent, under one synthetic root', () => {
        const { spans, summary } = otelTrace([
            row('a', null, 0, 100),
            row('b', 'missing-parent', 50, 400, { span_type: 'llm', model: 'gpt-4o', status_code: 2 }),
            row('c', 'b', 60, 80, { span_type: 'tool', tool_name: 'search' }),
        ]);
        expect(spans[0]).toMatchObject({ id: SYNTHETIC_ROOT_ID, kind: 'session', start: t0, end: t0 + 400, status: 'error', detail: '2 root spans' });
        expect(spans.map((s) => [s.id, s.parentId, s.depth, s.kind])).toEqual([
            [SYNTHETIC_ROOT_ID, null, 0, 'session'],
            ['a', SYNTHETIC_ROOT_ID, 1, 'step'],
            ['b', SYNTHETIC_ROOT_ID, 1, 'generation'],
            ['c', 'b', 2, 'tool'],
        ]);
        expect(summary).toMatchObject({ status: 'failed', syntheticRootId: SYNTHETIC_ROOT_ID, costUsd: null });
    });

    it('survives a cycle in what the app sent', () => {
        const { spans } = otelTrace([row('r', null, 0, 10), row('x', 'y', 1, 2), row('y', 'x', 2, 3)]);
        expect(spans.map((s) => s.id).sort()).toEqual(['r', 'x', 'y']);
    });

    it('sums cost only from spans that have one', () => {
        const { summary } = otelTrace([
            row('r', null, 0, 10),
            row('m1', 'r', 1, 5, { span_type: 'llm', cost_usd: '0.0015', input_tokens: 10, output_tokens: 2 }),
            row('m2', 'r', 5, 9, { span_type: 'llm', cost_usd: null, input_tokens: 4 }),
        ]);
        expect(summary.costUsd).toBeCloseTo(0.0015);
        expect(summary.inputTokens).toBe(14);
    });
});

describe('previewText', () => {
    it('reads the newest user message of a message list', () => {
        expect(previewText('[{"role":"system","content":"Be brief"},{"role":"user","content":"First"},{"role":"assistant","content":"x"},{"role":"user","content":"Where is   my order?"}]'))
            .toBe('Where is my order?');
        expect(previewText('[{"role":"user","parts":[{"type":"text","content":"Hi"}]}]')).toBe('Hi');
        expect(previewText('{"model":"gpt-4o","messages":[{"role":"user","content":"Inside a request"}]}')).toBe('Inside a request');
    });

    it('takes plain text and known fields as they are, and cuts long text', () => {
        expect(previewText('ticket T-1')).toBe('ticket T-1');
        expect(previewText('{"question":"Why?"}')).toBe('Why?');
        expect(previewText('x'.repeat(400), 10)).toBe(`${'x'.repeat(10)}…`);
        expect(previewText(null)).toBeNull();
        expect(previewText('   ')).toBeNull();
    });
});

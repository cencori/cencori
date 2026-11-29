import type { SpanKind, TraceSpan } from '@/lib/sessions/trace-spans';

/**
 * An OpenTelemetry trace (trace_spans rows) as the TraceSpans the console's trace views draw
 * (components/observability/trace-views.tsx), plus the trace's summary. Pure, for the API route
 * and its tests.
 *
 * A trace sent to Cencori is often incomplete: an app that only instruments its model calls sends
 * spans whose parents (its HTTP handler, say) were never exported. Spans whose parent isn't here
 * are treated as roots. One root is the trace's root; several hang under a synthetic one, so the
 * views always have a single span at the top.
 */

export interface StoredSpan {
    span_id: string;
    parent_span_id: string | null;
    name: string;
    span_type: string;
    start_time: string;
    end_time: string | null;
    duration_ms: number | null;
    status_code: number;
    status_message: string | null;
    service_name: string | null;
    model: string | null;
    provider: string | null;
    input_tokens: number | null;
    output_tokens: number | null;
    cost_usd: number | string | null;
    end_user_id: string | null;
    session_id: string | null;
    agent_name: string | null;
    tool_name: string | null;
}

export interface OtelTraceSummary {
    name: string;
    status: 'completed' | 'failed';
    spans: number;
    modelCalls: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number | null;
    startedAt: number;
    endedAt: number;
    users: string[];
    sessions: string[];
    services: string[];
    models: string[];
    /** The synthetic root's id when there was no single root span; otherwise null. */
    syntheticRootId: string | null;
}

export const SYNTHETIC_ROOT_ID = 'trace';

const KIND: Record<string, SpanKind> = {
    llm: 'generation', embedding: 'generation', tool: 'tool', agent: 'agent',
    chain: 'step', retriever: 'step', reranker: 'step', guardrail: 'step', other: 'step',
};

const ms = (iso: string) => Date.parse(iso);
const unique = (values: Array<string | null>) => [...new Set(values.filter((v): v is string => Boolean(v)))];

function detailFor(row: StoredSpan): string | null {
    if (row.span_type === 'llm' || row.span_type === 'embedding') return row.model;
    if (row.span_type === 'tool') return row.tool_name && row.tool_name !== row.name ? row.tool_name : 'tool';
    if (row.span_type === 'agent') return row.agent_name && row.agent_name !== row.name ? row.agent_name : 'agent';
    return row.service_name;
}

export function otelTrace(rows: StoredSpan[]): { spans: TraceSpan[]; summary: OtelTraceSummary } {
    const ids = new Set(rows.map((r) => r.span_id));
    const byParent = new Map<string | null, StoredSpan[]>();
    for (const row of rows) {
        const parent = row.parent_span_id && ids.has(row.parent_span_id) && row.parent_span_id !== row.span_id ? row.parent_span_id : null;
        byParent.set(parent, [...(byParent.get(parent) ?? []), row]);
    }
    for (const list of byParent.values()) list.sort((a, b) => ms(a.start_time) - ms(b.start_time));

    const roots = byParent.get(null) ?? [];
    const failed = rows.some((r) => r.status_code === 2);
    const startedAt = Math.min(...rows.map((r) => ms(r.start_time)));
    const endedAt = Math.max(...rows.map((r) => (r.end_time ? ms(r.end_time) : ms(r.start_time))));
    const priced = rows.filter((r) => r.cost_usd !== null && r.cost_usd !== undefined);
    const modelRows = rows.filter((r) => r.span_type === 'llm' || r.span_type === 'embedding');

    const spans: TraceSpan[] = [];
    const visit = (row: StoredSpan, parentId: string | null, depth: number, asRoot: boolean, seen: Set<string>) => {
        if (seen.has(row.span_id)) return; // a cycle in what the app sent
        seen.add(row.span_id);
        spans.push({
            id: row.span_id,
            parentId,
            kind: asRoot ? 'session' : KIND[row.span_type] ?? 'step',
            name: row.name,
            detail: detailFor(row),
            start: ms(row.start_time),
            end: row.end_time ? ms(row.end_time) : ms(row.start_time),
            status: row.status_code === 2 ? 'error' : 'ok',
            depth,
        });
        for (const child of byParent.get(row.span_id) ?? []) visit(child, row.span_id, depth + 1, false, seen);
    };

    const seen = new Set<string>();
    let syntheticRootId: string | null = null;
    let name: string;
    if (roots.length === 1) {
        name = roots[0].name;
        visit(roots[0], null, 0, true, seen);
    } else {
        syntheticRootId = SYNTHETIC_ROOT_ID;
        name = roots[0]?.service_name ?? roots[0]?.name ?? 'Trace';
        spans.push({
            id: SYNTHETIC_ROOT_ID, parentId: null, kind: 'session', name, detail: `${roots.length} root spans`,
            start: startedAt, end: endedAt, status: failed ? 'error' : 'ok', depth: 0,
        });
        for (const root of roots) visit(root, SYNTHETIC_ROOT_ID, 1, false, seen);
    }
    // Spans only reachable through a cycle: shown flat under the top rather than lost.
    for (const row of rows) if (!seen.has(row.span_id)) visit(row, spans[0]?.id ?? null, 1, false, seen);

    return {
        spans,
        summary: {
            name,
            status: failed ? 'failed' : 'completed',
            spans: rows.length,
            modelCalls: modelRows.length,
            inputTokens: modelRows.reduce((sum, r) => sum + (r.input_tokens ?? 0), 0),
            outputTokens: modelRows.reduce((sum, r) => sum + (r.output_tokens ?? 0), 0),
            costUsd: priced.length ? priced.reduce((sum, r) => sum + Number(r.cost_usd), 0) : null,
            startedAt,
            endedAt,
            users: unique(rows.map((r) => r.end_user_id)),
            sessions: unique(rows.map((r) => r.session_id)),
            services: unique(rows.map((r) => r.service_name)),
            models: unique(modelRows.map((r) => r.model)),
            syntheticRootId,
        },
    };
}

/**
 * Readable text from a span's input or output: the newest user message of a message list
 * (as instrumentations record a model call's input), the text of a reply, or the value as is.
 */
export function previewText(value: string | null | undefined, max = 300): string | null {
    if (!value) return null;
    let text = value;
    try {
        const parsed = JSON.parse(value) as unknown;
        const contentOf = (m: Record<string, unknown>): string | null => {
            const c = m.content ?? (Array.isArray(m.parts) ? m.parts : undefined);
            if (typeof c === 'string') return c;
            if (Array.isArray(c)) {
                const parts = c.map((p) => (p && typeof p === 'object' ? ((p as Record<string, unknown>).text ?? (p as Record<string, unknown>).content) : null)).filter((t): t is string => typeof t === 'string');
                return parts.length ? parts.join(' ') : null;
            }
            return null;
        };
        if (Array.isArray(parsed)) {
            const messages = parsed.filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === 'object');
            const user = [...messages].reverse().find((m) => m.role === 'user');
            text = (user && contentOf(user)) ?? (messages.length ? contentOf(messages[messages.length - 1]) : null) ?? value;
        } else if (parsed && typeof parsed === 'object') {
            const o = parsed as Record<string, unknown>;
            if (Array.isArray(o.messages)) return previewText(JSON.stringify(o.messages), max);
            const direct = o.input ?? o.prompt ?? o.question ?? o.query ?? o.text;
            if (typeof direct === 'string') text = direct;
        } else if (typeof parsed === 'string') {
            text = parsed;
        }
    } catch {
        // Plain text.
    }
    const clean = text.replace(/\s+/g, ' ').trim();
    return clean ? (clean.length > max ? `${clean.slice(0, max)}…` : clean) : null;
}

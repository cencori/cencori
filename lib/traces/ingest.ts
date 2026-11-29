import type { createAdminClient } from '@/lib/supabaseAdmin';
import { getPricingFromDB } from '@/lib/providers/pricing';
import { extractGenAi, storedAttributes } from '@/lib/traces/genai';
import type { OtlpSpan } from '@/lib/traces/otlp';

/**
 * OTLP spans into trace_spans rows (database/brimble/4100_trace_spans.sql): checked, with their AI
 * fields pulled out (lib/traces/genai.ts) and their cost estimated from Cencori's price list.
 */

type Admin = ReturnType<typeof createAdminClient>;

export interface TraceSpanRow {
    project_id: string;
    api_key_id: string | null;
    trace_id: string;
    span_id: string;
    parent_span_id: string | null;
    name: string;
    kind: number;
    span_type: string;
    start_time: string;
    end_time: string | null;
    duration_ms: number | null;
    status_code: number;
    status_message: string | null;
    service_name: string | null;
    scope_name: string | null;
    model: string | null;
    provider: string | null;
    input_tokens: number | null;
    output_tokens: number | null;
    cost_usd: number | null;
    end_user_id: string | null;
    session_id: string | null;
    agent_name: string | null;
    tool_name: string | null;
    input: string | null;
    output: string | null;
    attributes: Record<string, unknown>;
    resource: Record<string, unknown>;
    events: unknown[];
}

const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;
const ZERO = /^0+$/;
const MAX_EVENTS = 50;
const MAX_NAME = 512;
/** A span stamped more than a day ahead is a clock or unit error, not the future. */
const MAX_FUTURE_MS = 24 * 60 * 60 * 1000;

const short = (value: string | null, max: number) => (value && value.length > max ? value.slice(0, max) : value);

function nanosToMs(nanos: string): number | null {
    try {
        const ms = Number(BigInt(nanos) / BigInt(1_000_000));
        return ms > 0 && ms < Date.now() + MAX_FUTURE_MS ? ms : null;
    } catch {
        return null;
    }
}

/** Rows for the spans that can be stored, and how many could not. */
export function spansToRows(spans: OtlpSpan[], owner: { projectId: string; apiKeyId: string | null }): { rows: TraceSpanRow[]; rejected: number } {
    const rows: TraceSpanRow[] = [];
    let rejected = 0;
    for (const span of spans) {
        const start = nanosToMs(span.startTimeUnixNano);
        if (!TRACE_ID.test(span.traceId) || ZERO.test(span.traceId) || !SPAN_ID.test(span.spanId) || ZERO.test(span.spanId) || start === null) {
            rejected++;
            continue;
        }
        const end = nanosToMs(span.endTimeUnixNano);
        const ai = extractGenAi(span);
        const service = span.resource['service.name'];
        rows.push({
            project_id: owner.projectId,
            api_key_id: owner.apiKeyId,
            trace_id: span.traceId,
            span_id: span.spanId,
            parent_span_id: span.parentSpanId && SPAN_ID.test(span.parentSpanId) && !ZERO.test(span.parentSpanId) ? span.parentSpanId : null,
            name: short(span.name, MAX_NAME) || '(unnamed)',
            kind: span.kind >= 0 && span.kind <= 5 ? span.kind : 0,
            span_type: ai.spanType,
            start_time: new Date(start).toISOString(),
            end_time: end !== null && end >= start ? new Date(end).toISOString() : null,
            duration_ms: end !== null && end >= start
                ? Number((BigInt(span.endTimeUnixNano) - BigInt(span.startTimeUnixNano)) / BigInt(1000)) / 1000
                : null,
            status_code: span.status.code >= 0 && span.status.code <= 2 ? span.status.code : 0,
            status_message: short(span.status.message, 2000),
            service_name: typeof service === 'string' ? short(service, 200) : null,
            scope_name: short(span.scope.name, 200),
            model: short(ai.model, 200),
            provider: short(ai.provider, 100),
            input_tokens: ai.inputTokens,
            output_tokens: ai.outputTokens,
            cost_usd: null,
            end_user_id: short(ai.endUserId, 256),
            session_id: short(ai.sessionId, 256),
            agent_name: short(ai.agentName, 200),
            tool_name: short(ai.toolName, 200),
            input: ai.input,
            output: ai.output,
            attributes: storedAttributes(span.attributes),
            resource: storedAttributes(span.resource),
            events: span.events.slice(0, MAX_EVENTS).map((e) => ({
                name: short(e.name, 200),
                time: nanosToMs(e.timeUnixNano),
                attributes: storedAttributes(e.attributes),
            })),
        });
    }
    return { rows, rejected };
}

type PriceLookup = (provider: string, model: string) => Promise<{ inputPer1KTokens: number; outputPer1KTokens: number } | null>;

const defaultPriceLookup: PriceLookup = async (provider, model) => {
    try {
        return await getPricingFromDB(provider, model);
    } catch {
        // No price for it (an unlisted model, or a provider we don't route): the cost stays unknown.
        return null;
    }
};

/** An estimated cost for each model call whose model and tokens are known. */
export async function priceRows(rows: TraceSpanRow[], lookup: PriceLookup = defaultPriceLookup): Promise<void> {
    const prices = new Map<string, Promise<Awaited<ReturnType<PriceLookup>>>>();
    await Promise.all(rows.map(async (row) => {
        if (!row.provider || !row.model || (row.input_tokens === null && row.output_tokens === null)) return;
        const key = `${row.provider}:${row.model}`;
        if (!prices.has(key)) prices.set(key, lookup(row.provider, row.model));
        const price = await prices.get(key);
        if (!price) return;
        const cost = ((row.input_tokens ?? 0) / 1000) * price.inputPer1KTokens + ((row.output_tokens ?? 0) / 1000) * price.outputPer1KTokens;
        row.cost_usd = Number.isFinite(cost) ? Number(cost.toFixed(8)) : null;
    }));
}

const INSERT_CHUNK = 500;

/** Store rows; a span already stored (an exporter's retry) is left as it was. */
export async function storeRows(admin: Admin, rows: TraceSpanRow[]): Promise<{ error: string | null }> {
    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
        const { error } = await admin
            .from('trace_spans')
            .upsert(rows.slice(i, i + INSERT_CHUNK), { onConflict: 'project_id,trace_id,span_id', ignoreDuplicates: true });
        if (error) return { error: error.message };
    }
    return { error: null };
}

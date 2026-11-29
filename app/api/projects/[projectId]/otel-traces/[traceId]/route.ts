import { NextRequest, NextResponse } from 'next/server';
import { requireProjectAccess } from '@/lib/require-project-access';
import { requireObservability } from '@/lib/flags/flagswift-server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { getProjectTier } from '@/lib/require-tier-feature';
import { logRetentionCutoff } from '@/lib/entitlements';
import { otelTrace, type StoredSpan } from '@/lib/traces/view';

/**
 * One of the app's own traces (trace_spans, sent with cencori/observe or any OpenTelemetry
 * exporter) as the console's trace views draw it: its spans on one time axis and its summary.
 * Prompts, replies, attributes and events stay out: a trace can hold thousands of spans with up
 * to 64 KB each, so a span's full content loads when it is opened (./spans/[spanId]).
 */

const MAX_SPANS = 2000;
const TRACE_ID = /^[0-9a-f]{32}$/;

export async function GET(_req: NextRequest, { params }: { params: Promise<{ projectId: string; traceId: string }> }) {
    const { projectId, traceId } = await params;
    const [access, tier] = await Promise.all([requireProjectAccess(projectId), getProjectTier(projectId)]);
    if (!access.ok) return access.response;
    const notEnabled = await requireObservability(access.organizationSlug);
    if (notEnabled) return notEnabled;
    if (!TRACE_ID.test(traceId)) return NextResponse.json({ error: 'Trace not found' }, { status: 404 });

    let query = createAdminClient()
        .from('trace_spans')
        .select('span_id, parent_span_id, name, span_type, start_time, end_time, duration_ms, status_code, status_message, service_name, model, provider, input_tokens, output_tokens, cost_usd, end_user_id, session_id, agent_name, tool_name')
        .eq('project_id', projectId)
        .eq('trace_id', traceId);
    // The plan's history, as for request logs.
    const cutoff = logRetentionCutoff(tier || 'free');
    if (cutoff) query = query.gte('start_time', cutoff);
    const { data, error } = await query.order('start_time', { ascending: true }).limit(MAX_SPANS + 1);
    if (error) {
        console.error('[Traces] app trace failed', error.message);
        return NextResponse.json({ error: 'Failed to load trace' }, { status: 500 });
    }
    const rows = (data ?? []).slice(0, MAX_SPANS) as StoredSpan[];
    if (!rows.length) return NextResponse.json({ error: 'Trace not found' }, { status: 404 });

    const { spans, summary } = otelTrace(rows);
    return NextResponse.json({ trace: { id: traceId, ...summary }, spans, rows, truncated: (data ?? []).length > MAX_SPANS });
}

import { NextRequest, NextResponse } from 'next/server';
import { requireProjectAccess } from '@/lib/require-project-access';
import { requireObservability } from '@/lib/flags/flagswift-server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { getProjectTier } from '@/lib/require-tier-feature';
import { clampTimeRange } from '@/lib/entitlements';

/**
 * One gateway trace for the console: the project's model calls that shared an X-Cencori-Trace-Id
 * (lib/gateway/request-tags.ts), oldest first, as far back as the plan keeps history. Each call
 * carries only the newest user message and the reply as text; the full payloads stay in the
 * database and open one at a time from Request logs.
 */

const RANGE_MS: Record<string, number | null> = {
    '1h': 60 * 60 * 1000,
    '24h': 24 * 60 * 60 * 1000,
    '7d': 7 * 24 * 60 * 60 * 1000,
    '30d': 30 * 24 * 60 * 60 * 1000,
    '90d': 90 * 24 * 60 * 60 * 1000,
    all: null,
};
const MAX_CALLS = 500;

export interface GatewayTraceCall {
    id: string;
    created_at: string;
    status: string;
    model: string;
    provider: string | null;
    endpoint: string | null;
    prompt_tokens: number;
    completion_tokens: number;
    cost_usd: number;
    latency_ms: number;
    end_user_id: string | null;
    error_message: string | null;
    tags: string[] | null;
    attributes: Record<string, string> | null;
    trace_name: string | null;
    input: string | null;
    output: string | null;
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ projectId: string; traceId: string }> }) {
    const { projectId, traceId: rawTraceId } = await params;
    const [access, projectTier] = await Promise.all([requireProjectAccess(projectId), getProjectTier(projectId)]);
    if (!access.ok) return access.response;
    const notEnabled = await requireObservability(access.organizationSlug);
    if (notEnabled) return notEnabled;

    // Trace ids have no '%' (lib/gateway/request-tags.ts), so decoding an already-decoded id is harmless.
    let traceId = rawTraceId;
    try { traceId = decodeURIComponent(rawTraceId); } catch { /* not encoded */ }
    if (!traceId || traceId.length > 128) return NextResponse.json({ error: 'Trace not found' }, { status: 404 });

    const range = clampTimeRange(projectTier || 'free', 'all');
    const since = RANGE_MS[range] ? new Date(Date.now() - (RANGE_MS[range] as number)).toISOString() : null;

    const { data, error } = await createAdminClient().rpc('gateway_trace_calls', {
        p_project_id: projectId,
        p_trace_id: traceId,
        p_since: since,
        p_limit: MAX_CALLS,
    });
    if (error) {
        console.error('[Traces] gateway trace failed', error.message);
        return NextResponse.json({ error: 'Failed to load trace' }, { status: 500 });
    }
    const calls = (data ?? []) as GatewayTraceCall[];
    if (!calls.length) return NextResponse.json({ error: 'Trace not found' }, { status: 404 });

    const failed = new Set(['error', 'blocked', 'blocked_output', 'filtered', 'rate_limited']);
    const tags = [...new Set(calls.flatMap((c) => c.tags ?? []))];
    return NextResponse.json({
        trace: {
            id: traceId,
            name: [...calls].reverse().find((c) => c.trace_name)?.trace_name ?? null,
            end_users: [...new Set(calls.map((c) => c.end_user_id).filter(Boolean))],
            tags,
            status: failed.has(calls[calls.length - 1].status) ? 'failed' : 'completed',
            calls: calls.length,
            failed_calls: calls.filter((c) => failed.has(c.status)).length,
            cost_usd: calls.reduce((sum, c) => sum + Number(c.cost_usd ?? 0), 0),
            tokens: calls.reduce((sum, c) => sum + Number(c.prompt_tokens ?? 0) + Number(c.completion_tokens ?? 0), 0),
            started_at: calls[0].created_at,
            updated_at: calls[calls.length - 1].created_at,
            truncated: calls.length >= MAX_CALLS,
            applied_time_range: range,
        },
        calls,
    });
}

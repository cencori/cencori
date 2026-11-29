import { NextRequest, NextResponse } from 'next/server';
import { requireProjectAccess } from '@/lib/require-project-access';
import { requireObservability } from '@/lib/flags/flagswift-server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { getProjectTier } from '@/lib/require-tier-feature';
import { logRetentionCutoff } from '@/lib/entitlements';

/** One span of an app trace in full: its input, output, attributes, events and resource. */

const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;

export async function GET(_req: NextRequest, { params }: { params: Promise<{ projectId: string; traceId: string; spanId: string }> }) {
    const { projectId, traceId, spanId } = await params;
    const [access, tier] = await Promise.all([requireProjectAccess(projectId), getProjectTier(projectId)]);
    if (!access.ok) return access.response;
    const notEnabled = await requireObservability(access.organizationSlug);
    if (notEnabled) return notEnabled;
    if (!TRACE_ID.test(traceId) || !SPAN_ID.test(spanId)) return NextResponse.json({ error: 'Span not found' }, { status: 404 });

    let query = createAdminClient()
        .from('trace_spans')
        .select('span_id, name, span_type, kind, scope_name, status_message, input, output, attributes, events, resource')
        .eq('project_id', projectId)
        .eq('trace_id', traceId)
        .eq('span_id', spanId);
    const cutoff = logRetentionCutoff(tier || 'free');
    if (cutoff) query = query.gte('start_time', cutoff);
    const { data, error } = await query.maybeSingle();
    if (error) {
        console.error('[Traces] app span failed', error.message);
        return NextResponse.json({ error: 'Failed to load span' }, { status: 500 });
    }
    if (!data) return NextResponse.json({ error: 'Span not found' }, { status: 404 });
    return NextResponse.json(data);
}

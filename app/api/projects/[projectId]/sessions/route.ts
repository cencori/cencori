import { NextRequest, NextResponse } from 'next/server';
import { requireProjectAccess } from '@/lib/require-project-access';
import { requireObservability } from '@/lib/flags/flagswift-server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { getProjectTier } from '@/lib/require-tier-feature';
import { clampTimeRange, LOG_RETENTION_RANGE } from '@/lib/entitlements';
import { sessionPreview } from '@/lib/sessions/preview';
import { sessionAgentLabel, sessionSource, type SessionSource } from '@/lib/sessions/observability';
import { previewText } from '@/lib/traces/view';

/**
 * Sessions for the console's Observability page: every agent conversation in
 * the project (cencori/agents, Arcie, widget, WhatsApp, embedded, API),
 * newest activity first. History depth follows the plan, as for Logs.
 */

const RANGE_MS: Record<string, number | null> = {
    '1h': 60 * 60 * 1000,
    '24h': 24 * 60 * 60 * 1000,
    '7d': 7 * 24 * 60 * 60 * 1000,
    '30d': 30 * 24 * 60 * 60 * 1000,
    '90d': 90 * 24 * 60 * 60 * 1000,
    all: null,
};
const STATUSES = new Set(['active', 'paused', 'completed', 'failed']);
/** PostgREST filters per source, OR-ed together when several are picked. */
const SOURCE_FILTERS: Record<string, string> = {
    // Not sessions filters: gateway traces (from ai_requests) and the app's own OpenTelemetry
    // traces (from trace_spans), handled apart below.
    gateway: '',
    app: '',
    sdk: 'metadata->>sdk.eq.cencori/agents',
    widget: 'metadata->>source.in.(widget,link)',
    whatsapp: 'metadata->>source.eq.whatsapp',
    embedded: 'installation_id.not.is.null',
    arcie: 'metadata->>subagent.not.is.null,and(metadata->>name.not.is.null,metadata->>instructions.not.is.null)',
};
const HISTOGRAM_BUCKETS = 60;

/** The query-builder methods the filters use (PostgREST via supabase-js). */
interface FilterBuilder {
    gte(column: string, value: string): FilterBuilder;
    in(column: string, values: string[]): FilterBuilder;
    or(filters: string): FilterBuilder;
    eq(column: string, value: string): FilterBuilder;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SessionListItem {
    /** A session's id, a gateway trace's caller-chosen trace id (kind: 'gateway'), or an OpenTelemetry trace id (kind: 'app'). */
    id: string;
    kind?: 'session' | 'gateway' | 'app';
    status: string;
    source: SessionSource;
    agent: string | null;
    turns: number;
    cost_usd: number;
    preview: string | null;
    /** Files attached to the first message, by name. */
    attachments: string[];
    parent_session_id: string | null;
    created_at: string;
    updated_at: string;
    /** Gateway traces: who the calls were for, when the caller said. */
    end_user_id?: string | null;
}

interface GatewayTraceRow {
    trace_id: string;
    started_at: string;
    updated_at: string;
    requests: number;
    cost_usd: number;
    status: 'completed' | 'failed';
    end_user_id: string | null;
    trace_name: string | null;
    preview: string | null;
}

interface OtelTraceRow {
    trace_id: string;
    name: string;
    started_at: string;
    updated_at: string;
    spans: number;
    model_calls: number;
    cost_usd: number | null;
    status: 'completed' | 'failed';
    end_user_id: string | null;
    session_id: string | null;
    service_name: string | null;
    input: string | null;
}

/**
 * The app's own traces, sent with cencori/observe or any OpenTelemetry exporter (trace_spans),
 * newest first. Empty, not an error, before database/brimble/4100_trace_spans.sql has run.
 */
async function appTraces(
    admin: ReturnType<typeof createAdminClient>,
    projectId: string,
    opts: { since: string | null; search: string; statuses: string[]; limit: number },
): Promise<SessionListItem[]> {
    const statuses = opts.statuses.length ? opts.statuses.filter((v) => v === 'completed' || v === 'failed') : null;
    if (statuses && statuses.length === 0) return [];
    const { data, error } = await admin.rpc('otel_traces', {
        p_project_id: projectId,
        p_since: opts.since,
        p_search: opts.search || null,
        p_statuses: statuses,
        p_limit: opts.limit,
    });
    if (error) {
        console.error('[Sessions] app traces failed', error.message);
        return [];
    }
    return ((data ?? []) as OtelTraceRow[]).map((t) => ({
        id: t.trace_id,
        kind: 'app' as const,
        status: t.status,
        source: 'app' as const,
        agent: t.name ?? t.service_name ?? null,
        // What "turns" means for an app trace: the model calls in it.
        turns: Number(t.model_calls ?? 0),
        cost_usd: Number(t.cost_usd ?? 0),
        preview: previewText(t.input),
        attachments: [],
        parent_session_id: null,
        created_at: t.started_at,
        updated_at: t.updated_at,
        end_user_id: t.end_user_id,
    }));
}

/**
 * The project's gateway traces (calls grouped by X-Cencori-Trace-Id), newest first. Empty, not an
 * error, before database/brimble/4000_ai_requests_trace_id.sql has run: Traces still lists sessions.
 */
async function gatewayTraces(
    admin: ReturnType<typeof createAdminClient>,
    projectId: string,
    opts: { since: string | null; search: string; statuses: string[]; limit: number },
): Promise<SessionListItem[]> {
    // Session statuses that a gateway trace can have: it either ended well or its last call failed.
    const statuses = opts.statuses.length ? opts.statuses.filter((v) => v === 'completed' || v === 'failed') : null;
    if (statuses && statuses.length === 0) return [];
    const { data, error } = await admin.rpc('gateway_traces', {
        p_project_id: projectId,
        p_since: opts.since,
        p_search: opts.search || null,
        p_statuses: statuses,
        p_limit: opts.limit,
    });
    if (error) {
        console.error('[Sessions] gateway traces failed', error.message);
        return [];
    }
    return ((data ?? []) as GatewayTraceRow[]).map((t) => ({
        id: t.trace_id,
        kind: 'gateway' as const,
        status: t.status,
        source: 'gateway' as const,
        agent: t.trace_name ?? t.end_user_id ?? null,
        turns: Number(t.requests ?? 0),
        cost_usd: Number(t.cost_usd ?? 0),
        preview: t.preview ? sessionPreview(t.preview).text : null,
        attachments: [],
        parent_session_id: null,
        created_at: t.started_at,
        updated_at: t.updated_at,
        end_user_id: t.end_user_id,
    }));
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
    const { projectId } = await params;
    // Access and plan at once; nothing is returned until access is confirmed.
    const [access, projectTier] = await Promise.all([requireProjectAccess(projectId), getProjectTier(projectId)]);
    if (!access.ok) return access.response;
    // Traces are part of Observability, which is in beta behind a flag.
    const notEnabled = await requireObservability(access.organizationSlug);
    if (notEnabled) return notEnabled;

    const sp = req.nextUrl.searchParams;
    const limit = Math.min(Math.max(parseInt(sp.get('limit') || '25', 10) || 25, 1), 100);
    const offset = Math.max(parseInt(sp.get('offset') || '0', 10) || 0, 0);
    // Several statuses or sources at once: status=paused,failed&source=sdk,arcie
    const statuses = (sp.get('status') || '').split(',').filter((v) => STATUSES.has(v));
    const sources = (sp.get('source') || '').split(',').filter((v) => v in SOURCE_FILTERS);
    // Sessions come from sessions, gateway traces from ai_requests, app traces from trace_spans.
    // Any of them may be filtered out.
    const wantGateway = sources.length === 0 || sources.includes('gateway');
    const wantApp = sources.length === 0 || sources.includes('app');
    const sessionSources = sources.filter((v) => v !== 'gateway' && v !== 'app');
    const wantSessions = sources.length === 0 || sessionSources.length > 0;
    const search = (sp.get('search') || '').trim();

    const tier = projectTier || 'free';
    const requested = sp.get('time_range') || '7d';
    const timeRange = clampTimeRange(tier, requested);
    const since = RANGE_MS[timeRange] ? new Date(Date.now() - (RANGE_MS[timeRange] as number)).toISOString() : null;

    const admin = createAdminClient();
    // The same filters for the page of rows and for the activity histogram.
    const filtered = <Q,>(q: Q): Q => {
        let out = q as unknown as FilterBuilder;
        if (since) out = out.gte('updated_at', since);
        if (statuses.length) out = out.in('status', statuses);
        if (sessionSources.length) out = out.or(sessionSources.map((v) => SOURCE_FILTERS[v]).join(','));
        if (search) {
            if (UUID.test(search)) out = out.eq('id', search);
            else {
                const term = search.replace(/[,()*%\\"]/g, ' ').trim();
                out = out.or(`metadata->>agent.ilike.*${term}*,metadata->>name.ilike.*${term}*`);
            }
        }
        return out as unknown as Q;
    };
    const query = filtered(admin
        .from('sessions')
        .select('id, status, agent_id, metadata, tenant_id, installation_id, last_turn_number, total_cost_usd, created_at, updated_at')
        .eq('project_id', projectId));

    // Sessions, gateway traces and app traces are lists merged by last activity, so each is read from the
    // top through this page (plus one row to tell whether there is a next page) and the merged
    // list is cut at the offset. Deep pages cost more; the list is paged 50 at a time.
    const window = Math.min(offset + limit + 1, 1000);
    const empty = Promise.resolve({ data: [] as Record<string, unknown>[], error: null });
    const [{ data, error }, gatewayItems, appItems, timesResult] = await Promise.all([
        wantSessions
            ? query.order('updated_at', { ascending: false }).range(0, window - 1)
            : empty,
        wantGateway ? gatewayTraces(admin, projectId, { since, search, statuses, limit: window }) : Promise.resolve([]),
        wantApp ? appTraces(admin, projectId, { since, search, statuses, limit: window }) : Promise.resolve([]),
        offset === 0 && wantSessions
            ? filtered(admin.from('sessions').select('updated_at').eq('project_id', projectId))
                .order('updated_at', { ascending: false })
                .limit(5000)
            : Promise.resolve(null),
    ]);
    if (error) {
        console.error('[Sessions] list failed', error);
        return NextResponse.json({ error: 'Failed to load sessions' }, { status: 500 });
    }

    // Which sessions land on this page once merged with the gateway traces.
    const merged = [
        ...(data ?? []).map((r) => ({ at: r.updated_at as string, session: r, gateway: null as SessionListItem | null })),
        ...[...gatewayItems, ...appItems].map((g) => ({ at: g.updated_at, session: null, gateway: g })),
    ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const pageEntries = merged.slice(offset, offset + limit);
    const rows = pageEntries.flatMap((e) => (e.session ? [e.session] : []));
    const ids = rows.map((r) => r.id as string);
    const agentIds = [...new Set(rows.map((r) => r.agent_id).filter(Boolean))] as string[];

    const [previewsResult, agentsResult] = await Promise.all([
        ids.length
            ? admin.from('session_events').select('session_id, input:payload->>input_text')
                .in('session_id', ids).eq('turn_number', 1).eq('event_type', 'turn.started')
            : Promise.resolve({ data: [] as Array<{ session_id: string; input: string | null }> }),
        agentIds.length
            ? admin.from('agents').select('id, name').in('id', agentIds)
            : Promise.resolve({ data: [] as Array<{ id: string; name: string }> }),
    ]);
    const previews = new Map((previewsResult.data ?? []).map((p) => [p.session_id as string, (p.input as string | null) ?? null]));
    const agentNames = new Map((agentsResult.data ?? []).map((a) => [a.id as string, a.name as string]));

    const sessionItems = new Map<string, SessionListItem>(rows.map((r) => {
        const metadata = (r.metadata ?? {}) as Record<string, unknown>;
        const preview = sessionPreview(previews.get(r.id as string));
        return {
            id: r.id as string,
            status: r.status as string,
            source: sessionSource(r),
            agent: sessionAgentLabel(r, agentNames, r.agent_id as string | null),
            turns: (r.last_turn_number as number | null) ?? 0,
            cost_usd: Number(r.total_cost_usd ?? 0),
            preview: preview.text,
            attachments: preview.files,
            parent_session_id: typeof metadata.parent_session_id === 'string' ? metadata.parent_session_id : null,
            created_at: r.created_at as string,
            updated_at: r.updated_at as string,
        };
    }).map((item) => [item.id, item]));
    const sessions: SessionListItem[] = pageEntries.map((e) => e.gateway ?? sessionItems.get(e.session!.id as string)!);

    // Activity over the range, for the timeline strip (first page only).
    let histogram: { start: string; end: string; buckets: number[] } | null = null;
    if (offset === 0) {
        const times = timesResult?.data;
        const stamps = [
            ...(times ?? []).map((t) => Date.parse(t.updated_at as string)),
            ...[...gatewayItems, ...appItems].map((g) => Date.parse(g.updated_at)),
        ].filter(Number.isFinite);
        const end = Date.now();
        const start = since ? Date.parse(since) : (stamps.length ? Math.min(...stamps) : end - 7 * 864e5);
        const width = Math.max(1, (end - start) / HISTOGRAM_BUCKETS);
        const buckets = new Array(HISTOGRAM_BUCKETS).fill(0);
        for (const t of stamps) buckets[Math.min(HISTOGRAM_BUCKETS - 1, Math.max(0, Math.floor((t - start) / width)))]++;
        histogram = { start: new Date(start).toISOString(), end: new Date(end).toISOString(), buckets };
    }

    return NextResponse.json({
        sessions,
        histogram,
        has_more: merged.length > offset + limit,
        meta: {
            requested_time_range: requested,
            applied_time_range: timeRange,
            tier_max_time_range: LOG_RETENTION_RANGE[tier] ?? LOG_RETENTION_RANGE.free,
            time_range_clamped: requested !== timeRange,
        },
    });
}

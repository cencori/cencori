import { NextRequest, NextResponse } from 'next/server';
import { requireProjectAccess } from '@/lib/require-project-access';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { getProjectTier } from '@/lib/require-tier-feature';
import { clampTimeRange, LOG_RETENTION_RANGE } from '@/lib/entitlements';
import { mapIncidentTypeToStatus, incidentReasons } from '@/lib/security-incident-log';

export async function GET(
    req: NextRequest,
    { params }: { params: Promise<{ projectId: string }> }
) {
    const supabaseAdmin = createAdminClient();
    const { projectId } = await params;
    // Access and plan at once; nothing is returned until access is confirmed.
    const [projectAccess, projectTier] = await Promise.all([requireProjectAccess(projectId), getProjectTier(projectId)]);
    if (!projectAccess.ok) return projectAccess.response;

    try {
        const searchParams = req.nextUrl.searchParams;
        const page = parseInt(searchParams.get('page') || '1');
        const perPage = parseInt(searchParams.get('per_page') || '20');
        const status = searchParams.get('status');
        const model = searchParams.get('model');
        // History depth is tier-gated: free 7d, pro 30d, team 90d, enterprise all.
        // Surface the clamp so the UI can tell "no rows (filtered)" apart from
        // "no rows (retention limit)" instead of silently narrowing the window.
        const tier = projectTier || 'free';
        const requestedTimeRange = searchParams.get('time_range') || '24h';
        const timeRange = clampTimeRange(tier, requestedTimeRange);
        const tierMax = LOG_RETENTION_RANGE[tier] ?? LOG_RETENTION_RANGE.free;
        const search = searchParams.get('search');
        // Environments retired — one key, production. No environment filtering;
        // all rows for the project are returned. The param is accepted for
        // backward compat and ignored.
        const apiKeyId = searchParams.get('api_key_id');
        // What callers attach with X-Cencori-* headers (lib/gateway/request-tags.ts).
        const endUserId = searchParams.get('end_user_id')?.trim().slice(0, 256) || null;
        const traceId = searchParams.get('trace_id')?.trim().slice(0, 128) || null;
        const tag = searchParams.get('tag')?.trim().toLowerCase().slice(0, 64) || null;
        const tagged = Boolean(endUserId || traceId || tag);
        // count=none skips the exact row count (a scan of the whole window) for
        // callers that only need the newest rows, e.g. the overview's request summary.
        const skipCount = searchParams.get('count') === 'none';

        let startTime: Date | null = null;
        const now = new Date();

        switch (timeRange) {
            case '1h':
                startTime = new Date(now.getTime() - 60 * 60 * 1000);
                break;
            case '24h':
                startTime = new Date(now.getTime() - 24 * 60 * 60 * 1000);
                break;
            case '7d':
                startTime = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
                break;
            case '30d':
                startTime = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
                break;
            case '90d':
                startTime = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
                break;
            case 'all':
                startTime = null;
                break;
        }

        // Key names are display-only. Fetch all keys (including revoked) so
        // rows tied to a rotated key still resolve. Filtering is by
        // project + environment on ai_requests itself — never by key list —
        // so playground (null key), revoked-key, and embedded-run rows stay
        // visible.
        // Started now, awaited after the main query: the two run in parallel.
        const apiKeysPromise = supabaseAdmin
            .from('api_keys')
            .select('id, name, key_prefix, environment')
            .eq('project_id', projectId);

        // The preview is what the user asked: prompt_preview, a computed field
        // (database/brimble/4200_ai_requests_prompt_preview.sql) returning the last
        // user message, so the list never ships request_payload (tens of KB a row).
        // A database without that function falls back to the first message.
        const buildQuery = (withPromptPreview: boolean) => {
            let query = supabaseAdmin
                .from('ai_requests')
                .select(`id, created_at, status, model, provider, environment, api_key_id, end_user_id, prompt_tokens, completion_tokens, total_tokens, cost_usd, latency_ms, safety_score, error_message, filtered_reasons, ${withPromptPreview ? 'prompt_preview' : 'first_message:request_payload->messages->0'}`, { count: skipCount ? undefined : 'exact' })
                .eq('project_id', projectId);

            if (apiKeyId && apiKeyId !== 'all') {
                query = query.eq('api_key_id', apiKeyId);
            }

            if (status && status !== 'all') {
                query = query.eq('status', status);
            }

            if (endUserId) query = query.eq('end_user_id', endUserId);
            if (traceId) query = query.eq('trace_id', traceId);
            if (tag) query = query.filter('metadata->tags', 'cs', JSON.stringify([tag]));

            if (model && model !== 'all') {
                query = query.eq('model', model);
            }

            if (startTime) {
                query = query.gte('created_at', startTime.toISOString());
            }

            if (search) {
                // PostgREST `or` splits on commas, and `->>` returns text while
                // `->` traverses JSON — the old
                // `request_payload->>messages->>0->>content` chain was invalid and
                // made search fail closed. Sanitize + use the correct traversal.
                const sanitized = search.replace(/[,%()"]/g, ' ').trim().slice(0, 100);
                if (sanitized) {
                    const escaped = sanitized.replace(/%/g, '\\%').replace(/_/g, '\\_');
                    const previewField = withPromptPreview ? 'prompt_preview' : 'request_payload->messages->0->>content';
                    query = query.or(`error_message.ilike.%${escaped}%,${previewField}.ilike.%${escaped}%`);
                }
            }

            const offset = (page - 1) * perPage;
            query = query
                .order('created_at', { ascending: false })
                .range(offset, offset + perPage - 1);
            return query;
        };

        let result = await buildQuery(true);
        if (result.error && /prompt_preview/.test(result.error.message ?? '')) {
            result = await buildQuery(false);
        }
        const { data: requests, error, count } = result;
        const { data: allApiKeys } = await apiKeysPromise;
        const apiKeyMap: Record<string, { name: string; prefix: string }> = {};
        allApiKeys?.forEach(k => {
            apiKeyMap[k.id] = { name: k.name, prefix: k.key_prefix };
        });

        if (error) {
            console.error('[Logs API] Error fetching requests:', error);
            return NextResponse.json(
                { error: 'Failed to fetch request logs' },
                { status: 500 }
            );
        }

        const formattedRequests = requests?.map(req => {
            let requestPreview = '';
            try {
                const row = req as { prompt_preview?: unknown; first_message?: { content?: unknown; text?: unknown } | null };
                const text = typeof row.prompt_preview === 'string'
                    ? row.prompt_preview
                    : row.first_message?.content || row.first_message?.text;
                if (typeof text === 'string') requestPreview = text.substring(0, 100);
            } catch (e) {
                requestPreview = '';
            }

            const keyInfo = req.api_key_id ? apiKeyMap[req.api_key_id] : undefined;

            return {
                id: req.id,
                created_at: req.created_at,
                status: req.status,
                model: req.model,
                provider: req.provider,
                environment: req.environment,
                api_key_id: req.api_key_id,
                api_key_name: keyInfo?.name || (req.api_key_id ? 'Unknown' : 'No key'),
                api_key_prefix: keyInfo?.prefix || (req.api_key_id ? 'unknown' : 'no-key'),
                end_user_id: req.end_user_id ?? null,
                prompt_tokens: req.prompt_tokens,
                completion_tokens: req.completion_tokens,
                total_tokens: req.total_tokens,
                cost_usd: req.cost_usd,
                latency_ms: req.latency_ms,
                safety_score: req.safety_score,
                error_message: req.error_message,
                filtered_reasons: req.filtered_reasons,
                request_preview: requestPreview,
                source: 'ai_request' as const,
            };
        }) || [];

        // Incidents carry no end user, trace or tag, so a tagged view leaves them out.
        const shouldIncludeSecurityIncidents = !tagged && (
            !status || status === 'all' ||
            ['filtered', 'blocked_output', 'rate_limited', 'blocked'].includes(status));

        let securityIncidents: any[] = [];

        if (shouldIncludeSecurityIncidents) {
            let incidentsQuery = supabaseAdmin
                .from('security_incidents')
                .select('*')
                .eq('project_id', projectId);

            if (startTime) {
                incidentsQuery = incidentsQuery.gte('created_at', startTime.toISOString());
            }

            if (status && status !== 'all') {
                if (status === 'filtered') {
                    incidentsQuery = incidentsQuery.in('incident_type', ['content_filter', 'jailbreak', 'prompt_injection', 'pii_input', 'data_rule_mask', 'data_rule_redact', 'data_rule_tokenize']);
                } else if (status === 'blocked_output' || status === 'blocked') {
                    incidentsQuery = incidentsQuery.in('incident_type', ['output_leakage', 'pii_output', 'data_rule_block']);
                } else if (status === 'rate_limited') {
                    incidentsQuery = incidentsQuery.eq('incident_type', 'rate_limit_exceeded');
                }
            }

            const { data: incidents } = await incidentsQuery
                .order('created_at', { ascending: false })
                .limit(perPage);

            securityIncidents = (incidents || []).map(incident => ({
                id: incident.id,
                created_at: incident.created_at,
                status: mapIncidentTypeToStatus(incident.incident_type, incident.action_taken),
                model: '—',
                prompt_tokens: 0,
                completion_tokens: 0,
                total_tokens: 0,
                cost_usd: 0,
                latency_ms: 0,
                safety_score: incident.risk_score,
                error_message: incident.description,
                filtered_reasons: incidentReasons(incident),
                request_preview: incident.input_text?.substring(0, 100) || incident.description || '',
                source: 'security_incident' as const,
            }));
        }

        const allLogs = [...formattedRequests, ...securityIncidents]
            .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
            .slice(0, perPage);
        const totalWithIncidents = (count || 0) + securityIncidents.length;

        return NextResponse.json({
            requests: allLogs,
            pagination: {
                page,
                per_page: perPage,
                total: totalWithIncidents,
                total_pages: Math.ceil(totalWithIncidents / perPage),
            },
            meta: {
                requested_time_range: requestedTimeRange,
                applied_time_range: timeRange,
                tier,
                tier_max_time_range: tierMax,
                time_range_clamped: requestedTimeRange !== timeRange,
            },
        });

    } catch (error) {
        console.error('[Logs API] Unexpected error:', error);
        return NextResponse.json(
            { error: 'Internal server error' },
            { status: 500 }
        );
    }
}

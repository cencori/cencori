import { NextRequest, NextResponse } from 'next/server';
import { requireProjectAccess } from '@/lib/require-project-access';
import { logRetentionCutoff } from '@/lib/entitlements';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { formatIncidentDetail } from '@/lib/security-incident-log';

export async function GET(
    req: NextRequest,
    { params }: { params: Promise<{ projectId: string; requestId: string }> }
) {
    const supabaseAdmin = createAdminClient();
    const { projectId, requestId } = await params;
    const projectAccess = await requireProjectAccess(projectId);
    if (!projectAccess.ok) return projectAccess.response;
    // Older than the plan keeps visible (Free 7 days, Pro 30): not found,
    // the same as in the list.
    const cutoff = logRetentionCutoff(projectAccess.subscriptionTier);

    try {
        let requestQuery = supabaseAdmin
            .from('ai_requests')
            .select('*')
            .eq('id', requestId)
            .eq('project_id', projectId);
        if (cutoff) requestQuery = requestQuery.gte('created_at', cutoff);
        const { data: request, error } = await requestQuery.single();

        if (error || !request) {
            // The logs feed also lists security incidents, which live in their own
            // table and never produced an ai_requests row (blocked before the
            // provider call). Fall back to those before giving up.
            let incidentQuery = supabaseAdmin
                .from('security_incidents')
                .select('*')
                .eq('id', requestId)
                .eq('project_id', projectId);
            if (cutoff) incidentQuery = incidentQuery.gte('created_at', cutoff);
            const { data: incident } = await incidentQuery.single();

            if (incident) {
                let incidentKeyInfo = null;
                if (incident.api_key_id) {
                    const { data: keyData } = await supabaseAdmin
                        .from('api_keys')
                        .select('name, environment')
                        .eq('id', incident.api_key_id)
                        .single();

                    if (keyData) {
                        incidentKeyInfo = {
                            name: keyData.name,
                            environment: keyData.environment,
                        };
                    }
                }

                return NextResponse.json(formatIncidentDetail(incident, incidentKeyInfo));
            }

            return NextResponse.json(
                { error: 'Request not found' },
                { status: 404 }
            );
        }

        let apiKeyInfo = null;
        if (request.api_key_id) {
            const { data: keyData } = await supabaseAdmin
                .from('api_keys')
                .select('name, environment')
                .eq('id', request.api_key_id)
                .single();

            if (keyData) {
                apiKeyInfo = {
                    name: keyData.name,
                    environment: keyData.environment,
                };
            }
        }

        const { data: incidents } = await supabaseAdmin
            .from('security_incidents')
            .select('id, incident_type, severity, risk_score, details')
            .eq('ai_request_id', requestId);

        const detailedResponse = {
            id: request.id,
            created_at: request.created_at,
            status: request.status,
            model: request.model,
            // For Observability → Request logs: where the call went, and the trace it belongs to.
            request_id: request.request_id ?? null,
            provider: request.provider ?? null,
            endpoint: request.endpoint ?? null,
            fallback_provider: request.fallback_provider ?? null,
            fallback_model: request.fallback_model ?? null,
            session_id: request.session_id ?? null,
            end_user_id: request.end_user_id ?? null,
            trace_id: request.trace_id ?? null,
            trace_name: request.metadata?.trace_name ?? null,
            tags: Array.isArray(request.metadata?.tags) ? request.metadata.tags : [],
            attributes: request.metadata?.attributes ?? null,
            zero_data_retention: request.metadata?.zero_data_retention === true,

            request_payload: request.request_payload,
            response_payload: request.response_payload,

            prompt_tokens: request.prompt_tokens,
            completion_tokens: request.completion_tokens,
            total_tokens: request.total_tokens,
            cost_usd: request.cost_usd,
            latency_ms: request.latency_ms,

            safety_score: request.safety_score,
            error_message: request.error_message,
            filtered_reasons: request.filtered_reasons,
            api_key: apiKeyInfo,
            security_incidents: incidents || [],
        };

        return NextResponse.json(detailedResponse);

    } catch (error) {
        console.error('[Request Detail API] Unexpected error:', error);
        return NextResponse.json(
            { error: 'Internal server error' },
            { status: 500 }
        );
    }
}

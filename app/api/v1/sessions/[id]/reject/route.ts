import { NextRequest, NextResponse } from "next/server";
import { gateEndUser } from '@/lib/end-user-billing';
import { createAdminClient } from "@/lib/supabaseAdmin";
import { recordSessionApprovalResolved } from "@/lib/governance/record-session";
import { extractGatewayCallerIdentity, logApiGatewayRequest } from "@/lib/api-gateway-logs";
import {
    validateGatewayRequest,
    addGatewayHeaders,
    handleCorsPreFlight,
    logGatewayRequest,
    incrementUsage,
    type GatewayContext,
} from "@/lib/gateway-middleware";
import { waitUntil } from "@vercel/functions";
import type { SubscriptionTier } from "@/lib/entitlements";
import { extractCencoriApiKeyFromHeaders } from "@/lib/api-keys";
import { authClientTokenAction, denyOnScopeMismatch } from "@/lib/embedded/session-auth";

export async function OPTIONS() {
    return handleCorsPreFlight();
}

export async function POST(
    req: NextRequest,
    { params }: { params: Promise<{ id: string }> },
) {
    const endpoint = '/v1/sessions/:id/reject';
    const startedAt = Date.now();
    const callerIdentity = extractGatewayCallerIdentity(req.headers);
    let gatewayCtx: GatewayContext | null = null;
    const { id: sessionId } = await params;

    const respond = (response: NextResponse, errorCode?: string, errorMessage?: string) => {
        if (!gatewayCtx) return response;
        void logApiGatewayRequest({
            projectId: gatewayCtx.projectId, apiKeyId: gatewayCtx.apiKeyId,
            requestId: gatewayCtx.requestId, endpoint, method: 'POST',
            statusCode: response.status, startedAt, environment: gatewayCtx.environment,
            ipAddress: gatewayCtx.clientIp, countryCode: gatewayCtx.countryCode,
            userAgent: req.headers.get('user-agent'),
            callerOrigin: callerIdentity.callerOrigin, clientApp: callerIdentity.clientApp,
            errorCode: errorCode || null, errorMessage: errorMessage || null,
        });
        return addGatewayHeaders(response, { requestId: gatewayCtx.requestId });
    };

    const respondError = (status: number, message: string, code = 'invalid_request_error') => {
        return respond(NextResponse.json({ error: { message, type: 'invalid_request_error', code }, status: 'failed' }, { status }), code, message);
    };

    try {
        const providedApiKey = extractCencoriApiKeyFromHeaders(req.headers);
        // A browser can rule on its own session's tool calls with a client token
        // that carries sessions:approve (not granted by default).
        let embeddedScope: Parameters<typeof denyOnScopeMismatch>[2] = null;
        if (!providedApiKey) {
            const client = await authClientTokenAction(req, 'sessions:approve');
            if (!client.ok) return respondError(client.status, client.message, client.code);
            gatewayCtx = client.gatewayCtx;
            embeddedScope = client.embeddedScope;
        } else {
            const validation = await validateGatewayRequest(req);
            if (!validation.success) return validation.response;
            if (validation.context.keyType !== 'secret') {
                return respondError(403, "This operation requires a secret project key", "secret_key_required");
            }
            gatewayCtx = validation.context;
        }

        let actionIdValue: unknown;
        // respond: true resumes the turn with "the person declined" and streams the
        // agent's answer, the way approve does. Without it, reject only records the no.
        let respondWithReply = false;
        let reason: string | null = null;
        try {
            const body = await req.json() as { action_id?: unknown; respond?: unknown; reason?: unknown };
            actionIdValue = body.action_id;
            respondWithReply = body.respond === true;
            if (typeof body.reason === 'string' && body.reason.trim()) reason = body.reason.trim().slice(0, 500);
        } catch {
            return respondError(400, 'Request body must be valid JSON', 'invalid_json');
        }

        if (typeof actionIdValue !== 'string' || !actionIdValue.trim()) {
            return respondError(400, "Missing action_id", "missing_action_id");
        }
        const action_id = actionIdValue;

        const adminClient = createAdminClient();

        const { data: session, error: sessionError } = await adminClient
            .from('sessions')
            .select('id, project_id, status, last_turn_number, tenant_id, external_user_id, installation_id')
            .eq('id', sessionId)
            .single();

        if (sessionError || !session) {
            return respondError(404, "Session not found", "session_not_found");
        }

        if (denyOnScopeMismatch(session as { project_id: string; tenant_id?: string | null; external_user_id?: string | null; installation_id?: string | null }, gatewayCtx.projectId, embeddedScope)) {
            return respondError(404, "Session not found", "session_not_found");
        }

        if (session.status !== 'paused') {
            return respondError(409, `Session is ${session.status}, not paused`, "session_not_paused");
        }

        const { data: pausedEvent } = await adminClient
            .from('session_events')
            .select('id, payload')
            .eq('session_id', sessionId)
            .eq('turn_number', session.last_turn_number)
            .eq('event_type', 'turn.paused')
            .single();

        if (!pausedEvent) {
            return respondError(409, "No pending pause to reject", "no_pending_pause");
        }

        const pausedPayload = pausedEvent.payload as Record<string, unknown>;
        if (pausedPayload.action_id !== action_id) {
            return respondError(409, "action_id does not match the paused tool call", "action_id_mismatch");
        }

        // Everything the reply needs is checked before the pause is consumed.
        let guardedReason: string | null = reason;
        let reasonPipeline: Awaited<ReturnType<typeof import('@/lib/gateway/input-guard')['runGatewayInputPipeline']>> | null = null;
        if (respondWithReply) {
            const { data: startedEvent } = await adminClient
                .from('session_events')
                .select('payload')
                .eq('session_id', sessionId)
                .eq('turn_number', session.last_turn_number)
                .eq('event_type', 'turn.started')
                .maybeSingle();
            const model = (startedEvent?.payload as Record<string, unknown> | undefined)?.model;
            if (typeof model !== 'string' || !model.trim()) {
                return respondError(409, 'Turn has no durable model to answer with', 'no_model');
            }
            // The reply is billed to the session's customer, when the project charges its customers:
            // the client token's user, else the session's, else the X-Cencori-User-Id header.
            const endUserRefusal = await gateEndUser(gatewayCtx, {
                bodyUser: embeddedScope?.externalUserId?.trim() || (session as { external_user_id?: string | null }).external_user_id?.trim() || undefined,
                model,
            });
            if (endUserRefusal) {
                const res = respondError(endUserRefusal.status, endUserRefusal.message, endUserRefusal.code);
                if (endUserRefusal.retryAfterSeconds != null) res.headers.set('Retry-After', String(endUserRefusal.retryAfterSeconds));
                return res;
            }
            if (reason) {
                // The person's words go back to the model: guard them like any input.
                const { runGatewayInputPipeline } = await import('@/lib/gateway/input-guard');
                reasonPipeline = await runGatewayInputPipeline({
                    supabase: adminClient,
                    projectId: gatewayCtx.projectId,
                    apiKeyId: gatewayCtx.apiKeyId,
                    environment: gatewayCtx.environment,
                    tier: (gatewayCtx.tier || 'free') as SubscriptionTier,
                    messages: [{ role: 'user', content: reason }],
                });
                if (!reasonPipeline.ok) return respondError(reasonPipeline.status, reasonPipeline.message, reasonPipeline.code);
                guardedReason = (reasonPipeline.messages[0]?.content as string | undefined) ?? reason;
            }
        }

        const { data: resolutionRows, error: resolutionError } = await adminClient.rpc(
            'resolve_session_pause',
            {
                p_session_id: sessionId,
                p_project_id: gatewayCtx.projectId,
                p_turn_number: session.last_turn_number,
                p_action_id: action_id,
                p_resolution: 'rejected',
            },
        );
        if (resolutionError) {
            console.error('[Sessions] Rejection resolution failed:', resolutionError);
            return respondError(500, 'Failed to resolve session pause', 'session_resolution_failed');
        }
        const resolution = Array.isArray(resolutionRows) ? resolutionRows[0] : resolutionRows;
        if (!resolution?.applied) {
            const code = resolution?.error_code || 'concurrent_modification';
            const status = code === 'session_not_found' ? 404 : 409;
            return respondError(status, 'Session pause was already resolved or no longer matches', code);
        }

        // A tool_results_required pause is the caller running its own tools, not a
        // human ruling: it stays out of the governance ledger and the actions index.
        if (pausedPayload.reason !== 'tool_results_required') {
            // Governance: immutable record of the human rejection (who/what/when).
            void recordSessionApprovalResolved(adminClient, {
                orgId: gatewayCtx.organizationId,
                projectId: gatewayCtx.projectId,
                sessionId,
                actionId: action_id,
                resolution: 'rejected',
                tool: typeof pausedPayload.tool === 'string' ? pausedPayload.tool : null,
                apiKeyId: gatewayCtx.apiKeyId,
                actorIp: gatewayCtx.clientIp,
            });

            // M2 convergence: mirror into unified actions index (best-effort).
            void (async () => {
                try {
                    const { data: sess } = await adminClient.from('sessions').select('tenant_id').eq('id', sessionId).maybeSingle();
                    await adminClient.from('actions').upsert({
                        project_id: gatewayCtx.projectId,
                        tenant_id: ((sess as { tenant_id?: string | null } | null)?.tenant_id as string | null) ?? null,
                        session_id: sessionId,
                        turn_number: session.last_turn_number,
                        tool_name: typeof pausedPayload.tool === 'string' ? pausedPayload.tool : 'unknown',
                        risk_level: 'write',
                        status: 'rejected',
                        sanitized_arguments: { action_id },
                        approval_policy: {},
                        approved_by: gatewayCtx.apiKeyId,
                        resolved_at: new Date().toISOString(),
                        execution_key: `ses_${sessionId}_${session.last_turn_number}_${action_id}`,
                    }, { onConflict: 'execution_key' });
                } catch {
                    // best-effort only
                }
            })();
        }

        if (respondWithReply) {
            // Every call the turn paused on is declined; the agent answers that.
            const pausedActions = Array.isArray(pausedPayload.actions)
                ? (pausedPayload.actions as Array<{ action_id?: unknown }>)
                    .map((action) => action.action_id)
                    .filter((id): id is string => typeof id === 'string' && id.length > 0)
                : [action_id];
            const declined = JSON.stringify({
                declined: true,
                message: `The person declined this action${guardedReason ? `: ${guardedReason}` : '.'} It was not run. Tell them, and carry on without it.`,
            });
            const { resumeSessionTurn } = await import('@/lib/gateway/session-engine');
            const ctx = gatewayCtx;
            const execResult = await resumeSessionTurn({
                supabase: adminClient as never,
                gatewayCtx: ctx,
                sessionId,
                turnNumber: session.last_turn_number,
                toolResults: pausedActions.map((id) => ({ action_id: id, output: declined })),
                tier: (ctx.tier || 'free') as SubscriptionTier,
                inputText: reasonPipeline?.ok ? reasonPipeline.inputText : undefined,
                inputSecurity: reasonPipeline?.ok ? reasonPipeline.inputSecurity : undefined,
                tokenMap: reasonPipeline?.ok ? reasonPipeline.tokenMap : undefined,
                securityEnabled: reasonPipeline?.ok ? reasonPipeline.securityEnabled : undefined,
                override: undefined,
                logSuccess: (meta) => {
                    void logGatewayRequest(ctx, {
                        endpoint: '/v1/sessions/:id/reject',
                        model: meta.model,
                        provider: meta.provider,
                        status: meta.status,
                        promptTokens: meta.promptTokens,
                        completionTokens: meta.completionTokens,
                        totalTokens: meta.totalTokens,
                        cacheReadTokens: meta.cacheReadTokens,
                        cacheWriteTokens: meta.cacheWriteTokens,
                        uncachedPromptTokens: meta.uncachedPromptTokens,
                        costUsd: meta.cencoriChargeUsd,
                        providerCostUsd: meta.providerCostUsd,
                        cencoriChargeUsd: meta.cencoriChargeUsd,
                        markupPercentage: meta.markupPercentage,
                        errorMessage: meta.errorMessage,
                        requestPayload: { messages: [{ role: 'tool', content: declined }], model: meta.model, stream: true },
                        responsePayload: meta.responseText !== undefined ? { content: meta.responseText } : undefined,
                    });
                },
                incrementUsage: (chargeUsd) => {
                    waitUntil(incrementUsage(ctx, chargeUsd));
                },
            });
            if (execResult.ok) return respond(execResult.response);
            // The no stands; only the answer failed.
            return respond(NextResponse.json({
                id: sessionId,
                action_id,
                resolution: 'rejected',
                status: 'active',
                reply_error: execResult.body,
            }, { status: execResult.status }), 'reply_failed');
        }

        return respond(NextResponse.json({
            id: sessionId,
            action_id,
            resolution: 'rejected',
            status: 'active',
        }));
    } catch (error: unknown) {
        console.error('[Sessions] Reject failed:', error);
        return respondError(500, 'Internal server error', 'internal_error');
    }
}

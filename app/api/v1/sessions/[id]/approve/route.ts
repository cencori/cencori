import { loadSessionAgentTools } from '@/lib/embedded/session-toolset';
import { gateEndUser } from '@/lib/end-user-billing';
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { extractGatewayCallerIdentity, logApiGatewayRequest } from "@/lib/api-gateway-logs";
import {
    validateGatewayRequest,
    addGatewayHeaders,
    handleCorsPreFlight,
    logGatewayRequest,
    incrementUsage,
    type GatewayContext,
} from "@/lib/gateway-middleware";
import { extractCencoriApiKeyFromHeaders } from "@/lib/api-keys";
import { authClientTokenAction, denyOnScopeMismatch } from "@/lib/embedded/session-auth";
import { resumeSessionTurn, type SupabaseAdmin } from "@/lib/gateway/session-engine";
import { recordSessionApprovalResolved } from "@/lib/governance/record-session";
import { parseResumeOverride } from "@/lib/gateway/session-resume-override";
import { waitUntil } from "@vercel/functions";
import type { SubscriptionTier } from "@/lib/entitlements";
import { runGatewayInputPipeline } from "@/lib/gateway/input-guard";
import type { UnifiedMessage } from "@/lib/providers/base";
import { resolveGatewayProvider } from '@/lib/gateway/providers-setup';

export async function OPTIONS() {
    return handleCorsPreFlight();
}

export async function POST(
    req: NextRequest,
    { params }: { params: Promise<{ id: string }> },
) {
    const endpoint = '/v1/sessions/:id/approve';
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
            const client = await authClientTokenAction(req, 'sessions:approve', { billing: true });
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

        let body: { action_id?: unknown; tool_results?: unknown; next?: unknown };
        try {
            body = await req.json() as { action_id?: unknown; tool_results?: unknown; next?: unknown };
        } catch {
            return respondError(400, 'Request body must be valid JSON', 'invalid_json');
        }
        const { action_id } = body;

        if (typeof action_id !== 'string' || !action_id.trim()) {
            return respondError(400, "Missing action_id", "missing_action_id");
        }

        // Results may be left out for calls Cencori runs itself on approval
        // (checked against the pause below).
        const tool_results = body.tool_results === undefined || body.tool_results === null ? [] : body.tool_results;
        if (!Array.isArray(tool_results)) {
            return respondError(
                400,
                "tool_results are required to resume an approved tool call",
                "missing_tool_results",
            );
        }
        if (tool_results.length > 100 || tool_results.some((result) =>
            !result || typeof result !== 'object'
            || typeof (result as Record<string, unknown>).action_id !== 'string'
            || typeof (result as Record<string, unknown>).output !== 'string'
            || new TextEncoder().encode((result as Record<string, unknown>).output as string).byteLength > 1024 * 1024
        )) {
            return respondError(
                400,
                'tool_results must contain at most 100 string outputs, each no larger than 1 MiB',
                'invalid_tool_results',
            );
        }
        const validatedToolResults = tool_results as Array<{ action_id: string; output: string }>;

        // Optional: continue under a different agent configuration (a handoff in
        // cencori/agents). The resumed turn uses these instead of the paused turn's.
        const parsedNext = parseResumeOverride(body.next);
        if (!parsedNext.ok) {
            return respondError(400, parsedNext.message, 'invalid_next');
        }

        const adminClient = createAdminClient();

        const { data: session, error: sessionError } = await adminClient
            .from('sessions')
            .select('id, project_id, status, last_turn_number, agent_id, tenant_id, external_user_id, installation_id')
            .eq('id', sessionId)
            .single();

        if (sessionError || !session) {
            return respondError(404, "Session not found", "session_not_found");
        }

        if (denyOnScopeMismatch(session as { project_id: string; tenant_id?: string | null; external_user_id?: string | null; installation_id?: string | null }, gatewayCtx.projectId, embeddedScope)) {
            return respondError(404, "Session not found", "session_not_found");
        }

        // M3: attribute the resumed turn to tenant/agent/installation/session.
        {
            const s = session as { tenant_id?: string | null; agent_id?: string | null; installation_id?: string | null };
            gatewayCtx.embedded = { tenantId: s.tenant_id ?? null, agentId: s.agent_id ?? null, installationId: s.installation_id ?? null, sessionId };
        }

        if (session.status !== 'paused') {
            return respondError(409, `Session is ${session.status}, not paused`, "session_not_paused");
        }

        // Fetch the paused event to verify action_id and compute next sequence
        const { data: pausedEvent } = await adminClient
            .from('session_events')
            .select('id, payload')
            .eq('session_id', sessionId)
            .eq('turn_number', session.last_turn_number)
            .eq('event_type', 'turn.paused')
            .single();

        if (!pausedEvent) {
            return respondError(409, "No pending pause to approve", "no_pending_pause");
        }

        const pausedPayload = pausedEvent.payload as Record<string, unknown>;
        if (pausedPayload.action_id !== action_id) {
            return respondError(409, "action_id does not match the paused tool call", "action_id_mismatch");
        }

        const pausedActions = Array.isArray(pausedPayload.actions)
            ? (pausedPayload.actions as Array<{ action_id?: unknown }>)
                .map((action) => action.action_id)
                .filter((id): id is string => typeof id === 'string' && id.length > 0)
            : [action_id];
        const validIds = new Set(pausedActions);
        for (const tr of validatedToolResults) {
            if (!validIds.has(tr.action_id)) {
                return respondError(400, `tool_result action_id "${tr.action_id}" does not match any paused tool call`, "invalid_tool_result_action_id");
            }
        }
        // Calls Cencori runs itself once approved (the installed agent's own
        // tools under a "required" rule). A result sent for one of them stands
        // in for running it, which is how a single call is declined.
        const runsOnCencori = Array.isArray(pausedPayload.actions)
            ? (pausedPayload.actions as Array<{ action_id?: unknown; tool?: unknown; arguments?: unknown; runs_on?: unknown }>)
                .filter((action) => action.runs_on === 'cencori' && typeof action.action_id === 'string' && typeof action.tool === 'string')
                .map((action) => ({
                    id: action.action_id as string,
                    name: action.tool as string,
                    args: typeof action.arguments === 'string' ? action.arguments : JSON.stringify(action.arguments ?? {}),
                }))
            : [];
        const cencoriIds = new Set(runsOnCencori.map((action) => action.id));
        const suppliedIds = new Set(validatedToolResults.map((result) => result.action_id));
        const missingResult = pausedActions.find((id) => !suppliedIds.has(id) && !cencoriIds.has(id));
        if (missingResult && validatedToolResults.length === 0) {
            return respondError(400, "tool_results are required to resume an approved tool call", "missing_tool_results");
        }
        if (missingResult) {
            return respondError(
                400,
                `Missing tool_result for paused action "${missingResult}"`,
                'missing_tool_result',
            );
        }

        // Tool outputs are external input. Guard and transform them before
        // they are put back into the model context on resume.
        const toolResultMessages: UnifiedMessage[] = validatedToolResults.map((result) => ({
            role: 'user',
            content: result.output,
        }));
        const toolInputPipeline = await runGatewayInputPipeline({
            supabase: adminClient,
            projectId: gatewayCtx.projectId,
            apiKeyId: gatewayCtx.apiKeyId,
            environment: gatewayCtx.environment,
            tier: (gatewayCtx.tier || 'free') as SubscriptionTier,
            messages: toolResultMessages,
        });
        if (!toolInputPipeline.ok) {
            return respondError(
                toolInputPipeline.status,
                toolInputPipeline.message,
                toolInputPipeline.code,
            );
        }
        // Results that look like injected instructions reach the model fenced off as data;
        // the caller gets every result's verdict in X-Cencori-Tool-Results.
        const { checkToolResult, reportFlaggedToolResult, wrapUntrusted } = await import('@/lib/safety/tool-result-injection');
        const toolResultVerdicts = validatedToolResults.map((result) => checkToolResult(result.action_id, String(result.output ?? '')));
        // A flagged result is also recorded: a security incident and the security.incident webhook.
        const pausedToolNames = new Map(
            (Array.isArray(pausedPayload.actions) ? (pausedPayload.actions as Array<{ action_id?: unknown; tool?: unknown }>) : [])
                .filter((action) => typeof action.action_id === 'string' && typeof action.tool === 'string')
                .map((action) => [action.action_id as string, action.tool as string]),
        );
        const scanProjectId = gatewayCtx.projectId;
        const scanEnvironment = gatewayCtx.environment === 'test' ? 'test' : 'production';
        toolResultVerdicts.forEach((verdict, index) => {
            if (!verdict.flagged) return;
            reportFlaggedToolResult(verdict, String(validatedToolResults[index]?.output ?? ''), {
                projectId: scanProjectId,
                tool: pausedToolNames.get(verdict.action_id) ?? 'tool',
                actionId: verdict.action_id,
                surface: 'session',
                sessionId,
                environment: scanEnvironment,
            });
        });
        const guardedToolResults = validatedToolResults.map((result, index) => {
            const output = (toolInputPipeline.messages[index]?.content ?? '') as string;
            return { ...result, output: toolResultVerdicts[index]?.flagged ? wrapUntrusted(output) : output };
        });

        // Complete every fallible resume preflight before consuming the pause.
        // Once resolve_session_pause commits, concurrent approvals must lose,
        // so a missing event/model/pricing row cannot be discovered afterward.
        const { data: startedEvent, error: startedEventError } = await adminClient
            .from('session_events')
            .select('payload')
            .eq('session_id', sessionId)
            .eq('turn_number', session.last_turn_number)
            .eq('event_type', 'turn.started')
            .single();
        if (startedEventError || !startedEvent) {
            return respondError(409, 'Turn has no durable started event', 'no_started_event');
        }
        const resumeModel = (startedEvent.payload as Record<string, unknown>)?.model;
        if (typeof resumeModel !== 'string' || !resumeModel.trim()) {
            return respondError(409, 'Turn has no durable model', 'no_model');
        }
        await resolveGatewayProvider({
            supabase: adminClient,
            projectId: gatewayCtx.projectId,
            organizationId: gatewayCtx.organizationId,
            requestedModel: resumeModel,
            tensorModelPolicy: gatewayCtx.tensorModelPolicy,
            allowedModels: gatewayCtx.allowedModels,
            sponsoredModels: gatewayCtx.sponsoredModels,
        });

        // The resumed turn is billed to the session's customer, when the project charges its customers:
        // the client token's user, else the session's, else the X-Cencori-User-Id header.
        {
            const endUserRefusal = await gateEndUser(gatewayCtx, {
                bodyUser: embeddedScope?.externalUserId?.trim() || (session as { external_user_id?: string | null }).external_user_id?.trim() || undefined,
                model: resumeModel,
            });
            if (endUserRefusal) {
                const res = respondError(endUserRefusal.status, endUserRefusal.message, endUserRefusal.code);
                if (endUserRefusal.retryAfterSeconds != null) res.headers.set('Retry-After', String(endUserRefusal.retryAfterSeconds));
                return res;
            }
        }

        const { data: resolutionRows, error: resolutionError } = await adminClient.rpc(
            'resolve_session_pause',
            {
                p_session_id: sessionId,
                p_project_id: gatewayCtx.projectId,
                p_turn_number: session.last_turn_number,
                p_action_id: action_id,
                p_resolution: 'approved',
            },
        );
        if (resolutionError) {
            console.error('[Sessions] Approval resolution failed:', resolutionError);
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
            // Governance: immutable record of the human approval (who/what/when).
            void recordSessionApprovalResolved(adminClient as SupabaseAdmin, {
                orgId: gatewayCtx.organizationId,
                projectId: gatewayCtx.projectId,
                sessionId,
                actionId: action_id,
                resolution: 'approved',
                tool: typeof pausedPayload.tool === 'string' ? pausedPayload.tool : null,
                apiKeyId: gatewayCtx.apiKeyId,
                actorIp: gatewayCtx.clientIp,
            });

            // M2 convergence: mirror into unified actions index (best-effort, never blocks resume).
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
                        status: 'approved',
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

        // The pause is ours now (one approver wins), so the approved calls run
        // exactly once, here. Their outputs join the caller's results.
        const toRun = runsOnCencori.filter((action) => !suppliedIds.has(action.id));
        const sessionScope = session as { installation_id?: string | null; agent_id?: string | null };
        const agentTools = sessionScope.installation_id
            ? await loadSessionAgentTools(adminClient, gatewayCtx.projectId, sessionScope).catch(() => null)
            : null;
        const approvedResults: Array<{ action_id: string; output: string }> = [];
        for (const action of toRun) {
            let output: string;
            if (!agentTools || !agentTools.toolset.has(action.name)) {
                output = `Tool '${action.name}' was approved but is no longer available on this agent.`;
            } else {
                try {
                    const outcome = await agentTools.toolset.run({ id: action.id, name: action.name, args: action.args }, {
                        organizationId: gatewayCtx.organizationId,
                        projectId: gatewayCtx.projectId,
                        agentId: agentTools.agentId,
                        surface: 'conversation',
                        conversationId: sessionId,
                        transcript: [],
                    });
                    output = outcome.output;
                } catch (e) {
                    output = `Tool '${action.name}' failed: ${(e instanceof Error ? e.message : 'unknown error').slice(0, 500)}`;
                }
            }
            approvedResults.push({ action_id: action.id, output });
        }

        // Resume the turn and return its SSE stream.
        const execResult = await resumeSessionTurn({
                supabase: adminClient as SupabaseAdmin,
                gatewayCtx,
                sessionId,
                turnNumber: session.last_turn_number,
                toolResults: [...guardedToolResults, ...approvedResults],
                agentTools: agentTools ?? undefined,
                tier: (gatewayCtx.tier || "free") as SubscriptionTier,
                inputText: toolInputPipeline.inputText,
                inputSecurity: toolInputPipeline.inputSecurity,
                tokenMap: toolInputPipeline.tokenMap,
                securityEnabled: toolInputPipeline.securityEnabled,
                override: parsedNext.value,
                logSuccess: (meta) => {
                    void logGatewayRequest(gatewayCtx!, {
                        endpoint: "/v1/sessions/:id/approve",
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
                        // The "prompt" for a resumed turn is the approved tool
                        // output that was fed back to the model.
                        requestPayload: {
                            messages: guardedToolResults.map((result) => ({
                                role: 'tool',
                                content: typeof result.output === 'string'
                                    ? result.output
                                    : JSON.stringify(result.output ?? ''),
                            })),
                            model: meta.model,
                            stream: true,
                        },
                        responsePayload: meta.responseText !== undefined
                            ? { content: meta.responseText }
                            : undefined,
                    });
                },
                incrementUsage: (chargeUsd) => {
                    // waitUntil, not bare void: the wallet debit must survive
                    // serverless freeze after the resumed stream ends.
                    waitUntil(incrementUsage(gatewayCtx!, chargeUsd));
                },
            });

        if (!execResult.ok) {
            return respond(
                NextResponse.json(execResult.body, { status: execResult.status }),
                "resume_failed",
                (execResult.body as { error?: { message?: string } }).error?.message || "Resume failed",
            );
        }

        if (toolResultVerdicts.length > 0) {
            execResult.response.headers.set('X-Cencori-Tool-Results', JSON.stringify(toolResultVerdicts));
            execResult.response.headers.append('Access-Control-Expose-Headers', 'X-Cencori-Tool-Results');
        }
        return respond(execResult.response);
    } catch (error: unknown) {
        console.error('[Sessions] Approve failed:', error);
        return respondError(500, 'Internal server error', 'internal_error');
    }
}

/**
 * POST /v1/memory/remember — extract facts from a {user, assistant} exchange
 * and persist them. This is the provider-agnostic "sidecar" write path: a
 * caller using their own LLM hands us the exchange, we distill and store the
 * durable facts (redacted, org-isolated) — no inference routed through us.
 *
 * Auth: gateway API key. Quota gates user-scope writes; session scope does not.
 */

import { NextRequest, NextResponse } from 'next/server';
import { gateEndUser } from '@/lib/end-user-billing';
import {
    validateGatewayRequest,
    addGatewayHeaders,
    handleCorsPreFlight,
    logGatewayRequest,
    incrementUsage,
} from '@/lib/gateway-middleware';
import { toLoggedMessages, toLoggedText } from '@/lib/gateway/log-payload';
import type { SubscriptionTier } from '@/lib/entitlements';
import {
    MEMORY_CONTENT_MAX_CHARS,
    buildMemoryOpsExceededBody,
    buildQuotaExceededBody,
    buildQuotaCheckFailedBody,
    checkMemoryOpsQuota,
    checkMemoryQuota,
    getProjectMemorySettings,
    normalizeDirectiveScope,
    parseMemoryDirective,
    rememberExchange,
} from '@/lib/memory';
import { planIncludesMemory, memoryPlanRequiredBody } from '@/lib/entitlements';

interface RememberRequest {
    userId?: string;
    sessionId?: string;
    scope?: string;
    workspaceId?: string;
    orgId?: string;
    namespace?: string;
    user?: string;
    assistant?: string;
    extract?: { model?: string; prompt?: string; minImportance?: number };
}

export async function OPTIONS() {
    return handleCorsPreFlight();
}

export async function POST(req: NextRequest) {
    const validation = await validateGatewayRequest(req);
    if (!validation.success) {
        return validation.response;
    }
    const ctx = validation.context;

    const respond = (body: unknown, status: number) =>
        addGatewayHeaders(NextResponse.json(body, { status }), { requestId: ctx.requestId });

    // Kept outside the try so the failure path can still log what was sent.
    let exchangeForLog: Array<{ role: string; content: unknown }> = [];

    try {
        // Memory comes with a paid plan.
        if (!planIncludesMemory(ctx.tier)) {
            return respond(memoryPlanRequiredBody(ctx.projectId), 403);
        }
        const body: RememberRequest = await req.json();

        const settings = await getProjectMemorySettings(ctx.supabase, ctx.projectId);
        if (!settings.enabled) {
            return respond(
                { error: 'memory_disabled', message: 'Memory is disabled for this project.' },
                403
            );
        }

        const userText = typeof body.user === 'string' ? body.user.trim() : '';
        const assistantText = typeof body.assistant === 'string' ? body.assistant.trim() : '';
        exchangeForLog = [
            { role: 'user', content: userText },
            { role: 'assistant', content: assistantText },
        ];
        if (!userText && !assistantText) {
            return respond(
                { error: 'bad_request', message: 'Provide at least one of `user` or `assistant`.' },
                400
            );
        }
        if (userText.length > MEMORY_CONTENT_MAX_CHARS * 4 || assistantText.length > MEMORY_CONTENT_MAX_CHARS * 4) {
            return respond({ error: 'bad_request', message: 'Exchange text is too long.' }, 400);
        }

        const parsed = parseMemoryDirective({
            userId: body.userId,
            sessionId: body.sessionId,
            scope: body.scope,
            workspaceId: body.workspaceId,
            orgId: body.orgId,
            namespace: body.namespace,
            extract: body.extract,
            write: true,
        });
        if (!parsed.ok) {
            return respond({ error: 'bad_request', message: parsed.error }, 400);
        }
        const directive = normalizeDirectiveScope(parsed.directive, ctx.organizationId);
        const tier = ctx.tier as SubscriptionTier;

        // Here `user` is the exchange's text, so the customer is the memory's userId or the header.
        const refusal = await gateEndUser(ctx, { bodyUser: body.userId });
        if (refusal) {
            const res = respond({ error: refusal.code, message: refusal.message }, refusal.status);
            if (refusal.retryAfterSeconds != null) res.headers.set('Retry-After', String(refusal.retryAfterSeconds));
            return res;
        }

        // Gate user-scope writes on quota up front (session scope is ungated).
        if (directive.scope !== 'session') {
            const quota = await checkMemoryQuota(ctx.supabase, ctx.projectId, tier);
            if (!quota.allowed) {
                if (quota.error) return respond(buildQuotaCheckFailedBody(), 503);
                return respond(buildQuotaExceededBody(ctx.projectId, tier, quota.used, quota.limit), 429);
            }
            // Ops allowance (MON-6): managed-LLM spend gate, distinct from rows.
            const writeOps = await checkMemoryOpsQuota({ organizationId: ctx.organizationId, projectId: ctx.projectId }, tier, directive.scopeKey, 'write', settings);
            if (!writeOps.allowed) {
                return respond(buildMemoryOpsExceededBody(ctx.projectId, tier, 'write', writeOps), 429);
            }
        }

        const result = await rememberExchange({
            supabase: ctx.supabase,
            organizationId: ctx.organizationId,
            projectId: ctx.projectId,
            tier,
            directive,
            settings,
            userText,
            assistantText,
            requestId: ctx.requestId,
            billing: { reference: ctx.requestId, endpoint: '/v1/memory/remember', apiKeyId: ctx.apiKeyId, endUserId: ctx.billedEndUserId, environment: ctx.environment },
        });

        await logGatewayRequest(ctx, {
            endpoint: 'memory/remember',
            model: result.model,
            provider: result.provider || 'unknown',
            status: result.quotaExceeded || result.opsExceeded ? 'error' : 'success',
            costUsd: result.costUsd,
            cencoriChargeUsd: result.costUsd,
            errorMessage: result.opsExceeded
                ? 'memory_ops_quota_exceeded'
                : result.quotaExceeded
                    ? 'memory_quota_exceeded'
                    : undefined,
            metadata: {
                scope: directive.scope,
                extracted: result.extracted,
                parsed: result.parsedCount,
                written: result.written.length,
                extraction_attempts: result.attempts ?? undefined,
                extraction_attempt_errors: result.attemptErrors?.slice(-2),
            },
            requestPayload: {
                messages: toLoggedMessages([
                    { role: 'user', content: userText },
                    { role: 'assistant', content: assistantText },
                ]),
                model: result.model,
                scope: directive.scope,
            },
            // The facts extracted from the exchange, post-redaction.
            responsePayload: {
                content: result.written.map(m => `• ${toLoggedText(m.content)}`).join('\n'),
                written: result.written.length,
                extracted: result.extracted,
            },
        });

        if (result.costUsd > 0) {
            await incrementUsage(ctx, result.costUsd);
        }

        if (result.opsExceeded) {
            const ops = result.opsStatus
                ?? await checkMemoryOpsQuota({ organizationId: ctx.organizationId, projectId: ctx.projectId }, tier, directive.scopeKey, 'write');
            return respond(buildMemoryOpsExceededBody(ctx.projectId, tier, 'write', ops), 429);
        }

        if (result.quotaExceeded) {
            const quota = await checkMemoryQuota(ctx.supabase, ctx.projectId, tier);
            if (quota.error) return respond(buildQuotaCheckFailedBody(), 503);
            return respond(buildQuotaExceededBody(ctx.projectId, tier, quota.used, quota.limit), 429);
        }

        return respond(
            {
                written: result.written.map(m => ({
                    id: m.id,
                    content: m.content, // post-redaction
                    importance: m.importance,
                })),
                extracted: result.extracted,
                count: result.written.length,
                scope: directive.scope,
                costUsd: result.costUsd,
                model: result.model,
                provider: result.provider || undefined,
            },
            201
        );
    } catch (error) {
        console.error('[Memory] Remember API error:', error);
        const message = error instanceof Error ? error.message : 'Unknown error';

        await logGatewayRequest(ctx, {
            endpoint: 'memory/remember',
            model: 'unknown',
            provider: 'unknown',
            status: 'error',
            errorMessage: message,
            requestPayload: { messages: toLoggedMessages(exchangeForLog) },
        });

        return respond({ error: 'internal_error', message }, 500);
    }
}

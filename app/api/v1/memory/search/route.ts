/**
 * POST /v1/memory/search — semantic search over scoped memories.
 *
 * Reads always work, including at 100% quota. Session scope returns recent
 * entries (no semantic ranking).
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
import { promptPayload } from '@/lib/gateway/log-payload';
import type { SubscriptionTier } from '@/lib/entitlements';
import {
    MEMORY_EMBEDDING_MODEL,
    buildMemoryOpsExceededBody,
    getProjectMemorySettings,
    isMemoryOpsExceededError,
    normalizeDirectiveScope,
    parseMemoryDirective,
    retrieveMemories,
} from '@/lib/memory';
import { planIncludesMemory, memoryPlanRequiredBody } from '@/lib/entitlements';

interface SearchMemoryRequest {
    userId?: string;
    sessionId?: string;
    scope?: string;
    workspaceId?: string;
    orgId?: string;
    query?: string;
    topK?: number;
    threshold?: number;
    namespace?: string;
    /** Temporal recall: memory as it was valid at this instant (ISO 8601). */
    asOf?: string;
    /** Expand recall across the entity graph (default true). */
    graph?: boolean;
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
    const startTime = Date.now();

    const respond = (body: unknown, status: number) =>
        addGatewayHeaders(NextResponse.json(body, { status }), { requestId: ctx.requestId });

    // Kept outside the try so the failure path can still log what was asked.
    let queryForLog = '';

    try {
        // Memory comes with a paid plan.
        if (!planIncludesMemory(ctx.tier)) {
            return respond(memoryPlanRequiredBody(ctx.projectId), 403);
        }
        const body: SearchMemoryRequest = await req.json();

        const settings = await getProjectMemorySettings(ctx.supabase, ctx.projectId);
        if (!settings.enabled) {
            return respond(
                { error: 'memory_disabled', message: 'Memory is disabled for this project.' },
                403
            );
        }

        const query = typeof body.query === 'string' ? body.query.trim() : '';
        queryForLog = query;
        if (!query && body.scope !== 'session') {
            return respond({ error: 'bad_request', message: 'query is required' }, 400);
        }

        const parsed = parseMemoryDirective({
            userId: body.userId,
            sessionId: body.sessionId,
            scope: body.scope,
            workspaceId: body.workspaceId,
            orgId: body.orgId,
            topK: body.topK,
            threshold: body.threshold,
            namespace: body.namespace,
            // The standalone door takes the same directive as the gateway door —
            // one directive shape, two entry points.
            asOf: body.asOf,
            graph: body.graph,
        });
        if (!parsed.ok) {
            return respond({ error: 'bad_request', message: parsed.error }, 400);
        }
        // Org scope with no explicit key addresses the authenticated org.
        normalizeDirectiveScope(parsed.directive, ctx.organizationId);

        // Session-scope search is free; anything else is charged.
        if (parsed.directive.scope !== 'session') {
            // The project's customer: `user`, else the memory's userId, else the X-Cencori-User-Id header.
            const refusal = await gateEndUser(ctx, { bodyUser: (body as { user?: unknown }).user || body.userId });
            if (refusal) {
                const res = respond({ error: refusal.code, message: refusal.message }, refusal.status);
                if (refusal.retryAfterSeconds != null) res.headers.set('Retry-After', String(refusal.retryAfterSeconds));
                return res;
            }
        }

        const embeddingUsageRef: { current: {
            totalTokens: number;
            providerCostUsd: number;
            cencoriChargeUsd: number;
            markupPercentage: number;
            model: string;
            provider: string;
        } | null } = { current: null };
        const results = await retrieveMemories({
            supabase: ctx.supabase,
            organizationId: ctx.organizationId,
            projectId: ctx.projectId,
            directive: parsed.directive,
            queryText: query,
            tier: ctx.tier as SubscriptionTier,
            ops: 'throw',
            settings,
            billing: { reference: ctx.requestId, endpoint: '/v1/memory/search', apiKeyId: ctx.apiKeyId, endUserId: ctx.billedEndUserId, environment: ctx.environment },
            onEmbeddingUsage: usage => {
                embeddingUsageRef.current = usage;
            },
        });
        const embeddingUsage = embeddingUsageRef.current;

        await logGatewayRequest(ctx, {
            endpoint: 'memory/search',
            model: embeddingUsage?.model ?? (parsed.directive.scope === 'session' ? 'none' : MEMORY_EMBEDDING_MODEL),
            provider: embeddingUsage?.provider ?? (parsed.directive.scope === 'session' ? 'none' : 'unknown'),
            status: 'success',
            promptTokens: embeddingUsage?.totalTokens ?? 0,
            completionTokens: 0,
            totalTokens: embeddingUsage?.totalTokens ?? 0,
            costUsd: embeddingUsage?.cencoriChargeUsd ?? 0,
            providerCostUsd: embeddingUsage?.providerCostUsd ?? 0,
            cencoriChargeUsd: embeddingUsage?.cencoriChargeUsd ?? 0,
            markupPercentage: embeddingUsage?.markupPercentage ?? 0,
            metadata: { scope: parsed.directive.scope, scopeKey: parsed.directive.scopeKey, results: results.length },
            requestPayload: promptPayload(query, { scope: parsed.directive.scope }),
            responsePayload: {
                content: results.map((m, i) => `${i + 1}. ${m.content}`).join('\n'),
                results: results.length,
            },
        });
        await incrementUsage(ctx, embeddingUsage?.cencoriChargeUsd ?? 0);

        return respond(
            {
                results: results.map(m => ({
                    id: m.id,
                    content: m.content,
                    score: m.similarity,
                    namespace: m.namespace,
                    importance: m.importance,
                    createdAt: m.createdAt,
                    // How it was reached: matched by similarity, or walked to
                    // across the entity graph (score 0, `hops` from the query).
                    ...(m.source ? { source: m.source } : {}),
                    ...(m.hops != null ? { hops: m.hops } : {}),
                })),
                count: results.length,
                latencyMs: Date.now() - startTime,
                costUsd: embeddingUsage?.cencoriChargeUsd ?? 0,
                model: embeddingUsage?.model,
                provider: embeddingUsage?.provider,
            },
            200
        );
    } catch (error) {
        console.error('[Memory] Search API error:', error);

        if (isMemoryOpsExceededError(error)) {
            await logGatewayRequest(ctx, {
                endpoint: 'memory/search',
                model: 'unknown',
                provider: 'unknown',
                status: 'error',
                errorMessage: 'memory_ops_quota_exceeded',
                requestPayload: promptPayload(queryForLog),
            });
            return respond(
                buildMemoryOpsExceededBody(ctx.projectId, ctx.tier as SubscriptionTier, error.op, error.status),
                429
            );
        }

        const message = error instanceof Error ? error.message : 'Unknown error';

        await logGatewayRequest(ctx, {
            endpoint: 'memory/search',
            model: 'unknown',
            provider: 'unknown',
            status: 'error',
            errorMessage: message,
            requestPayload: promptPayload(queryForLog),
        });

        return respond({ error: 'internal_error', message }, 500);
    }
}

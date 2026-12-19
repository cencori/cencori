/**
 * POST /v1/memory/write — write a single memory.
 *
 * Auth: gateway API key (validateGatewayRequest). Org/project always come
 * from the authenticated context. Quota is the write gate; reads are never
 * gated. Content is PII-redacted before it persists.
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
import { promptPayload, textResponsePayload } from '@/lib/gateway/log-payload';
import type { SubscriptionTier } from '@/lib/entitlements';
import {
    MEMORY_CONTENT_MAX_CHARS,
    appendSessionMemories,
    buildMemoryOpsExceededBody,
    buildQuotaCheckFailedBody,
    buildQuotaExceededBody,
    checkMemoryOpsQuota,
    checkMemoryQuota,
    detectMemoryInjection,
    getProjectMemorySettings,
    normalizeDirectiveScope,
    parseMemoryDirective,
    redactFact,
    writeMemories,
} from '@/lib/memory';
import { planIncludesMemory, memoryPlanRequiredBody } from '@/lib/entitlements';

interface WriteMemoryRequest {
    userId?: string;
    sessionId?: string;
    scope?: string;
    workspaceId?: string;
    orgId?: string;
    content?: string;
    namespace?: string;
    metadata?: Record<string, unknown>;
    importance?: number;
    expiresAt?: string;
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

    // Kept outside the try so the failure paths can still log what was sent.
    let contentForLog = '';

    try {
        // Memory comes with a paid plan.
        if (!planIncludesMemory(ctx.tier)) {
            return respond(memoryPlanRequiredBody(ctx.projectId), 403);
        }
        const body: WriteMemoryRequest = await req.json();

        const settings = await getProjectMemorySettings(ctx.supabase, ctx.projectId);
        if (!settings.enabled) {
            return respond(
                { error: 'memory_disabled', message: 'Memory is disabled for this project.' },
                403
            );
        }

        const content = typeof body.content === 'string' ? body.content.trim() : '';
        contentForLog = content;
        if (!content) {
            return respond({ error: 'bad_request', message: 'content is required' }, 400);
        }
        if (content.length > MEMORY_CONTENT_MAX_CHARS) {
            return respond(
                {
                    error: 'bad_request',
                    message: `content exceeds the ${MEMORY_CONTENT_MAX_CHARS}-character limit per memory`,
                },
                400
            );
        }

        const parsed = parseMemoryDirective({
            userId: body.userId,
            sessionId: body.sessionId,
            scope: body.scope,
            workspaceId: body.workspaceId,
            orgId: body.orgId,
            namespace: body.namespace,
        });
        if (!parsed.ok) {
            return respond({ error: 'bad_request', message: parsed.error }, 400);
        }
        const directive = normalizeDirectiveScope(parsed.directive, ctx.organizationId);

        const importance =
            typeof body.importance === 'number'
                ? Math.min(1, Math.max(0, body.importance))
                : 0.5;

        let expiresAt: string | null = null;
        if (body.expiresAt !== undefined) {
            const parsedExpiry = Date.parse(body.expiresAt);
            if (!Number.isFinite(parsedExpiry) || parsedExpiry <= Date.now()) {
                return respond(
                    { error: 'bad_request', message: 'expiresAt must be a future ISO-8601 timestamp' },
                    400
                );
            }
            expiresAt = new Date(parsedExpiry).toISOString();
        }

        const tier = ctx.tier as SubscriptionTier;

        // ── Session scope: Redis, no embedding, no quota ──
        if (directive.scope === 'session') {
            const redacted = await redactFact(ctx.supabase, ctx.projectId, content);
            if (redacted.blocked) {
                return respond(
                    { error: 'memory_content_blocked', message: 'Memory content could not be safely stored.' },
                    403,
                );
            }
            if (detectMemoryInjection(redacted.content).risky) {
                await logGatewayRequest(ctx, {
                    endpoint: 'memory/write',
                    model: 'none',
                    provider: 'none',
                    status: 'error',
                    errorMessage: 'Memory content blocked: injection-carrying fact',
                    requestPayload: promptPayload(content, { scope: 'session' }),
                });
                return respond(
                    { error: 'memory_content_blocked', message: 'Memory content could not be safely stored.' },
                    403,
                );
            }
            const stored = await appendSessionMemories(
                ctx.organizationId,
                ctx.projectId,
                directive.scopeKey,
                [{ content: redacted.content, importance }],
                settings.sessionTtlSeconds
            );
            if (stored === false) {
                await logGatewayRequest(ctx, {
                    endpoint: 'memory/write',
                    model: 'none',
                    provider: 'redis',
                    status: 'error',
                    errorMessage: 'Session memory store unavailable',
                    requestPayload: promptPayload(content, { scope: 'session' }),
                });
                return respond(
                    { error: 'memory_store_unavailable', message: 'Session memory could not be stored.' },
                    503,
                );
            }

            await logGatewayRequest(ctx, {
                endpoint: 'memory/write',
                model: 'none',
                provider: 'none',
                status: 'success',
                metadata: { scope: 'session', content_length: content.length },
                requestPayload: promptPayload(content, { scope: 'session' }),
                responsePayload: textResponsePayload(redacted.content, { stored: true }),
            });

            return respond(
                {
                    id: 'mem_session',
                    scope: 'session',
                    scopeKey: directive.scopeKey,
                    content: redacted.content,
                    importance,
                    createdAt: new Date().toISOString(),
                },
                201
            );
        }

        // ── User scope: quota → redact → embed → insert ──
        // The project's customer: `user`, else the memory's userId, else the X-Cencori-User-Id header.
        const refusal = await gateEndUser(ctx, { bodyUser: (body as { user?: unknown }).user || body.userId });
        if (refusal) {
            const res = respond({ error: refusal.code, message: refusal.message }, refusal.status);
            if (refusal.retryAfterSeconds != null) res.headers.set('Retry-After', String(refusal.retryAfterSeconds));
            return res;
        }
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

        const result = await writeMemories({
            supabase: ctx.supabase,
            organizationId: ctx.organizationId,
            projectId: ctx.projectId,
            tier,
            scope: directive.scope,
            scopeKey: directive.scopeKey,
            namespace: directive.namespace,
            facts: [{ content, importance }],
            metadata: { ...body.metadata, extractedFrom: 'manual' },
            expiresAt,
            settings,
            billing: { reference: ctx.requestId, endpoint: '/v1/memory/write', apiKeyId: ctx.apiKeyId, endUserId: ctx.billedEndUserId, environment: ctx.environment },
        });

        if (result.opsExceeded) {
            const ops = result.opsStatus
                ?? await checkMemoryOpsQuota({ organizationId: ctx.organizationId, projectId: ctx.projectId }, tier, directive.scopeKey, 'write');
            return respond(buildMemoryOpsExceededBody(ctx.projectId, tier, 'write', ops), 429);
        }

        if (result.written.length === 0) {
            // Either the fact was blocked by a data rule or the insert failed.
            await logGatewayRequest(ctx, {
                endpoint: 'memory/write',
                model: result.embeddingModel ?? 'unknown',
                provider: result.embeddingProvider ?? 'unknown',
                status: 'error',
                errorMessage: 'Memory was not written (blocked by data rules or storage failure)',
                requestPayload: promptPayload(content, { scope: directive.scope }),
            });
            return respond(
                {
                    error: 'memory_not_written',
                    message: 'Memory was not written — blocked by a data rule or a storage failure.',
                },
                422
            );
        }

        await logGatewayRequest(ctx, {
            endpoint: 'memory/write',
            model: result.embeddingModel ?? 'unknown',
            provider: result.embeddingProvider ?? 'unknown',
            status: 'success',
            costUsd: result.embeddingCostUsd,
            cencoriChargeUsd: result.embeddingCostUsd,
            metadata: { scope: directive.scope, content_length: content.length },
            requestPayload: promptPayload(content, { scope: directive.scope }),
            // Post-redaction — what was actually stored.
            responsePayload: textResponsePayload(result.written[0]?.content ?? '', { stored: true }),
        });
        await incrementUsage(ctx, result.embeddingCostUsd);

        const written = result.written[0];
        return respond(
            {
                id: written.id,
                scope: directive.scope,
                scopeKey: directive.scopeKey,
                namespace: directive.namespace,
                content: written.content, // post-redaction
                importance: written.importance,
                expiresAt,
                createdAt: new Date().toISOString(),
                costUsd: result.embeddingCostUsd,
                model: result.embeddingModel,
                provider: result.embeddingProvider,
            },
            201
        );
    } catch (error) {
        console.error('[Memory] Write API error:', error);
        const message = error instanceof Error ? error.message : 'Unknown error';

        await logGatewayRequest(ctx, {
            endpoint: 'memory/write',
            model: 'unknown',
            provider: 'unknown',
            status: 'error',
            errorMessage: message,
            requestPayload: promptPayload(contentForLog),
        });

        return respond({ error: 'internal_error', message }, 500);
    }
}

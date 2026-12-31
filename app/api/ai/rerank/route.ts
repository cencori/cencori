/**
 * POST /v1/rerank: order documents by how well they answer a query.
 *
 * The request and the answer follow Cohere's format, which other gateways use too.
 */
import { NextRequest, NextResponse } from 'next/server';
import { gateEndUser } from '@/lib/end-user-billing';
import { withUsageMarkup } from '@/lib/billing/usage-markup';
import type { SubscriptionTier } from '@/lib/entitlements';
import { addGatewayHeaders, handleCorsPreFlight, incrementUsage, logGatewayRequest, validateGatewayRequest } from '@/lib/gateway-middleware';
import { mapProviderErrorToHttpResponse } from '@/lib/gateway-reliability';
import { runGatewayInputPipeline } from '@/lib/gateway/input-guard';
import { promptPayload } from '@/lib/gateway/log-payload';
import { vercelRerank } from '@/lib/providers/vercel-media';
import { vercelModel, vercelModelsOf } from '@/lib/providers/vercel-models';

export const runtime = 'nodejs';
export const maxDuration = 60;

const DEFAULT_MODEL = 'rerank-v5-fast';
const MAX_DOCUMENTS = 1000;
const MAX_BYTES = 2 * 1024 * 1024;

export async function OPTIONS() {
    return handleCorsPreFlight();
}

export async function POST(req: NextRequest) {
    const validation = await validateGatewayRequest(req);
    if (!validation.success) return validation.response;
    const ctx = validation.context;
    const answer = (body: Record<string, unknown>, status = 200) =>
        addGatewayHeaders(NextResponse.json(body, { status }), { requestId: ctx.requestId });
    const refuse = (message: string, error = 'bad_request', status = 400) => answer({ error, message }, status);

    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse('Request body must be a JSON object', 'invalid_json');
    const { query, documents, top_n: topN } = body;
    const model = vercelModel(typeof body.model === 'string' ? body.model : DEFAULT_MODEL);
    if (model?.kind !== 'reranking') return refuse('Unsupported reranking model. GET /v1/rerank lists them.', 'unsupported_model');
    if (typeof query !== 'string' || !query.trim()) return refuse('query must be a non-empty string');
    if (!Array.isArray(documents) || documents.length === 0 || documents.length > MAX_DOCUMENTS
        || documents.some((document) => typeof document !== 'string' || !document.trim())) {
        return refuse(`documents must be 1 to ${MAX_DOCUMENTS} non-empty strings`);
    }
    if (Buffer.byteLength(query) + documents.reduce((total: number, document: string) => total + Buffer.byteLength(document), 0) > MAX_BYTES) {
        return refuse('query and documents must be at most 2 MiB together');
    }
    if (topN !== undefined && (!Number.isInteger(topN) || (topN as number) < 1)) return refuse('top_n must be a positive integer');

    const log = { endpoint: 'rerank', model: model.id, provider: model.provider, };
    const requestPayload = promptPayload(query, { model: model.id, documents: documents.length });
    try {
        const refusal = await gateEndUser(ctx, { bodyUser: body.user, model: model.id });
        if (refusal) {
            const response = refuse(refusal.message, refusal.code, refusal.status);
            if (refusal.retryAfterSeconds != null) response.headers.set('Retry-After', String(refusal.retryAfterSeconds));
            return response;
        }
        // The query goes last: the security check reads the last message, and the project's rules every one.
        const guarded = await runGatewayInputPipeline({
            supabase: ctx.supabase, projectId: ctx.projectId, apiKeyId: ctx.apiKeyId, environment: ctx.environment,
            tier: (ctx.tier || 'free') as SubscriptionTier,
            messages: [...documents as string[], query].map((content) => ({ role: 'user' as const, content })),
        });
        if (!guarded.ok) {
            await logGatewayRequest(ctx, { ...log, requestPayload, status: 'blocked', errorMessage: guarded.message });
            return refuse(guarded.message, guarded.code, guarded.status);
        }
        const safe = guarded.messages.map(({ content }) => content);
        if (safe.length !== documents.length + 1) throw new Error('The input check changed the number of documents');

        const ranked = await vercelRerank(
            model, { query: safe.at(-1)!, documents: safe.slice(0, -1), topN: topN as number | undefined }, { projectId: ctx.projectId },
        );
        const charge = withUsageMarkup(ranked.costUsd);
        await logGatewayRequest(ctx, {
            ...log, requestPayload, status: 'success', promptTokens: ranked.inputTokens, totalTokens: ranked.inputTokens,
            costUsd: charge, providerCostUsd: ranked.costUsd, cencoriChargeUsd: charge, markupPercentage: 0,
            responsePayload: { content: `[${ranked.results.length} documents ranked]` },
        });
        await incrementUsage(ctx, charge);
        return answer({
            object: 'list', model: model.id, provider: model.provider, results: ranked.results,
            usage: { input_tokens: ranked.inputTokens },
        });
    } catch (error) {
        console.error('[Rerank] failed:', error);
        const failure = mapProviderErrorToHttpResponse(error, model.provider, model.id);
        await logGatewayRequest(ctx, { ...log, requestPayload, status: 'error', errorMessage: failure.message });
        const response = refuse(failure.message, failure.error, failure.status);
        if (failure.retryAfter != null) response.headers.set('Retry-After', String(failure.retryAfter));
        return response;
    }
}

export async function GET() {
    return NextResponse.json({
        default_model: DEFAULT_MODEL,
        max_documents: MAX_DOCUMENTS,
        models: vercelModelsOf('reranking').map(({ id, name, provider, description }) => ({ id, name, provider, description })),
    });
}

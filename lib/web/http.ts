import { NextRequest, NextResponse } from 'next/server';
import {
    addGatewayHeaders,
    incrementUsage,
    logGatewayRequest,
    validateGatewayRequest,
    type GatewayContext,
} from '@/lib/gateway-middleware';
import { WebRuntimeError } from './errors';
import { cencoriApiKeyHeader, extractBearerToken, isCencoriApiKey } from '@/lib/api-keys';
import { CLIENT_TOKEN_PREFIX } from '@/lib/embedded/types';
import { webCharge } from './pricing';
import { gateEndUser } from '@/lib/end-user-billing';

export interface WebRouteResult {
    body: unknown;
    status?: number;
    metadata?: Record<string, unknown>;
    /** How many priced units this call used (crawl: pages indexed). Default 1. */
    billableUnits?: number;
}

/** The web tools Tensor's inference route forwards for a signed-in user. */
const TENSOR_WEB_ENDPOINTS = new Set(['web/search', 'web/fetch', 'web/extract']);

/**
 * True when the bearer is something other than a Cencori credential: a key, or an embedded
 * client token. Only then can it be a Tensor sign-in; a key, even a revoked one, gets the
 * gateway's own answer.
 */
function signedInTensorBearer(req: NextRequest): boolean {
    const header = req.headers.get('authorization');
    const token = extractBearerToken(header);
    if (!token || cencoriApiKeyHeader(req.headers)) return false;
    if (token.startsWith(CLIENT_TOKEN_PREFIX)) return false;
    return !isCencoriApiKey(token);
}

export async function runWebRoute(
    req: NextRequest,
    endpoint: string,
    operation: (body: Record<string, unknown>, ctx: GatewayContext) => Promise<WebRouteResult>,
): Promise<Response> {
    // Tensor's agent signs its web tools with the user's Tensor sign-in, not a Cencori key (sign-in
    // stopped issuing those). That call goes through Tensor's inference route, which checks the
    // user's plan and comes back here under Tensor's own key, attributed to the user.
    if (TENSOR_WEB_ENDPOINTS.has(endpoint) && signedInTensorBearer(req)) {
        const { POST } = await import('@/app/api/tensor/inference/v1/[...path]/route');
        return POST(req, { params: Promise.resolve({ path: endpoint.split('/') }) });
    }

    const validation = await validateGatewayRequest(req);
    if (!validation.success) return validation.response;
    const ctx = validation.context;
    const respond = (body: unknown, status: number) =>
        addGatewayHeaders(NextResponse.json(body, { status }), { requestId: ctx.requestId });

    // Kept outside the try so the failure path can still log what was sent.
    let bodyForLog: Record<string, unknown> | null = null;

    try {
        let body: unknown;
        try {
            body = await req.json();
        } catch {
            throw new WebRuntimeError('invalid_json', 'Request body must be valid JSON');
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw new WebRuntimeError('invalid_request', 'Request body must be a JSON object');
        }

        bodyForLog = body as Record<string, unknown>;
        // Priced calls only: a project that charges its customers must name one within their plan.
        if (webCharge(endpoint, 1) > 0) {
            const refusal = await gateEndUser(ctx, { bodyUser: (body as Record<string, unknown>).user });
            if (refusal) {
                const res = respond({ error: refusal.code, message: refusal.message }, refusal.status);
                if (refusal.retryAfterSeconds != null) res.headers.set('Retry-After', String(refusal.retryAfterSeconds));
                return res;
            }
        }
        const result = await operation(body as Record<string, unknown>, ctx);
        // Priced per call (lib/web/pricing.ts); only a successful call is charged.
        const charge = webCharge(endpoint, result.billableUnits ?? 1);
        await logGatewayRequest(ctx, {
            endpoint,
            model: 'cencori-web-v2',
            provider: 'cencori',
            status: 'success',
            costUsd: charge,
            providerCostUsd: 0,
            cencoriChargeUsd: charge,
            markupPercentage: 0,
            metadata: { ...result.metadata, billable_units: result.billableUnits ?? 1 },
            // Without these the console shows a web row with nothing to inspect.
            requestPayload: body as Record<string, unknown>,
            responsePayload: result.body as Record<string, unknown>,
        });
        await incrementUsage(ctx, charge);
        return respond(result.body, result.status ?? 200);
    } catch (error) {
        const runtimeError = error instanceof WebRuntimeError
            ? error
            : new WebRuntimeError('internal_error', error instanceof Error ? error.message : 'Unknown error', 500);
        console.error(`[Cencori Web] ${endpoint} failed:`, error);
        await logGatewayRequest(ctx, {
            endpoint,
            model: 'cencori-web-v2',
            provider: 'cencori',
            status: 'error',
            errorMessage: runtimeError.message,
            metadata: { code: runtimeError.code },
            requestPayload: bodyForLog ?? undefined,
        });
        return respond({
            error: runtimeError.code,
            message: runtimeError.message,
            ...(runtimeError.details ? { details: runtimeError.details } : {}),
        }, runtimeError.status);
    }
}

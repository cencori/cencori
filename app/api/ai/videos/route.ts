import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { addGatewayHeaders, handleCorsPreFlight, logGatewayRequest, validateGatewayRequest } from '@/lib/gateway-middleware';
import { mapProviderErrorToHttpResponse } from '@/lib/gateway-reliability';
import { gateEndUser } from '@/lib/end-user-billing';
import { runGatewayInputPipeline } from '@/lib/gateway/input-guard';
import { promptPayload } from '@/lib/gateway/log-payload';
import { resolveApiKeyModelAccess } from '@/lib/gateway/model-access';
import type { SubscriptionTier } from '@/lib/entitlements';
import { createVideoTask, type VideoImage } from '@/lib/video/bai';
import { keepContext, publicVideo, reserveVideo, settleVideo, videoHoldUsd, videoKey, type VideoRow } from '@/lib/video/jobs';
import { DEFAULT_VIDEO_MODEL, VIDEO_MODELS, VIDEO_PROVIDER, VIDEO_RATIOS, type VideoResolution } from '@/lib/video/models';

const IMAGE_ROLES = ['first_frame', 'last_frame', 'reference_image'] as const;
const MAX_IMAGES = 10;

interface VideoRequest { prompt: string; model: string; images: VideoImage[]; seconds: number; resolution: VideoResolution; ratio: string; audio: boolean; user?: unknown }

/** The request, checked, or what is wrong with it. */
function readRequest(body: Record<string, unknown>): VideoRequest | { error: string; message: string } {
    const bad = (message: string, error = 'invalid_request') => ({ error, message });
    const { prompt, model = DEFAULT_VIDEO_MODEL, images = [], seconds = 5, resolution = '720p', ratio = '16:9', audio = true, user } = body;
    if (typeof prompt !== 'string' || !prompt.trim()) return bad('Missing required field: prompt');
    if (prompt.length > 10_000) return bad('Prompt exceeds maximum length of 10000 characters');
    if (typeof model !== 'string' || !Object.hasOwn(VIDEO_MODELS, model)) return bad(`Unsupported video model. Use one of: ${Object.keys(VIDEO_MODELS).join(', ')}.`, 'unsupported_model');
    const spec = VIDEO_MODELS[model]!;
    if (!Number.isInteger(seconds) || (seconds as number) < spec.minSeconds || (seconds as number) > spec.maxSeconds) return bad(`${model} makes videos of ${spec.minSeconds} to ${spec.maxSeconds} whole seconds.`);
    if (typeof resolution !== 'string' || !Object.hasOwn(spec.rates, resolution)) return bad(`${model} supports resolution ${Object.keys(spec.rates).join(', ')}.`);
    if (!(VIDEO_RATIOS as readonly unknown[]).includes(ratio)) return bad(`ratio must be one of ${VIDEO_RATIOS.join(', ')}.`);
    if (typeof audio !== 'boolean') return bad('audio must be true or false');
    if (body.videos !== undefined || body.video !== undefined) return bad('Reference videos are not supported yet. Use images.');
    if (!Array.isArray(images) || images.length > MAX_IMAGES) return bad(`images must be a list of up to ${MAX_IMAGES}.`);
    const read: VideoImage[] = [];
    for (const image of images as Array<{ url?: unknown; role?: unknown } | null>) {
        const role = image?.role ?? 'reference_image';
        if (typeof image?.url !== 'string' || !/^(https:\/\/|data:image\/)/.test(image.url)) return bad('Each image needs a url starting with https:// or data:image/.');
        if (!(IMAGE_ROLES as readonly unknown[]).includes(role)) return bad(`An image role must be one of ${IMAGE_ROLES.join(', ')}.`);
        read.push({ url: image.url, role: role as VideoImage['role'] });
    }
    return { prompt, model, images: read, seconds: seconds as number, resolution: resolution as VideoResolution, ratio: ratio as string, audio, user };
}

export async function OPTIONS() {
    return handleCorsPreFlight();
}

/** Start a video. It is made in the background: GET /v1/videos/{id} says when it is ready. */
export async function POST(req: NextRequest) {
    const validation = await validateGatewayRequest(req);
    if (!validation.success) return validation.response;
    const ctx = validation.context;
    const reply = (body: unknown, status: number, retryAfter?: number | null) => {
        const response = addGatewayHeaders(NextResponse.json(body, { status }), { requestId: ctx.requestId });
        if (retryAfter != null) response.headers.set('Retry-After', String(retryAfter));
        return response;
    };

    const body: unknown = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return reply({ error: 'invalid_request', message: 'The body must be a JSON object.' }, 400);
    const request = readRequest(body as Record<string, unknown>);
    if ('error' in request) return reply(request, 400);
    const { model, seconds, resolution, ratio } = request;

    const access = resolveApiKeyModelAccess({ allowedModels: ctx.allowedModels, sponsoredModels: ctx.sponsoredModels, provider: VIDEO_PROVIDER, model });
    if (ctx.tensorUserId || !access.allowed) {
        return reply({ error: 'model_not_allowed', message: `This API key may not use ${model}.` }, 403);
    }

    const payload = (prompt: string) => promptPayload(prompt, { model, seconds, resolution, ratio, images: request.images.length });
    const guarded = await runGatewayInputPipeline({
        supabase: ctx.supabase, projectId: ctx.projectId, apiKeyId: ctx.apiKeyId, environment: ctx.environment,
        tier: (ctx.tier || 'free') as SubscriptionTier, messages: [{ role: 'user', content: request.prompt }],
    });
    if (!guarded.ok) {
        await logGatewayRequest(ctx, { endpoint: 'videos/generate', model, provider: VIDEO_PROVIDER, status: 'blocked', errorMessage: guarded.message, requestPayload: payload(request.prompt) });
        return reply({ error: guarded.code, message: guarded.message, reasons: guarded.reasons }, guarded.status);
    }
    const prompt = guarded.messages[0]?.content ?? request.prompt;

    const refusal = await gateEndUser(ctx, { bodyUser: request.user, model });
    if (refusal) return reply({ error: refusal.code, message: refusal.message }, refusal.status, refusal.retryAfterSeconds);

    const key = await videoKey(ctx.supabase, ctx.projectId, ctx.organizationId);
    if (!key) return reply({ error: 'provider_not_configured', message: 'Video generation is not available right now.' }, 503);

    const free = key.own || ctx.fullySponsoredKey || access.billingMode === 'sponsored';
    // Enterprise and business plans are not paid for from credits, so there is nothing to hold.
    const unheld = free || ctx.tier === 'enterprise' || ctx.businessPlanCovered === true;
    const row: VideoRow = {
        id: `video_${randomUUID().replaceAll('-', '')}`, project_id: ctx.projectId, organization_id: ctx.organizationId,
        provider: VIDEO_PROVIDER, upstream_id: null, own_key: key.own, model, seconds, resolution, ratio, status: 'queued',
        hold_usd: unheld ? 0 : videoHoldUsd(model, resolution, seconds), charge_usd: null, error: null,
        request: { context: keepContext(ctx), payload: payload(prompt), free }, created_at: new Date().toISOString(), settled_at: null,
    };
    try {
        const { id, project_id, organization_id, provider, own_key, hold_usd, request: kept } = row;
        if (!await reserveVideo(ctx.supabase, { id, project_id, organization_id, provider, own_key, model, seconds, resolution, ratio, hold_usd, request: kept })) {
            return reply({ error: 'insufficient_credits', message: `This video can cost up to $${hold_usd.toFixed(2)}, more than the credits you have left after videos still being made. Add credits, or make it shorter or smaller.` }, 402);
        }
    } catch (error) {
        console.error('[Videos] Could not reserve:', error);
        return reply({ error: 'video_unavailable', message: 'The video could not be started. Nothing was charged.' }, 503);
    }

    try {
        const task = await createVideoTask(key.apiKey, { ...request, prompt });
        const { error } = await ctx.supabase.from('video_generations').update({ upstream_id: task.id, status: 'in_progress' }).eq('id', row.id);
        if (error) throw new Error(`Could not save the video's id: ${error.message}`);
        return reply(publicVideo({ ...row, upstream_id: task.id, status: 'in_progress' }), 202);
    } catch (error) {
        console.error('[Videos] Could not start:', error);
        const failure = mapProviderErrorToHttpResponse(error, VIDEO_PROVIDER, model);
        await settleVideo(ctx.supabase, row, { status: 'failed', error: failure.message }).catch((settleError) => console.error('[Videos] Could not release the hold:', settleError));
        return reply({ error: failure.error, message: failure.message, provider: failure.provider }, failure.status, failure.retryAfter);
    }
}

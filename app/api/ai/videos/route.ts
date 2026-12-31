import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { addGatewayHeaders, handleCorsPreFlight, logGatewayRequest, validateGatewayRequest } from '@/lib/gateway-middleware';
import { mapProviderErrorToHttpResponse } from '@/lib/gateway-reliability';
import { gateEndUser } from '@/lib/end-user-billing';
import { runGatewayInputPipeline } from '@/lib/gateway/input-guard';
import { promptPayload } from '@/lib/gateway/log-payload';
import { keepsNoText } from '@/lib/gateway/zero-retention';
import { resolveApiKeyModelAccess } from '@/lib/gateway/model-access';
import type { SubscriptionTier } from '@/lib/entitlements';
import { keepContext, publicVideo, reserveVideo, settleVideo, videoHoldUsd, videoKey, watchVideo, type VideoRow } from '@/lib/video/jobs';
import { DEFAULT_VIDEO_MODEL, VIDEO_MODELS, videoProviders, videoResolutions, type VideoProvider, type VideoResolution } from '@/lib/video/models';
import { mayTryNextProvider, VIDEO_CLIENTS } from '@/lib/video/providers';
import type { VideoImage, VideoInput } from '@/lib/video/shared';

const IMAGE_ROLES = ['first_frame', 'last_frame', 'reference_image'] as const;
/** Vercel keeps a job's request in at most 300 KiB, its images included. */
const MAX_INLINE_CHARS = 250_000;

interface VideoRequest extends VideoInput { model: string; user?: unknown }

/** The request, checked, or what is wrong with it. */
function readRequest(body: Record<string, unknown>): VideoRequest | { error: string; message: string } {
    const bad = (message: string, error = 'invalid_request') => ({ error, message });
    const { prompt, model = DEFAULT_VIDEO_MODEL, images = [], videos = [], ratio = '16:9', user } = body;
    if (typeof prompt !== 'string' || !prompt.trim()) return bad('Missing required field: prompt');
    if (prompt.length > 10_000) return bad('Prompt exceeds maximum length of 10000 characters');
    if (typeof model !== 'string' || !Object.hasOwn(VIDEO_MODELS, model)) return bad(`Unsupported video model. Use one of: ${Object.keys(VIDEO_MODELS).join(', ')}.`, 'unsupported_model');
    const spec = VIDEO_MODELS[model]!;
    const seconds = body.seconds ?? spec.defaultSeconds;
    if (!(spec.seconds as unknown[]).includes(seconds)) {
        const lengths = spec.seconds.length > 3 ? `${spec.seconds[0]} to ${spec.seconds.at(-1)} whole` : spec.seconds.join(', ').replace(/, (\d+)$/, ' or $1');
        return bad(`${model} makes videos of ${lengths} seconds.`);
    }
    const resolutions = videoResolutions(spec);
    const resolution = body.resolution ?? (resolutions.includes('720p') ? '720p' : resolutions[0]);
    const canSound = spec.sound !== 'never' && (!spec.soundOnlyAt || spec.soundOnlyAt === resolution);
    const audio = body.audio ?? canSound;
    if (!(resolutions as unknown[]).includes(resolution)) return bad(`${model} supports resolution ${resolutions.join(', ')}.`);
    if (!(spec.ratios as readonly unknown[]).includes(ratio)) return bad(`${model} supports ratio ${spec.ratios.join(', ')}.`);
    if (typeof audio !== 'boolean') return bad('audio must be true or false');
    if (audio && !canSound) return bad(spec.soundOnlyAt ? `${model} makes sound only at ${spec.soundOnlyAt}.` : `${model} makes silent videos. Leave audio out or set it to false.`);
    if (!audio && spec.sound === 'always') return bad(`${model} always makes sound. Leave audio out or set it to true.`);
    if (!Array.isArray(images) || images.length > spec.maxImages) return bad(spec.maxImages ? `images must be a list of up to ${spec.maxImages} for ${model}.` : `${model} makes videos from text only.`);
    if (!Array.isArray(videos) || videos.length > spec.maxVideos) return bad(spec.maxVideos ? `videos must be a list of up to ${spec.maxVideos} for ${model}.` : `${model} does not take reference videos.`);
    const read: VideoImage[] = [];
    for (const image of images as Array<{ url?: unknown; role?: unknown } | null>) {
        const role = image?.role ?? 'reference_image';
        if (typeof image?.url !== 'string' || !/^(https:\/\/|data:image\/)/.test(image.url)) return bad('Each image needs a url starting with https:// or data:image/.');
        if (!(IMAGE_ROLES as readonly unknown[]).includes(role)) return bad(`An image role must be one of ${IMAGE_ROLES.join(', ')}.`);
        if (spec.imageRoles && !spec.imageRoles.includes(role as VideoImage['role'])) return bad(`${model} takes images with the role ${spec.imageRoles.join(' or ')}.`);
        read.push({ url: image.url, role: role as VideoImage['role'] });
    }
    const links: string[] = [];
    for (const video of videos as Array<{ url?: unknown } | null>) {
        if (typeof video?.url !== 'string' || !video.url.startsWith('https://')) return bad('Each reference video needs a url starting with https://.');
        links.push(video.url);
    }
    const frames = read.filter((image) => image.role !== 'reference_image').length;
    if (frames && (frames < read.length || links.length)) return bad('A first or last frame cannot be combined with reference images or videos.');
    if (spec.needs === 'image' && !read.length) return bad(`${model} starts from an image. Send one in images with the role first_frame.`);
    if (spec.needs === 'reference' && !read.length && !links.length) return bad(`${model} needs at least one reference image or video.`);
    if (spec.maxReferences && read.length + links.length > spec.maxReferences) return bad(`${model} takes up to ${spec.maxReferences} reference images and videos together.`);
    if (spec.referenceSeconds && read.length > frames && seconds !== spec.referenceSeconds) return bad(`${model} makes videos of ${spec.referenceSeconds} seconds from reference images.`);
    if (spec.providers[0]!.id === 'vercel' && read.reduce((sum, { url }) => sum + (url.startsWith('data:') ? url.length : 0), 0) > MAX_INLINE_CHARS) {
        return bad(`Images sent inline to ${model} may be 180 KB in total. Send https:// links instead.`);
    }
    return { prompt, model, images: read, videos: links, seconds: seconds as number, resolution: resolution as VideoResolution, ratio: ratio as string, audio, user };
}

/** Start the video with the first provider that takes it. */
async function startWithFirst(choices: Array<{ provider: VideoProvider; model: string; apiKey: string }>, input: VideoInput, idempotencyKey: string): Promise<{ provider: VideoProvider; upstream_id: string }> {
    let first: unknown;
    for (const [index, { provider, model, apiKey }] of choices.entries()) {
        try {
            const { upstreamId } = await VIDEO_CLIENTS[provider].start(apiKey, model, input, idempotencyKey);
            return { provider, upstream_id: upstreamId };
        } catch (error) {
            // The first refusal is the one worth telling: it came from who should have made it.
            first ??= error;
            if (index === choices.length - 1 || !mayTryNextProvider(error)) throw first;
            console.warn(`[Videos] ${provider} would not take a video, asking the next:`, error instanceof Error ? error.message : error);
        }
    }
    throw first;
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
    const { model, seconds, resolution, ratio, audio } = request;
    const { owner } = VIDEO_MODELS[model]!;
    const fromVideo = request.videos.length > 0;

    const access = resolveApiKeyModelAccess({ allowedModels: ctx.allowedModels, sponsoredModels: ctx.sponsoredModels, provider: owner, model });
    if (ctx.tensorUserId || !access.allowed) {
        return reply({ error: 'model_not_allowed', message: `This API key may not use ${model}.` }, 403);
    }

    // Held with the video until it is made, then logged, maybe by another server: left out here or it is kept.
    const payload = (prompt: string) => keepsNoText(ctx.projectId) ? {} : promptPayload(prompt, { model, seconds, resolution, ratio, audio, images: request.images.length, videos: request.videos.length });
    const guarded = await runGatewayInputPipeline({
        supabase: ctx.supabase, projectId: ctx.projectId, apiKeyId: ctx.apiKeyId, environment: ctx.environment,
        tier: (ctx.tier || 'free') as SubscriptionTier, messages: [{ role: 'user', content: request.prompt }],
    });
    if (!guarded.ok) {
        await logGatewayRequest(ctx, { endpoint: 'videos/generate', model, provider: owner, status: 'blocked', errorMessage: guarded.message, requestPayload: payload(request.prompt) });
        return reply({ error: guarded.code, message: guarded.message, reasons: guarded.reasons }, guarded.status);
    }
    const prompt = guarded.messages[0]?.content ?? request.prompt;

    const refusal = await gateEndUser(ctx, { bodyUser: request.user, model });
    if (refusal) return reply({ error: refusal.code, message: refusal.message }, refusal.status, refusal.retryAfterSeconds);

    // A project's own key makes the video or nobody does: Cencori's would cost credits it did not expect.
    const choices: Array<{ provider: VideoProvider; model: string; apiKey: string; own: boolean }> = [];
    for (const { id, model: upstream } of videoProviders(model, fromVideo)) {
        const key = await videoKey(ctx.supabase, id, ctx.projectId, ctx.organizationId);
        if (key) choices.push({ provider: id, model: upstream, ...key });
    }
    const ownChoice = choices.find((choice) => choice.own);
    if (ownChoice) choices.splice(0, choices.length, ownChoice);
    const key = choices[0];
    if (!key) return reply({ error: 'provider_not_configured', message: 'Video generation is not available right now.' }, 503);

    const free = key.own || ctx.fullySponsoredKey || access.billingMode === 'sponsored';
    // Enterprise and business plans are not paid for from credits, so there is nothing to hold.
    const unheld = free || ctx.tier === 'enterprise' || ctx.businessPlanCovered === true;
    const row: VideoRow = {
        id: `video_${randomUUID().replaceAll('-', '')}`, project_id: ctx.projectId, organization_id: ctx.organizationId,
        provider: key.provider, upstream_id: null, own_key: key.own, model, seconds, resolution, ratio, audio, from_video: fromVideo, status: 'queued',
        hold_usd: unheld ? 0 : videoHoldUsd({ model, resolution, seconds, audio, fromVideo }), charge_usd: null, error: null,
        request: { context: keepContext(ctx), payload: payload(prompt), free }, created_at: new Date().toISOString(), settled_at: null,
    };
    try {
        const { id, project_id, organization_id, provider, own_key, hold_usd, request: kept } = row;
        if (!await reserveVideo(ctx.supabase, { id, project_id, organization_id, provider, own_key, model, seconds, resolution, ratio, audio, from_video: fromVideo, hold_usd, request: kept })) {
            return reply({ error: 'insufficient_credits', message: `This video can cost up to $${hold_usd.toFixed(2)}, more than the credits you have left after videos still being made. Add credits, or make it shorter or smaller.${fromVideo ? ' With a reference video, up to 30 seconds of input is held until its real length is known.' : ''}` }, 402);
        }
    } catch (error) {
        console.error('[Videos] Could not reserve:', error);
        return reply({ error: 'video_unavailable', message: 'The video could not be started. Nothing was charged.' }, 503);
    }

    try {
        const started = await startWithFirst(choices, { ...request, prompt }, row.id);
        const { error } = await ctx.supabase.from('video_generations').update({ ...started, status: 'in_progress' }).eq('id', row.id);
        if (error) throw new Error(`Could not save the video's id: ${error.message}`);
        const making: VideoRow = { ...row, ...started, status: 'in_progress' };
        void watchVideo(ctx.supabase, making);
        return reply(publicVideo(making), 202);
    } catch (error) {
        console.error('[Videos] Could not start:', error);
        const failure = mapProviderErrorToHttpResponse(error, owner, model);
        await settleVideo(ctx.supabase, row, { status: 'failed', error: failure.message }).catch((settleError) => console.error('[Videos] Could not release the hold:', settleError));
        return reply({ error: failure.error, message: failure.message, provider: failure.provider }, failure.status, failure.retryAfter);
    }
}

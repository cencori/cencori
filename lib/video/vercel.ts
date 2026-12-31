import { APIError } from 'openai';
import { accountRefusal } from '@/lib/providers/vercel-account';
import { positive, VideoExpiredError, videoFetch, type StartedVideo, type VideoInput, type VideoTask } from '@/lib/video/shared';
import { listedVideoModel, type VideoResolution } from '@/lib/video/models';

/**
 * Vercel AI Gateway's background video jobs: the start and status calls its SDK makes
 * (@ai-sdk/gateway, gateway-video-model.ts). A job that cannot be made is still accepted, and fails
 * when checked. Finished videos stay reachable for about a day.
 */
const BASE_URL = 'https://ai-gateway.vercel.sh/v4/ai/video-model';
const GENERATION_URL = 'https://ai-gateway.vercel.sh/v1/generation';
const SIZE: Record<VideoResolution, string> = { '480p': '864x496', '720p': '1280x720', '768p': '1366x768', '1080p': '1920x1080', '2k': '2560x1440', '4k': '3840x2160' };
/** How long a finished video may wait for its cost before it is charged at the list price. */
const COST_WAIT_MS = 5 * 60_000;

interface Status {
    status?: string;
    error?: string;
    videos?: Array<{ type: 'url'; url: string; mediaType?: string } | { type: 'base64'; data: string; mediaType?: string }>;
    providerMetadata?: Record<string, { usage?: { completion_tokens?: unknown }; generationId?: string; asyncJob?: { completedAt?: number } } | undefined> | null;
}

const headers = (model: string) => ({ 'ai-gateway-protocol-version': '0.0.1', 'ai-gateway-auth-method': 'api-key', 'ai-video-model-specification-version': '4', 'ai-model-id': model });

/** A link, or a data: link's own bytes. */
function file(url: string, mediaType?: string) {
    const inline = /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/.exec(url);
    return inline ? { type: 'file', mediaType: inline[1], data: inline[2] } : { type: 'url', url, ...(mediaType ? { mediaType } : {}) };
}

/** `videoFetch`, with a refusal of Cencori's own account told as an outage. */
async function gatewayFetch(...request: Parameters<typeof videoFetch>): Promise<Response> {
    try {
        return await videoFetch(...request);
    } catch (error) {
        const refusal = error instanceof APIError && error.status ? accountRefusal(error.status, error.message) : null;
        throw refusal ? APIError.generate(503, { error: { message: refusal } }, refusal, new Headers()) : error;
    }
}

export async function start(apiKey: string, model: string, input: VideoInput, idempotencyKey: string): Promise<StartedVideo> {
    const frames = input.images.filter(({ role }) => role !== 'reference_image');
    const references = [
        ...input.images.filter(({ role }) => role === 'reference_image').map(({ url }) => file(url, 'image/*')),
        ...input.videos.map((url) => file(url, 'video/mp4')),
    ];
    const spec = listedVideoModel(model);
    const option = spec?.resolutionOption;
    const response = await gatewayFetch(`${BASE_URL}/start`, apiKey, {
        method: 'POST',
        headers: { ...headers(model), 'idempotency-key': idempotencyKey },
        body: JSON.stringify({
            prompt: input.prompt,
            n: 1,
            aspectRatio: input.ratio,
            ...(option ? {} : { resolution: spec?.sizes?.[input.resolution] ?? SIZE[input.resolution] }),
            duration: input.seconds,
            generateAudio: input.audio,
            providerOptions: option ? { [option.vendor]: { [option.key]: option.values[input.resolution] } } : {},
            ...(frames.length ? { frameImages: frames.map(({ url, role }) => ({ image: file(url), frameType: role })) } : {}),
            ...(references.length ? { inputReferences: references } : {}),
        }),
    });
    const { operation } = await response.json() as { operation?: unknown };
    if (!operation) throw new Error('Video provider returned no job');
    return { upstreamId: JSON.stringify(operation) };
}

/** A finished job's answer can carry the whole file, up to 24 MB, so it is given longer than most. */
async function status(apiKey: string, model: string, upstreamId: string): Promise<Status> {
    const response = await gatewayFetch(`${BASE_URL}/status`, apiKey, { method: 'POST', headers: headers(model), body: JSON.stringify({ operation: JSON.parse(upstreamId) }) }, 120_000);
    return await response.json() as Status;
}

/** What a finished video cost, which only its own record says. Undefined until that is written. */
async function reportedCost(apiKey: string, generationId: string | undefined): Promise<number | undefined> {
    if (!generationId) return undefined;
    try {
        const response = await videoFetch(`${GENERATION_URL}?id=${encodeURIComponent(generationId)}`, apiKey, {}, 15_000);
        return positive((await response.json() as { data?: { total_cost?: unknown } }).data?.total_cost);
    } catch (error) {
        console.warn('[Videos] Could not read what a video cost:', error instanceof Error ? error.message : error);
        return undefined;
    }
}

export async function check(apiKey: string, model: string, upstreamId: string): Promise<VideoTask> {
    const job = await status(apiKey, model, upstreamId);
    if (job.status === 'completed') {
        const tokens = positive(job.providerMetadata?.[model.split('/')[0]!]?.usage?.completion_tokens);
        if (!listedVideoModel(model)) return { status: 'completed', tokens };
        const gateway = job.providerMetadata?.gateway;
        const costUsd = await reportedCost(apiKey, gateway?.generationId);
        if (costUsd === undefined && Date.now() - (gateway?.asyncJob?.completedAt ?? 0) < COST_WAIT_MS) return { status: 'in_progress' };
        return { status: 'completed', tokens, costUsd };
    }
    if (job.status === 'error' || job.status === 'cancelled') {
        return { status: 'failed', error: job.error?.replace(/^Video generation failed:\s*/, '') || 'The video could not be made.' };
    }
    return { status: 'in_progress' };
}

export async function content(apiKey: string, model: string, upstreamId: string): Promise<Response> {
    const video = (await status(apiKey, model, upstreamId)).videos?.[0];
    if (!video) throw new VideoExpiredError('No file in the finished job');
    if (video.type === 'base64') {
        const bytes = Buffer.from(video.data, 'base64');
        return new Response(bytes, { headers: { 'Content-Type': video.mediaType ?? 'video/mp4', 'Content-Length': String(bytes.length) } });
    }
    // The link is signed for this one video, so it is asked for without our key.
    const response = await fetch(video.url, { signal: AbortSignal.timeout(300_000), cache: 'no-store' });
    if ([403, 404, 410].includes(response.status)) throw new VideoExpiredError(`The link answered ${response.status}`);
    if (!response.ok) throw new Error(`The finished video could not be read (${response.status})`);
    return response;
}

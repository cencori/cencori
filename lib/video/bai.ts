import { APIError } from 'openai';
import { positive, VideoExpiredError, videoFetch, type StartedVideo, type VideoInput, type VideoTask } from '@/lib/video/shared';

const BASE_URL = 'https://api.b.ai/v1/videos';
/** B.AI's credits to the dollar. */
const POINTS_PER_USD = 1_000_000;

export function readTask(raw: unknown): VideoTask {
    const task = raw as {
        status?: string; error?: { message?: string } | null;
        metadata?: { billing_status?: string; billing_details?: { actual_usage?: { quantities?: { tokens?: unknown } } | null; calculation?: { cost_usd?: unknown; points?: unknown } | null } };
    };
    const billing = task?.metadata?.billing_details;
    // It can only be downloaded once B.AI has also settled its price. Until then, and for
    // `unknown`, B.AI says to keep asking.
    const status = task?.status === 'failed' ? 'failed'
        : task?.status === 'completed' && task.metadata?.billing_status === 'settled' ? 'completed' : 'in_progress';
    const points = positive(billing?.calculation?.points);
    return {
        status,
        tokens: positive(billing?.actual_usage?.quantities?.tokens),
        // `points` is what left the balance; `cost_usd` is that before B.AI's discounts.
        costUsd: points ? points / POINTS_PER_USD : positive(billing?.calculation?.cost_usd),
        ...(status === 'failed' ? { error: task.error?.message ?? 'The video could not be made.' } : {}),
    };
}

export async function start(apiKey: string, model: string, input: VideoInput): Promise<StartedVideo> {
    const response = await videoFetch(BASE_URL, apiKey, {
        method: 'POST',
        body: JSON.stringify({
            model,
            content: [
                { type: 'text', text: input.prompt },
                ...input.images.map(({ url, role }) => ({ type: 'image_url', image_url: { url }, role })),
                ...input.videos.map((url) => ({ type: 'video_url', video_url: { url }, role: 'reference_video' })),
            ],
            duration: input.seconds,
            resolution: input.resolution,
            ratio: input.ratio,
            generate_audio: input.audio,
            watermark: false,
        }),
    });
    const { id } = await response.json() as { id?: string };
    if (!id) throw new Error('Video provider returned no task id');
    return { upstreamId: id };
}

export async function check(apiKey: string, _model: string, upstreamId: string): Promise<VideoTask> {
    return readTask(await (await videoFetch(`${BASE_URL}/${encodeURIComponent(upstreamId)}`, apiKey, {}, 20_000)).json());
}

export async function content(apiKey: string, _model: string, upstreamId: string): Promise<Response> {
    try {
        return await videoFetch(`${BASE_URL}/${encodeURIComponent(upstreamId)}/content`, apiKey, {}, 300_000);
    } catch (error) {
        if (error instanceof APIError && (error.status === 404 || error.status === 410)) throw new VideoExpiredError(error.message);
        throw error;
    }
}

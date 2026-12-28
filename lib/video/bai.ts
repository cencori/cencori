import { APIError } from 'openai';
import type { VideoResolution } from '@/lib/video/models';

const BASE_URL = 'https://api.b.ai/v1/videos';

export interface VideoImage { url: string; role: 'first_frame' | 'last_frame' | 'reference_image' }

export interface VideoTask {
    id: string;
    status: 'in_progress' | 'completed' | 'failed';
    /** Video tokens billed, once it is finished. */
    tokens?: number;
    /** What B.AI took for it, its discounts included. */
    costUsd?: number;
    error?: string;
}

async function request(apiKey: string, path: string, init: RequestInit = {}, timeoutMs = 45_000): Promise<Response> {
    const response = await fetch(`${BASE_URL}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${apiKey}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
        signal: AbortSignal.timeout(timeoutMs),
        cache: 'no-store',
    });
    if (!response.ok) {
        const body = await response.json().catch(() => undefined) as { error?: { message?: string } } | undefined;
        // The same error the chat providers raise, so refusals are reported the same way.
        throw APIError.generate(response.status, body, body?.error?.message ?? 'Video request failed', response.headers);
    }
    return response;
}

const positive = (value: unknown): number | undefined => {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : undefined;
};

export function readVideoTask(raw: unknown): VideoTask {
    const task = raw as {
        id?: string; status?: string; error?: { message?: string } | null;
        metadata?: { billing_status?: string; billing_details?: { actual_usage?: { quantities?: { tokens?: unknown } } | null; calculation?: { cost_usd?: unknown } | null } };
    };
    if (!task?.id) throw new Error('Video provider returned no task id');
    const billing = task.metadata?.billing_details;
    // It can only be downloaded once B.AI has also settled its price. Until then, and for
    // `unknown`, B.AI says to keep asking.
    const status = task.status === 'failed' ? 'failed'
        : task.status === 'completed' && task.metadata?.billing_status === 'settled' ? 'completed' : 'in_progress';
    return {
        id: task.id,
        status,
        tokens: positive(billing?.actual_usage?.quantities?.tokens),
        costUsd: positive(billing?.calculation?.cost_usd),
        ...(status === 'failed' ? { error: task.error?.message ?? 'The video could not be made.' } : {}),
    };
}

export async function createVideoTask(apiKey: string, input: {
    model: string; prompt: string; images: VideoImage[]; seconds: number; resolution: VideoResolution; ratio: string; audio: boolean;
}): Promise<VideoTask> {
    const response = await request(apiKey, '', {
        method: 'POST',
        body: JSON.stringify({
            model: input.model,
            content: [
                { type: 'text', text: input.prompt },
                ...input.images.map(({ url, role }) => ({ type: 'image_url', image_url: { url }, role })),
            ],
            duration: input.seconds,
            resolution: input.resolution,
            ratio: input.ratio,
            generate_audio: input.audio,
            watermark: false,
        }),
    });
    return readVideoTask(await response.json());
}

export async function getVideoTask(apiKey: string, id: string): Promise<VideoTask> {
    return readVideoTask(await (await request(apiKey, `/${encodeURIComponent(id)}`, {}, 20_000)).json());
}

/** The finished MP4, streamed. */
export async function getVideoContent(apiKey: string, id: string): Promise<Response> {
    return request(apiKey, `/${encodeURIComponent(id)}/content`, {}, 300_000);
}

import { APIError } from 'openai';
import type { VideoResolution } from '@/lib/video/models';

export interface VideoImage { url: string; role: 'first_frame' | 'last_frame' | 'reference_image' }

export interface VideoInput {
    prompt: string;
    images: VideoImage[];
    /** Links to reference videos. */
    videos: string[];
    seconds: number;
    resolution: VideoResolution;
    ratio: string;
    audio: boolean;
}

export interface VideoTask {
    status: 'in_progress' | 'completed' | 'failed';
    /** Video tokens billed, once it is finished, from providers that count them. */
    tokens?: number;
    /** What the provider took for it, its discounts included, when it says. */
    costUsd?: number;
    error?: string;
}

/** A provider's own id for a video, as kept in `upstream_id`. Never shown to callers. */
export interface StartedVideo { upstreamId: string }

/** The provider no longer has the file: they keep a finished video for about a day. */
export class VideoExpiredError extends Error {}

export async function videoFetch(url: string, apiKey: string, init: RequestInit = {}, timeoutMs = 45_000): Promise<Response> {
    const response = await fetch(url, {
        ...init,
        headers: { Authorization: `Bearer ${apiKey}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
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

export const positive = (value: unknown): number | undefined => {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : undefined;
};

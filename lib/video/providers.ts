import { APIError } from 'openai';
import * as bai from '@/lib/video/bai';
import * as vercel from '@/lib/video/vercel';
import type { VideoProvider } from '@/lib/video/models';
import type { StartedVideo, VideoInput, VideoTask } from '@/lib/video/shared';

interface VideoClient {
    start(apiKey: string, model: string, input: VideoInput, idempotencyKey: string): Promise<StartedVideo>;
    check(apiKey: string, model: string, upstreamId: string): Promise<VideoTask>;
    /** The finished MP4, streamed. */
    content(apiKey: string, model: string, upstreamId: string): Promise<Response>;
}

export const VIDEO_CLIENTS: Record<VideoProvider, VideoClient> = { bai, vercel };

/**
 * Whether another provider may be asked after this error. Only when this one answered that it is
 * not taking the job (its key, its balance, its limits, a request too big for it, an outage). A bad
 * request would be refused everywhere, and after a timeout the video may be being made already.
 */
export function mayTryNextProvider(error: unknown): boolean {
    const status = error instanceof APIError ? error.status : undefined;
    return status !== undefined && ([401, 402, 403, 404, 413, 429].includes(status) || status >= 500);
}

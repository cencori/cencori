/**
 * Videos API: make videos from text, images and reference videos.
 *
 * A video takes one to several minutes, so it is made in the background: `create` starts it, `wait`
 * returns when it is ready, and `download` gives you the MP4. `generate` is `create` and `wait` in one.
 *
 * @example
 *   const video = await cencori.videos.generate({ prompt: 'Gentle waves on a Lagos beach at sunrise' });
 *   await writeFile('video.mp4', Buffer.from(await cencori.videos.download(video.id)));
 */

import type { CencoriConfig } from '../types';
import { CencoriError } from '../errors';
import { apiErrorCode, apiErrorMessage, fetchWithRetry } from '../utils';

export type VideoResolution = '480p' | '720p' | '1080p' | '4k';
export type VideoRatio = '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '21:9';
export type VideoStatus = 'queued' | 'in_progress' | 'completed' | 'failed';

export interface VideoImageInput {
    /** An https:// link, or a data:image/ URL. */
    url: string;
    /** What the image is for. Default: `reference_image`. Frames cannot be combined with references. */
    role?: 'first_frame' | 'last_frame' | 'reference_image';
}

export interface CreateVideoParams {
    /** What the video shows, up to 10,000 characters. */
    prompt: string;
    /** Default: `seedance-2.6-flash`. */
    model?: string;
    /** Length in whole seconds. Each model has its own range. */
    seconds?: number;
    /** Default: `720p`. */
    resolution?: VideoResolution;
    /** Default: `16:9`. */
    ratio?: VideoRatio;
    /** Whether the video has sound. Default: true. */
    audio?: boolean;
    images?: VideoImageInput[];
    /** Reference videos: https:// links, up to 30 seconds in total. */
    videos?: Array<{ url: string }>;
    /** Your customer's id, for end-user billing and limits. */
    user?: string;
}

/** A video, as the API returns it. */
export interface Video {
    id: string;
    object: 'video';
    model: string;
    status: VideoStatus;
    /** Unix seconds. */
    created_at: number;
    completed_at: number | null;
    seconds: number;
    resolution: VideoResolution;
    ratio: VideoRatio;
    audio: boolean;
    /** What it cost, once it is over. A failed video costs 0. */
    cost_usd: number | null;
    /** Where the MP4 is, once it is ready. It needs your API key: use `download`. */
    content_url: string | null;
    error: { message: string } | null;
}

export interface WaitForVideoOptions {
    /** How often to check. Default: 5000. */
    intervalMs?: number;
    /** When to stop waiting. The video goes on being made. Default: 20 minutes. */
    timeoutMs?: number;
    signal?: AbortSignal;
    /** Called with the video every time it is checked. */
    onUpdate?: (video: Video) => void;
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        const stop = () => { clearTimeout(timer); reject(signal?.reason ?? new Error('Aborted')); };
        if (signal?.aborted) return reject(signal.reason ?? new Error('Aborted'));
        const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
        signal?.addEventListener('abort', stop, { once: true });
    });
}

export class VideosNamespace {
    constructor(private config: Required<CencoriConfig>) {}

    /**
     * Start a video. Each call makes, and charges for, a new one, so it is never retried for you:
     * if you have an id, use `get` or `wait`.
     */
    async create(params: CreateVideoParams): Promise<Video> {
        return (await this.send(fetch, '/v1/videos', { method: 'POST', body: JSON.stringify(params) })).json() as Promise<Video>;
    }

    /** How a video is going. */
    async get(videoId: string, options: { signal?: AbortSignal } = {}): Promise<Video> {
        return (await this.send(fetchWithRetry, `/v1/videos/${encodeURIComponent(videoId)}`, { signal: options.signal })).json() as Promise<Video>;
    }

    /** Wait until a video is ready. Throws `video_failed` if it could not be made, and `video_timeout` if it takes too long. */
    async wait(videoId: string, options: WaitForVideoOptions = {}): Promise<Video> {
        const { intervalMs = 5000, timeoutMs = 20 * 60_000, signal, onUpdate } = options;
        const until = Date.now() + timeoutMs;
        for (;;) {
            const video = await this.get(videoId, { signal });
            onUpdate?.(video);
            if (video.status === 'completed') return video;
            if (video.status === 'failed') throw new CencoriError(video.error?.message ?? 'The video could not be made.', undefined, 'video_failed', { errorBody: video });
            if (Date.now() + intervalMs > until) throw new CencoriError(`Video ${videoId} is still being made. Call wait again to go on waiting.`, undefined, 'video_timeout', { errorBody: video });
            await pause(intervalMs, signal);
        }
    }

    /** Start a video and wait until it is ready. */
    async generate(params: CreateVideoParams, options?: WaitForVideoOptions): Promise<Video> {
        const video = await this.create(params);
        return this.wait(video.id, options);
    }

    /** The finished MP4. Cencori does not keep it, so download it soon after it is made. */
    async download(videoId: string, options: { signal?: AbortSignal } = {}): Promise<ArrayBuffer> {
        return (await this.send(fetchWithRetry, `/v1/videos/${encodeURIComponent(videoId)}/content`, { signal: options.signal })).arrayBuffer();
    }

    private async send(fetcher: (url: string, init: RequestInit) => Promise<Response>, path: string, init: RequestInit): Promise<Response> {
        const response = await fetcher(`${this.config.baseUrl}${path}`, {
            ...init,
            headers: {
                'Cencori-Api-Key': this.config.apiKey,
                ...(init.body ? { 'Content-Type': 'application/json' } : {}),
                ...this.config.headers,
            },
        });
        if (response.ok) return response;
        const body: unknown = await response.json().catch(() => null);
        throw new CencoriError(apiErrorMessage(body, `Video request failed with status ${response.status}`), response.status, apiErrorCode(body), { errorBody: body });
    }
}

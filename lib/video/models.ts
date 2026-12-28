/**
 * The video models behind POST /v1/videos, what each can make, and what it costs.
 *
 * ByteDance's Seedance through B.AI, which bills "video tokens": width x height x frames / 1024.
 * Rates are USD per 1M of them, without a reference video (this endpoint takes none), from
 * docs.b.ai/llmservice/video-models/pricing (read 2026-12-28). Its limited-time discounts are not
 * modelled, the same as its chat models.
 */
export const VIDEO_RESOLUTIONS = ['480p', '720p', '1080p', '4k'] as const;
export type VideoResolution = typeof VIDEO_RESOLUTIONS[number];
export const VIDEO_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'] as const;

export interface VideoModel {
    minSeconds: number;
    maxSeconds: number;
    /** USD per 1M video tokens, for each resolution the model makes. */
    rates: Partial<Record<VideoResolution, number>>;
}

export const VIDEO_MODELS: Record<string, VideoModel> = {
    'seedance-2.6': { minSeconds: 4, maxSeconds: 30, rates: { '720p': 11.7, '1080p': 12.8, '4k': 5.2 } },
    'seedance-2.6-flash': { minSeconds: 4, maxSeconds: 30, rates: { '480p': 5.2, '720p': 4.7, '1080p': 4.2 } },
    'seedance-2.0-mini': { minSeconds: 4, maxSeconds: 15, rates: { '480p': 3.5, '720p': 3.5 } },
};

export const DEFAULT_VIDEO_MODEL = 'seedance-2.6-flash';
export const VIDEO_PROVIDER = 'bai';

/** The most pixels a frame has at each resolution, whatever its shape. */
const PIXELS: Record<VideoResolution, number> = { '480p': 864 * 496, '720p': 1280 * 720, '1080p': 1920 * 1088, '4k': 3840 * 2176 };
const FRAMES_PER_SECOND = 24;

/** Video tokens a clip uses. A 4 second 480p clip was billed 40,594 (measured 2026-12-28); this says 40,595. */
export function videoTokens(resolution: VideoResolution, seconds: number): number {
    return Math.ceil(PIXELS[resolution] * (FRAMES_PER_SECOND * seconds + 1) / 1024);
}

/** The provider's price for `tokens` video tokens. */
export function videoCostUsd(model: string, resolution: VideoResolution, tokens: number): number {
    const rate = VIDEO_MODELS[model]?.rates[resolution];
    if (rate === undefined) throw new Error(`No price for ${model} at ${resolution}`);
    return tokens * rate / 1_000_000;
}

/** Price of one second at the resolution a request gets when it names none. */
export function videoPricePerSecond(model: string): number | null {
    const rate = VIDEO_MODELS[model]?.rates['720p'];
    return rate === undefined ? null : PIXELS['720p'] * FRAMES_PER_SECOND / 1024 * rate / 1_000_000;
}

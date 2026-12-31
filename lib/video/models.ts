/**
 * The video models behind POST /v1/videos: who makes each, what it can make, and what it costs.
 *
 * Seedance is billed in "video tokens": width x height x frames / 1024, a reference video's seconds
 * counted with the output's, at a lower rate when there is one. Veo is billed by the second, more
 * with sound. Rates are list prices read 2026-12-28 from docs.b.ai/llmservice/video-models/pricing
 * and ai-gateway.vercel.sh/v1/models; limited-time discounts are not modelled.
 */
import { LISTED_VIDEO_MODELS } from '@/lib/video/listed';

export const VIDEO_RESOLUTIONS = ['480p', '720p', '768p', '1080p', '2k', '4k'] as const;
export type VideoResolution = typeof VIDEO_RESOLUTIONS[number];
export type VideoProvider = 'bai' | 'vercel';

/** What decides the price of a video. */
export interface VideoShape {
    model: string;
    resolution: VideoResolution;
    seconds: number;
    audio: boolean;
    /** Made from a reference video. */
    fromVideo: boolean;
}

export interface VideoModel {
    /** The catalog provider it is listed under. */
    owner: string;
    /** For the ones the catalog lists from here. */
    name?: string;
    description?: string;
    /** Who can make it, first choice first, and the id each knows it by. */
    providers: Array<{ id: VideoProvider; model: string }>;
    /** The lengths it makes, in whole seconds. */
    seconds: number[];
    defaultSeconds: number;
    ratios: readonly string[];
    maxImages: number;
    /** The one length it makes from reference images, when that is narrower. */
    referenceSeconds?: number;
    maxVideos: number;
    /** What its images may be, when not everything. */
    imageRoles?: ReadonlyArray<'first_frame' | 'last_frame' | 'reference_image'>;
    /** What it cannot start without. */
    needs?: 'image' | 'reference';
    /** The most images and videos together. */
    maxReferences?: number;
    /** Sound that cannot be switched off, or on. */
    sound?: 'always' | 'never';
    /** The one resolution it can make sound at. */
    soundOnlyAt?: VideoResolution;
    /** Frame sizes to ask for, where they differ from the usual ones. */
    sizes?: Partial<Record<VideoResolution, string>>;
    /** The maker's own setting for the resolution, sent instead of a frame size. */
    resolutionOption?: { vendor: string; key: string; values: Partial<Record<VideoResolution, string>> };
    /** Charge what the provider says it cost, not the list price. */
    billsReportedCost?: boolean;
    /** USD per 1M video tokens: without, and with, a reference video. */
    tokenRates?: Partial<Record<VideoResolution, [without: number, withVideo: number]>>;
    /** USD per second: silent, and with sound. */
    secondRates?: Partial<Record<VideoResolution, [silent: number, sound: number]>>;
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const SEEDANCE_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'] as const;
const seedance = (model: string, to: number, maxImages: number, maxVideos: number, tokenRates: VideoModel['tokenRates']): VideoModel => ({
    owner: 'bai', providers: [{ id: 'bai', model }, { id: 'vercel', model: `bytedance/${model}` }],
    seconds: range(4, to), defaultSeconds: 5, ratios: SEEDANCE_RATIOS, maxImages, maxVideos, tokenRates,
});
const veo = (model: string, maxImages: number, secondRates: VideoModel['secondRates']): VideoModel => ({
    owner: 'google', providers: [{ id: 'vercel', model: `google/${model}` }],
    seconds: [4, 6, 8], defaultSeconds: 8, ratios: ['16:9', '9:16'], maxImages, referenceSeconds: 8, maxVideos: 0, secondRates,
});

export const VIDEO_MODELS: Record<string, VideoModel> = {
    'seedance-2.6': seedance('seedance-2.6', 30, 10, 5, { '720p': [11.7, 7], '1080p': [12.8, 7.7], '4k': [5.2, 3.2] }),
    'seedance-2.6-flash': seedance('seedance-2.6-flash', 30, 10, 5, { '480p': [5.2, 3.2], '720p': [4.7, 2.8], '1080p': [4.2, 2.5] }),
    'seedance-2.0-mini': seedance('seedance-2.0-mini', 15, 9, 3, { '480p': [3.5, 2.1], '720p': [3.5, 2.1] }),
    'veo-3.1': veo('veo-3.1-generate-001', 3, { '720p': [0.2, 0.4], '1080p': [0.2, 0.4], '4k': [0.4, 0.6] }),
    'veo-3.1-fast': veo('veo-3.1-fast-generate-001', 3, { '720p': [0.1, 0.15], '1080p': [0.1, 0.15], '4k': [0.3, 0.35] }),
    'veo-3.1-lite': veo('veo-3.1-lite-generate-001', 0, { '720p': [0.03, 0.05], '1080p': [0.05, 0.08] }),
    ...LISTED_VIDEO_MODELS,
};

const BY_UPSTREAM_ID = new Map(Object.values(LISTED_VIDEO_MODELS).map((model) => [model.providers[0]!.model, model]));

/** A model listed only from Vercel, by Vercel's id. */
export const listedVideoModel = (upstream: string): VideoModel | undefined => BY_UPSTREAM_ID.get(upstream);

export const DEFAULT_VIDEO_MODEL = 'seedance-2.6-flash';

export function videoResolutions(model: VideoModel): string[] {
    return Object.keys(model.tokenRates ?? model.secondRates ?? {});
}

/**
 * Who to ask for a video, in order. With a reference video Vercel comes first: B.AI bills Seedance
 * 2.6 Flash those at 1.5 times its published rate (86,867 tokens, $0.41 against $0.28, measured
 * 2026-12-28), and Vercel bills the published one.
 */
export function videoProviders(model: string, fromVideo: boolean): VideoModel['providers'] {
    const providers = VIDEO_MODELS[model]!.providers;
    return fromVideo ? [...providers].reverse() : providers;
}

/** The most pixels a frame has at each resolution, whatever its shape. */
const PIXELS: Record<VideoResolution, number> = { '480p': 864 * 496, '720p': 1280 * 720, '768p': 1366 * 768, '1080p': 1920 * 1088, '2k': 2560 * 1440, '4k': 3840 * 2176 };
const FRAMES_PER_SECOND = 24;
/** The most seconds of reference video a request may have, all of them together. */
export const MAX_REFERENCE_SECONDS = 30;

/** Video tokens for `seconds` of video, input and output together. Measured: 4 s at 480p billed 40,594, and 4 s from a 5 s clip 90,814. */
export function videoTokens(resolution: VideoResolution, seconds: number): number {
    return Math.ceil(PIXELS[resolution] * (FRAMES_PER_SECOND * seconds + 1) / 1024);
}

/** The list price of a video. `tokens` is what the provider counted, for models billed that way. */
export function videoCostUsd(video: VideoShape, tokens?: number): number {
    const spec = VIDEO_MODELS[video.model];
    const perSecond = spec?.secondRates?.[video.resolution];
    if (perSecond) return video.seconds * perSecond[video.audio ? 1 : 0];
    const perToken = spec?.tokenRates?.[video.resolution];
    if (!perToken) throw new Error(`No price for ${video.model} at ${video.resolution}`);
    return (tokens ?? videoTokens(video.resolution, video.seconds)) * perToken[video.fromVideo ? 1 : 0] / 1_000_000;
}

/**
 * The most a video can cost. A reference video's length is only known once it is billed, and what
 * is behind its link can change, so it counts as the longest one allowed.
 */
export function videoMaxCostUsd(video: VideoShape): number {
    return videoCostUsd(video, videoTokens(video.resolution, video.seconds + (video.fromVideo ? MAX_REFERENCE_SECONDS : 0)));
}

/** Price of one second with sound for the catalog: at 720p, or the smallest it makes. */
export function videoPricePerSecond(model: string): number | null {
    const spec = VIDEO_MODELS[model];
    if (!spec) return null;
    const token = spec.tokenRates?.['720p'];
    return token ? PIXELS['720p'] * FRAMES_PER_SECOND / 1024 * token[0] / 1_000_000 : (spec.secondRates?.['720p'] ?? Object.values(spec.secondRates ?? {})[0])?.[1] ?? null;
}

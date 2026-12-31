import type { VideoModel, VideoResolution } from '@/lib/video/models';

/**
 * Video models offered only through Vercel AI Gateway. Limits are the ones its guides and the makers
 * publish, read 2026-12-31 (vercel.com/docs/ai-gateway/modalities/video-generation and the model
 * pages). Rates are Vercel's list prices, used to hold credits and to show; the charge is what
 * Vercel says the video cost.
 *
 * Left out: Kling's motion-control models and Topaz's upscalers, which work on a video they are given
 * and don't fit this API, and bfl/flux-3-video, which has no published price.
 */
type Rates = NonNullable<VideoModel['secondRates']>;
type Limits = Partial<VideoModel> & Pick<VideoModel, 'seconds'>;

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const FIVE = ['16:9', '9:16', '1:1', '4:3', '3:4'] as const;
const SIX = [...FIVE, '21:9'] as const;
const THREE = ['16:9', '9:16', '1:1'] as const;
/** One price, with or without sound. */
const flat = (rates: Partial<Record<VideoResolution, number>>): Rates =>
    Object.fromEntries(Object.entries(rates).map(([resolution, usd]) => [resolution, [usd, usd]]));

function video(name: string, vercelId: string, owner: string, description: string, limits: Limits): VideoModel {
    return {
        name, owner, description, providers: [{ id: 'vercel', model: vercelId }], billsReportedCost: true,
        defaultSeconds: limits.seconds.includes(5) ? 5 : limits.seconds[0]!, ratios: ['16:9'], maxImages: 0, maxVideos: 0, ...limits,
    };
}

const FRAMES = { maxImages: 2, imageRoles: ['first_frame', 'last_frame'] } as const satisfies Partial<VideoModel>;
/** Starts from an image, whose shape the video takes. */
const FROM_IMAGE = { maxImages: 1, imageRoles: ['first_frame'], needs: 'image' } as const satisfies Partial<VideoModel>;
const FROM_REFERENCES = { maxImages: 5, maxVideos: 3, maxReferences: 5, imageRoles: ['reference_image'], needs: 'reference' } as const satisfies Partial<VideoModel>;

const wan = (name: string, id: string, description: string, limits: Limits) =>
    video(name, `alibaba/${id}`, 'qwen', description, { sizes: { '480p': '832x480' }, ...limits });
const seedance = (name: string, id: string, description: string, limits: Limits) =>
    video(name, `bytedance/${id}`, 'bytedance', description, { ratios: SIX, ...limits });
const grok = (name: string, id: string, description: string, limits: Partial<VideoModel>) =>
    video(name, `spacexai/${id}`, 'xai', description, { seconds: range(1, 15), ratios: FIVE, sound: 'always', ...limits });
/** Kling sells two qualities by name rather than by size: standard is 720p and professional 1080p. */
const klingModes = (name: string, id: string, description: string, limits: Limits) =>
    video(name, `klingai/${id}`, 'klingai', description, {
        ratios: THREE, resolutionOption: { vendor: 'klingai', key: 'mode', values: { '720p': 'std', '1080p': 'pro' } }, ...limits,
    });

export const LISTED_VIDEO_MODELS: Record<string, VideoModel> = {
    'happywan': wan('HappyWan', 'happywan', 'Alibaba video model with sound, from text, 2 to 45 seconds', { seconds: range(2, 45), ratios: SIX, secondRates: flat({ '480p': 0.05, '720p': 0.1, '1080p': 0.2 }) }),
    'happywan-prime': wan('HappyWan Prime', 'happywan-prime', 'Faster HappyWan, from text, 2 to 45 seconds', { seconds: range(2, 45), ratios: SIX, secondRates: flat({ '480p': 0.068, '720p': 0.14, '1080p': 0.28 }) }),
    'wan-v2.5-t2v-preview': wan('Wan 2.5 Text to Video', 'wan-v2.5-t2v-preview', 'Wan 2.5 video with sound from text, 5 or 10 seconds', { seconds: [5, 10], sound: 'always', secondRates: flat({ '480p': 0.05, '720p': 0.1, '1080p': 0.15 }) }),
    'wan-v2.6-t2v': wan('Wan 2.6 Text to Video', 'wan-v2.6-t2v', 'Wan 2.6 video from text, 5, 10 or 15 seconds', { seconds: [5, 10, 15], secondRates: flat({ '720p': 0.1, '1080p': 0.15 }) }),
    'wan-v2.6-i2v': wan('Wan 2.6 Image to Video', 'wan-v2.6-i2v', 'Brings an image to life with Wan 2.6, 2 to 15 seconds', { seconds: range(2, 15), ...FROM_IMAGE, secondRates: flat({ '720p': 0.1, '1080p': 0.15 }) }),
    'wan-v2.6-i2v-flash': wan('Wan 2.6 Image to Video Flash', 'wan-v2.6-i2v-flash', 'Faster, cheaper Wan 2.6 from an image, 2 to 15 seconds', { seconds: range(2, 15), ...FROM_IMAGE, secondRates: flat({ '720p': 0.05, '1080p': 0.075 }) }),
    'wan-v2.6-r2v': wan('Wan 2.6 Reference to Video', 'wan-v2.6-r2v', 'Wan 2.6 video from reference images and clips, 2 to 10 seconds', { seconds: range(2, 10), ...FROM_REFERENCES, secondRates: flat({ '720p': 0.1, '1080p': 0.15 }) }),
    'wan-v2.6-r2v-flash': wan('Wan 2.6 Reference to Video Flash', 'wan-v2.6-r2v-flash', 'Faster, cheaper Wan 2.6 from references, 2 to 10 seconds', { seconds: range(2, 10), ...FROM_REFERENCES, secondRates: flat({ '720p': 0.05, '1080p': 0.075 }) }),
    'wan-v2.7-t2v': wan('Wan 2.7 Text to Video', 'wan-v2.7-t2v', 'Wan 2.7 video with sound from text, 2 to 15 seconds', { seconds: range(2, 15), ratios: FIVE, sound: 'always', secondRates: flat({ '720p': 0.1, '1080p': 0.15 }) }),
    'wan-v2.7-r2v': wan('Wan 2.7 Reference to Video', 'wan-v2.7-r2v', 'Wan 2.7 video with sound from reference images and clips, 2 to 10 seconds', { seconds: range(2, 10), ratios: FIVE, sound: 'always', ...FROM_REFERENCES, secondRates: flat({ '720p': 0.1, '1080p': 0.15 }) }),
    'wan-v3.0-video': wan('Wan 3.0 Video', 'wan-v3.0-video', 'Wan 3.0 video from text, images or clips, 2 to 30 seconds', { seconds: range(2, 30), ratios: FIVE, maxImages: 10, maxVideos: 5, secondRates: flat({ '480p': 0.05, '720p': 0.1, '1080p': 0.2 }) }),
    'wan-v3.0-video-prime': wan('Wan 3.0 Video Prime', 'wan-v3.0-video-prime', 'Faster Wan 3.0 video from text, images or clips, 2 to 30 seconds', { seconds: range(2, 30), ratios: FIVE, maxImages: 10, maxVideos: 5, secondRates: flat({ '480p': 0.068, '720p': 0.14, '1080p': 0.28 }) }),

    'seedance-2.0': seedance('Seedance 2.0', 'seedance-2.0', 'ByteDance video with sound, 4 to 15 seconds, up to 4K', { seconds: range(4, 15), maxImages: 9, maxVideos: 3, tokenRates: { '480p': [7, 4.3], '720p': [7, 4.3], '1080p': [7.7, 4.7], '4k': [4, 2.4] } }),
    'seedance-2.0-fast': seedance('Seedance 2.0 Fast', 'seedance-2.0-fast', 'Faster Seedance 2.0, 4 to 15 seconds, up to 720p', { seconds: range(4, 15), maxImages: 9, maxVideos: 3, tokenRates: { '480p': [5.6, 3.3], '720p': [5.6, 3.3] } }),
    'seedance-2.5': seedance('Seedance 2.5', 'seedance-2.5', 'ByteDance video with sound, 4 to 30 seconds, up to 4K', { seconds: range(4, 30), maxImages: 30, maxVideos: 10, tokenRates: { '480p': [10.7, 6.4], '720p': [10.7, 6.4], '1080p': [11.7, 7], '4k': [4.7, 2.9] } }),
    'seedance-2.5-flash': seedance('Seedance 2.5 Flash', 'seedance-2.5-flash', 'Faster, cheaper Seedance 2.5, 4 to 30 seconds, up to 720p', { seconds: range(4, 30), maxImages: 10, maxVideos: 5, tokenRates: { '480p': [7, 4.3], '720p': [7, 4.3] } }),
    'seedance-v1.0-pro': seedance('Seedance 1.0 Pro', 'seedance-v1.0-pro', 'Silent Seedance video, 2 to 12 seconds, up to 1080p', { seconds: range(2, 12), sound: 'never', ...FRAMES, secondRates: flat({ '480p': 0.0243, '720p': 0.0515, '1080p': 0.1224 }) }),
    'seedance-v1.0-pro-fast': seedance('Seedance 1.0 Pro Fast', 'seedance-v1.0-pro-fast', 'Silent, very low-cost Seedance video, 2 to 12 seconds', { seconds: range(2, 12), sound: 'never', maxImages: 1, imageRoles: ['first_frame'], secondRates: flat({ '480p': 0.0097, '720p': 0.0206, '1080p': 0.049 }) }),

    'kling-4.5-preview': video('Kling 4.5 Preview', 'klingai/kling-4.5-preview', 'klingai', 'Kling 4.5 draft video with sound, 3 to 45 seconds, at 480p', { seconds: range(3, 45), sound: 'always', ...FRAMES, secondRates: flat({ '480p': 0.066 }) }),
    'kling-4.0': video('Kling 4.0', 'klingai/kling-4.0', 'klingai', 'Kling video with sound, 3 to 30 seconds, up to 4K', { seconds: range(3, 30), ratios: SIX, sound: 'always', ...FRAMES, secondRates: flat({ '720p': 0.157, '1080p': 0.235, '4k': 0.549 }) }),
    'kling-4.0-flash': video('Kling 4.0 Flash', 'klingai/kling-4.0-flash', 'klingai', 'Faster Kling 4.0 with sound, 3 to 20 seconds, at 720p', { seconds: range(3, 20), ratios: SIX, sound: 'always', maxImages: 1, imageRoles: ['first_frame'], secondRates: flat({ '720p': 0.094 }) }),
    'kling-v3.0-t2v': klingModes('Kling 3.0 Text to Video', 'kling-v3.0-t2v', 'Kling 3.0 video from text, 3 to 15 seconds', { seconds: range(3, 15), secondRates: { '720p': [0.168, 0.252], '1080p': [0.224, 0.336] } }),
    'kling-v3.0-i2v': klingModes('Kling 3.0 Image to Video', 'kling-v3.0-i2v', 'Kling 3.0 video from an image, 3 to 15 seconds', { seconds: range(3, 15), ...FROM_IMAGE, secondRates: { '720p': [0.168, 0.252], '1080p': [0.224, 0.336] } }),
    'kling-v2.6-t2v': klingModes('Kling 2.6 Text to Video', 'kling-v2.6-t2v', 'Kling 2.6 video from text, 5 or 10 seconds, with sound at 1080p', { seconds: [5, 10], soundOnlyAt: '1080p', secondRates: { '720p': [0.042, 0.042], '1080p': [0.07, 0.14] } }),
    'kling-v2.6-i2v': klingModes('Kling 2.6 Image to Video', 'kling-v2.6-i2v', 'Kling 2.6 video from an image, 5 or 10 seconds, with sound at 1080p', { seconds: [5, 10], soundOnlyAt: '1080p', ...FROM_IMAGE, secondRates: { '720p': [0.042, 0.042], '1080p': [0.07, 0.14] } }),
    'kling-v2.5-turbo-t2v': klingModes('Kling 2.5 Turbo Text to Video', 'kling-v2.5-turbo-t2v', 'Silent Kling 2.5 video from text, 5 or 10 seconds', { seconds: [5, 10], sound: 'never', secondRates: flat({ '720p': 0.042, '1080p': 0.07 }) }),
    'kling-v2.5-turbo-i2v': klingModes('Kling 2.5 Turbo Image to Video', 'kling-v2.5-turbo-i2v', 'Silent Kling 2.5 video from an image, 5 or 10 seconds', { seconds: [5, 10], sound: 'never', ...FROM_IMAGE, secondRates: flat({ '720p': 0.042, '1080p': 0.07 }) }),

    'grok-imagine-video': grok('Grok Imagine Video', 'grok-imagine-video', 'xAI video with sound, 1 to 15 seconds, up to 720p', { maxImages: 1, imageRoles: ['first_frame'], secondRates: flat({ '480p': 0.05, '720p': 0.07 }) }),
    'grok-imagine-video-1.5': grok('Grok Imagine Video 1.5', 'grok-imagine-video-1.5', 'xAI video with sound, 1 to 15 seconds, up to 1080p', { ...FRAMES, secondRates: flat({ '480p': 0.08, '720p': 0.14, '1080p': 0.25 }) }),
    'grok-imagine-video-1.5-lite': grok('Grok Imagine Video 1.5 Lite', 'grok-imagine-video-1.5-lite', 'Low-cost xAI video with sound, 1 to 15 seconds', { maxImages: 1, imageRoles: ['first_frame'], secondRates: flat({ '480p': 0.02, '720p': 0.03, '1080p': 0.14 }) }),

    'muse-video-2.0': video('Muse Video 2.0', 'meta/muse-video-2.0', 'meta', 'Meta video with sound from text, images or clips, 4 to 30 seconds, at 720p', { seconds: range(4, 30), sound: 'always', maxImages: 20, maxVideos: 5, imageRoles: ['reference_image'], secondRates: flat({ '720p': 0.08 }) }),
    // It ignores a size and makes its own default, so the resolution goes as MiniMax's option.
    'minimax-h3': video('MiniMax H3', 'minimax/minimax-h3', 'minimax', 'MiniMax video from text, images or clips, 4 to 15 seconds, up to 2K', { seconds: range(4, 15), ratios: SIX, sound: 'always', maxImages: 9, maxVideos: 3, resolutionOption: { vendor: 'minimax', key: 'resolution', values: { '768p': '768P', '2k': '2K' } }, secondRates: flat({ '768p': 0.08, '2k': 0.13 }) }),
    'minimax-h3-max': video('MiniMax H3 Max', 'minimax/minimax-h3-max', 'minimax', 'MiniMax video with sound from text or a first frame, 5 to 15 seconds', { seconds: range(5, 15), ratios: SIX, sound: 'always', ...FRAMES, resolutionOption: { vendor: 'minimax', key: 'resolution', values: { '480p': '480P', '768p': '768P' } }, secondRates: flat({ '480p': 0.05, '768p': 0.08 }) }),
    // Only the size whose cost was checked: 5 seconds took $0.45, which is not a rate Vercel lists.
    'flux-3.1-video': video('FLUX 3.1 Video', 'bfl/flux-3.1-video', 'bfl', 'Black Forest Labs video with sound from text, 5 to 20 seconds, at 720p', { seconds: range(5, 20), sound: 'always', secondRates: flat({ '720p': 0.09 }) }),
    'heygen-video-1': video('HeyGen Video 1', 'heygen/heygen-video-1', 'heygen', 'HeyGen video with sound from text, 5 to 15 seconds, up to 1080p', { seconds: range(5, 15), sound: 'always', resolutionOption: { vendor: 'heygen', key: 'resolution', values: { '480p': '480p', '768p': '768p', '1080p': '1080p' } }, secondRates: flat({ '480p': 0.02, '768p': 0.035, '1080p': 0.075 }) }),
};

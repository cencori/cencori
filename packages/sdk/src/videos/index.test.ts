import { afterEach, describe, expect, it, vi } from 'vitest';
import { VideosNamespace } from './index';

const video = (status: string, extra = {}) => Response.json({ id: 'video_1', object: 'video', status, error: null, ...extra });
const client = () => new VideosNamespace({ apiKey: 'csk_test', baseUrl: 'https://cencori.com', headers: {} });

afterEach(() => vi.restoreAllMocks());

describe('videos', () => {
    it('starts a video, waits for it and downloads it', async () => {
        const spy = vi.spyOn(global, 'fetch')
            .mockResolvedValueOnce(video('in_progress')).mockResolvedValueOnce(video('in_progress')).mockResolvedValueOnce(video('completed', { cost_usd: 0.1 }))
            .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])));
        const seen: string[] = [];
        const done = await client().generate({ prompt: 'Waves', seconds: 5 }, { intervalMs: 1, onUpdate: ({ status }) => seen.push(status) });
        expect(done).toMatchObject({ id: 'video_1', cost_usd: 0.1 });
        expect(seen).toEqual(['in_progress', 'completed']);
        expect(new Uint8Array(await client().download('video_1'))).toEqual(new Uint8Array([1, 2, 3]));
        expect(spy.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${url}`)).toEqual([
            'POST https://cencori.com/v1/videos', 'GET https://cencori.com/v1/videos/video_1', 'GET https://cencori.com/v1/videos/video_1', 'GET https://cencori.com/v1/videos/video_1/content',
        ]);
        expect(spy.mock.calls[0]![1]!.headers).toMatchObject({ 'Cencori-Api-Key': 'csk_test' });
    });

    it('never sends a start twice, which would make two videos', async () => {
        const spy = vi.spyOn(global, 'fetch').mockImplementation(async () => Response.json({ error: 'video_unavailable', message: 'Busy' }, { status: 503 }));
        await expect(client().create({ prompt: 'Waves' })).rejects.toMatchObject({ code: 'video_unavailable', statusCode: 503, message: 'Busy' });
        expect(spy).toHaveBeenCalledOnce();
    });

    it('says why a video failed, when it takes too long, and stops when told', async () => {
        const spy = vi.spyOn(global, 'fetch').mockImplementation(async () => video('failed', { error: { message: 'Unsafe' } }));
        await expect(client().wait('video_1')).rejects.toMatchObject({ code: 'video_failed', message: 'Unsafe' });
        spy.mockImplementation(async () => video('in_progress'));
        await expect(client().wait('video_1', { intervalMs: 5, timeoutMs: 1 })).rejects.toMatchObject({ code: 'video_timeout' });
        const stop = new AbortController();
        setTimeout(() => stop.abort(new Error('stopped')), 5);
        await expect(client().wait('video_1', { intervalMs: 5000, signal: stop.signal })).rejects.toThrow('stopped');
    });
});

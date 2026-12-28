// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoGenerator } from './video-generator';

const video = (status: string, extra = {}) => Response.json({ id: 'video_1', status, error: null, ...extra });
let root: Root, box: HTMLElement;
const fetcher = vi.fn();

beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('fetch', fetcher.mockReset());
    URL.createObjectURL = vi.fn(() => 'blob:clip');
    URL.revokeObjectURL = vi.fn();
    box = document.body.appendChild(document.createElement('div'));
    root = createRoot(box);
});
afterEach(async () => { await act(async () => root.unmount()); box.remove(); vi.unstubAllGlobals(); });

const submit = () => act(async () => { box.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });

describe('VideoGenerator', () => {
    it('makes a video through the given route, survives one lost check, and plays it', async () => {
        fetcher.mockResolvedValueOnce(video('in_progress')).mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(video('completed')).mockResolvedValueOnce(new Response('mp4'));
        const done = vi.fn();
        await act(async () => root.render(<VideoGenerator endpoint="/api/videos" intervalMs={5} defaultPrompt=" Waves " seconds={5} onComplete={done} />));
        await submit();
        await settle();
        expect(box.querySelector('video')?.getAttribute('src')).toBe('blob:clip');
        expect(box.querySelector('a')?.getAttribute('download')).toBe('video_1.mp4');
        expect(done).toHaveBeenCalledOnce();
        expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/api/videos', '/api/videos/video_1', '/api/videos/video_1', '/api/videos/video_1/content']);
        expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toEqual({ prompt: 'Waves', seconds: 5, ratio: '16:9' });
        await act(async () => root.render(null));
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:clip');
    });

    it('says why it could not', async () => {
        fetcher.mockResolvedValueOnce(Response.json({ error: 'insufficient_credits', message: 'Add credits.' }, { status: 402 }));
        const failed = vi.fn();
        await act(async () => root.render(<VideoGenerator defaultPrompt="Waves" onError={failed} />));
        await submit();
        await settle();
        expect(box.querySelector('[role=alert]')?.textContent).toBe('Add credits.');
        expect(failed).toHaveBeenCalledWith({ code: 'insufficient_credits', message: 'Add credits.' });
    });

    it('shows the message of an error that has only a code beside it', async () => {
        fetcher.mockResolvedValueOnce(Response.json({ error: 'Missing API key.', code: 'missing_api_key' }, { status: 401 }));
        const failed = vi.fn();
        await act(async () => root.render(<VideoGenerator defaultPrompt="Waves" onError={failed} />));
        await submit();
        await settle();
        expect(failed).toHaveBeenCalledWith({ code: 'missing_api_key', message: 'Missing API key.' });
    });

    it('does not send an empty prompt', async () => {
        await act(async () => root.render(<VideoGenerator />));
        expect(box.querySelector('button')!.disabled).toBe(true);
        await submit();
        expect(fetcher).not.toHaveBeenCalled();
    });
});

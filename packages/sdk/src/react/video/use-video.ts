/**
 * useVideo
 *
 * Start a video, follow it, and get a link a <video> element can play. For your own UI;
 * <VideoGenerator /> is built on it.
 *
 *   const { generate, status, src, error } = useVideo({ endpoint: '/api/videos' });
 *
 * `endpoint` is a route in your app that forwards to https://api.cencori.com/v1/videos with your
 * key. Every request makes a paid video, so that route should check who is asking.
 *
 * Deps: react.
 */

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CreateVideoParams, Video } from '../../videos';

export interface UseVideoOptions {
    /** Your route in front of the Videos API. Default: `/api/videos`. */
    endpoint?: string;
    /** Cencori API key. Leave it out when `endpoint` is your own route, and never ship a secret key to a browser. */
    apiKey?: string;
    /** More headers to send. */
    headers?: Record<string, string>;
    /** How often to check on the video. Default: 5000. */
    intervalMs?: number;
    onComplete?: (video: Video, file: Blob) => void;
    onError?: (error: VideoError) => void;
}

export interface VideoError { code: string; message: string }

export interface UseVideoResult {
    /** Start a video. A video already being followed is let go (it is still made, and charged). */
    generate: (params: CreateVideoParams) => Promise<void>;
    /** Follow a video started earlier, for example after the page was reloaded. */
    resume: (videoId: string) => Promise<void>;
    /** Stop following and clear everything. */
    reset: () => void;
    status: 'idle' | 'making' | 'ready' | 'failed';
    video: Video | null;
    /** A link to the finished file, for `<video src>`. */
    src: string | null;
    error: VideoError | null;
}

/** Checks in a row that may fail before giving up: a phone losing signal should not lose the video. */
const MISSES_ALLOWED = 5;

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});

class RequestError extends Error {
    constructor(readonly code: string, message: string, readonly status: number) { super(message); }
}

export function useVideo(options: UseVideoOptions = {}): UseVideoResult {
    // Read when used, so new callbacks or headers never restart anything.
    const latest = useRef(options);
    latest.current = options;
    const job = useRef<AbortController | null>(null);
    const url = useRef<string | null>(null);
    const [state, setState] = useState<Pick<UseVideoResult, 'status' | 'video' | 'src' | 'error'>>({ status: 'idle', video: null, src: null, error: null });

    const letGo = useCallback(() => {
        job.current?.abort();
        job.current = null;
        if (url.current) URL.revokeObjectURL(url.current);
        url.current = null;
    }, []);
    useEffect(() => letGo, [letGo]);

    const send = useCallback(async (path: string, signal: AbortSignal, body?: unknown): Promise<Response> => {
        const { endpoint = '/api/videos', apiKey, headers } = latest.current;
        const response = await fetch(`${endpoint.replace(/\/$/, '')}${path}`, {
            method: body ? 'POST' : 'GET',
            headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(apiKey ? { 'Cencori-Api-Key': apiKey } : {}), ...headers },
            body: body ? JSON.stringify(body) : undefined,
            signal,
        });
        if (response.ok) return response;
        const data = await response.json().catch(() => null) as { error?: unknown; message?: unknown } | null;
        throw new RequestError(typeof data?.error === 'string' ? data.error : 'request_failed', typeof data?.message === 'string' ? data.message : `Request failed with status ${response.status}`, response.status);
    }, []);

    const follow = useCallback(async (begin: (signal: AbortSignal) => Promise<Video>) => {
        letGo();
        const control = new AbortController();
        const { signal } = control;
        job.current = control;
        setState({ status: 'making', video: null, src: null, error: null });
        try {
            let video = await begin(signal);
            let misses = 0;
            while (!signal.aborted && video.status !== 'completed') {
                if (video.status === 'failed') throw new RequestError('video_failed', video.error?.message ?? 'The video could not be made.', 0);
                const current = video;
                setState((before) => ({ ...before, video: current }));
                await wait(latest.current.intervalMs ?? 5000, signal);
                if (signal.aborted) return;
                try {
                    video = await (await send(`/${encodeURIComponent(video.id)}`, signal)).json() as Video;
                    misses = 0;
                } catch (error) {
                    const refused = error instanceof RequestError && error.status >= 400 && error.status < 500 && error.status !== 429;
                    if (refused || ++misses > MISSES_ALLOWED) throw error;
                }
            }
            const file = await (await send(`/${encodeURIComponent(video.id)}/content`, signal)).blob();
            if (signal.aborted) return;
            url.current = URL.createObjectURL(file);
            setState({ status: 'ready', video, src: url.current, error: null });
            latest.current.onComplete?.(video, file);
        } catch (caught) {
            if (signal.aborted) return;
            const error = { code: caught instanceof RequestError ? caught.code : 'network_error', message: caught instanceof Error ? caught.message : 'Network error' };
            setState((before) => ({ ...before, status: 'failed', error }));
            latest.current.onError?.(error);
        }
    }, [letGo, send]);

    const generate = useCallback((params: CreateVideoParams) => follow(async (signal) => await (await send('', signal, params)).json() as Video), [follow, send]);
    const resume = useCallback((videoId: string) => follow(async (signal) => await (await send(`/${encodeURIComponent(videoId)}`, signal)).json() as Video), [follow, send]);
    const reset = useCallback(() => {
        letGo();
        setState({ status: 'idle', video: null, src: null, error: null });
    }, [letGo]);

    return { ...state, generate, resume, reset };
}

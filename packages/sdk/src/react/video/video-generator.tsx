/**
 * VideoGenerator
 *
 * A prompt box that makes a video: type, wait, play, download. Embed it in your own product.
 *
 * Usage:
 *   <VideoGenerator endpoint="/api/videos" seconds={5} onComplete={(video) => save(video.id)} />
 *
 * Deps: react, tailwindcss.
 */

'use client';

import { useEffect, useId, useState } from 'react';
import type { CreateVideoParams, Video } from '../../videos';
import { AlertCircle, Loader2 } from '../icons';
import { useVideo, type UseVideoOptions } from './use-video';

export interface VideoGeneratorProps extends Omit<UseVideoOptions, 'onComplete'>, Omit<CreateVideoParams, 'prompt'> {
    /** What the prompt box starts with. */
    defaultPrompt?: string;
    placeholder?: string;
    /** The text on the button. Default: `Make video`. */
    buttonLabel?: string;
    /** Let people pick the shape. Default: true. */
    showRatio?: boolean;
    onComplete?: (video: Video, file: Blob) => void;
    className?: string;
}

const SHAPES = [['16:9', 'Landscape'], ['9:16', 'Portrait']] as const;

function useSecondsSince(running: boolean): number {
    const [seconds, setSeconds] = useState(0);
    useEffect(() => {
        if (!running) return;
        const from = Date.now();
        setSeconds(0);
        const timer = setInterval(() => setSeconds(Math.floor((Date.now() - from) / 1000)), 1000);
        return () => clearInterval(timer);
    }, [running]);
    return seconds;
}

export function VideoGenerator({
    endpoint, apiKey, headers, intervalMs, onComplete, onError,
    defaultPrompt = '', placeholder = 'Describe the video', buttonLabel = 'Make video', showRatio = true, className,
    model, seconds, resolution, ratio: initialRatio = '16:9', audio, images, videos, user,
}: VideoGeneratorProps) {
    const id = useId();
    const [prompt, setPrompt] = useState(defaultPrompt);
    const [ratio, setRatio] = useState(initialRatio);
    const { generate, status, video, src, error } = useVideo({ endpoint, apiKey, headers, intervalMs, onComplete, onError });
    const making = status === 'making';
    const elapsed = useSecondsSince(making);
    const ready = prompt.trim().length > 0 && !making;

    return (
        <form
            className={['flex flex-col gap-3', className].filter(Boolean).join(' ')}
            onSubmit={(event) => {
                event.preventDefault();
                if (ready) void generate({ prompt: prompt.trim(), model, seconds, resolution, ratio, audio, images, videos, user });
            }}
        >
            <label htmlFor={id} className="sr-only">Describe the video</label>
            <textarea
                id={id}
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder={placeholder}
                maxLength={10_000}
                rows={3}
                disabled={making}
                className="w-full resize-y rounded-lg border border-neutral-300 bg-white p-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-500 focus-visible:border-neutral-900 disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100 dark:focus-visible:border-neutral-300"
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
                {showRatio ? (
                    <select
                        aria-label="Shape"
                        value={ratio}
                        disabled={making}
                        onChange={(event) => setRatio(event.target.value as typeof ratio)}
                        className="rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                    >
                        {SHAPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        {!SHAPES.some(([value]) => value === initialRatio) && <option value={initialRatio}>{initialRatio}</option>}
                    </select>
                ) : <span />}
                <button
                    type="submit"
                    disabled={!ready}
                    className="inline-flex items-center justify-center rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-100"
                >
                    {buttonLabel}
                </button>
            </div>

            <div aria-live="polite">
                {making && (
                    <p className="flex items-center gap-2 text-sm text-neutral-600 dark:text-neutral-400">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Making your video. This usually takes one to three minutes.</span>
                        <span aria-hidden="true" className="tabular-nums">{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}</span>
                    </p>
                )}
                {status === 'failed' && error && (
                    <p role="alert" className="flex items-start gap-2 text-sm text-red-700 dark:text-red-400">
                        <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                        <span>{error.message}</span>
                    </p>
                )}
            </div>

            {src && (
                <figure className="flex flex-col gap-2">
                    <video src={src} controls playsInline loop className="max-h-[70vh] w-full rounded-lg bg-black" />
                    <figcaption>
                        <a href={src} download={`${video?.id ?? 'video'}.mp4`} className="text-sm font-medium text-neutral-900 underline underline-offset-4 dark:text-neutral-100">Download</a>
                    </figcaption>
                </figure>
            )}
        </form>
    );
}

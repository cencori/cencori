/**
 * Speech-to-Text core.
 *
 * Shared transcriber with provider dispatch. Each provider is normalized down
 * to one result: text + a billable audio duration + optional segments/words
 * (with speaker labels where the provider supports diarization).
 *
 * The gateway concerns (input guard, pricing, output guard, logging, usage)
 * stay in the route — this lib is purely "transcribe this audio with this
 * provider and give me a normalized result".
 *
 * Providers:
 *   - openai      whisper-1              verbose_json (duration + segments)
 *   - deepgram    nova-3                 metadata.duration + words + diarization
 *   - assemblyai  assemblyai-universal   async upload→create→poll + diarization
 *   - spitch      spitch-stt             African languages, sentence timestamps
 *   - elevenlabs  scribe_v3 / scribe_v2  word timestamps + diarization
 */

import type { GatewayContext } from '@/lib/gateway-middleware';
import { decryptApiKey } from '@/lib/encryption';
import { ProviderError } from '@/lib/providers/errors';
import { vercelTranscribe } from '@/lib/providers/vercel-media';
import { vercelModel, vercelModelsOf } from '@/lib/providers/vercel-models';
import { audioDurationSeconds } from './duration';

export type STTProvider = 'openai' | 'deepgram' | 'assemblyai' | 'spitch' | 'groq' | 'elevenlabs';

/** Those, or the maker of a model reached through Vercel. */
export type TranscriptionProvider = STTProvider | (string & {});

export interface TranscribeRequest {
    file: File;
    /** Provider is inferred from `model` when omitted (default: openai). */
    provider?: TranscriptionProvider;
    model?: string;
    /** ISO language hint. Spitch uses it as the target language. */
    language?: string;
    prompt?: string;
    temperature?: number;
    /** Request speaker labels where the provider supports it. */
    diarize?: boolean;
}

export interface TranscriptSegment {
    start: number;
    end: number;
    text: string;
    speaker?: string;
}

export interface TranscriptWord {
    start: number;
    end: number;
    word: string;
    speaker?: string;
}

export interface TranscriptionResult {
    text: string;
    /** Billable audio duration in seconds, always derived from provider data. */
    durationSeconds: number;
    language?: string;
    segments?: TranscriptSegment[];
    words?: TranscriptWord[];
    /** What the call cost, for models billed that way. */
    costUsd?: number;
    provider: TranscriptionProvider;
    model: string;
    usesByok?: boolean;
}

/** Thrown for caller-fixable problems so the route can map to a 4xx. */
export class TranscribeRequestError extends Error {
    constructor(
        public readonly code: string,
        message: string,
        public readonly status: number = 400,
    ) {
        super(message);
        this.name = 'TranscribeRequestError';
    }
}

export const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // 25MB, matches the OpenAI limit

// ── Model registry ──────────────────────────────────────────────

interface ModelInfo {
    provider: TranscriptionProvider;
    description: string;
    diarization: boolean;
    /** Reached through Vercel, and billed what it says each call cost. */
    listed?: true;
}

export const STT_MODELS: Record<string, ModelInfo> = {
    'whisper-1': { provider: 'openai', description: 'OpenAI Whisper', diarization: false },
    'nova-3': { provider: 'deepgram', description: 'Deepgram Nova-3 (fast, diarization)', diarization: true },
    'assemblyai-universal': { provider: 'assemblyai', description: 'AssemblyAI Universal (long-form, diarization)', diarization: true },
    'spitch-stt': { provider: 'spitch', description: 'Spitch STT — Yoruba, Hausa, Igbo, English, Amharic', diarization: false },
    'scribe_v3': { provider: 'elevenlabs', description: 'ElevenLabs Scribe v3 (99 languages, diarization)', diarization: true },
    'scribe_v2': { provider: 'elevenlabs', description: 'ElevenLabs Scribe v2 (diarization)', diarization: true },
    // Groq serves these on its free developer plan, which bills nothing — but
    // the free tier was retired 2026-09-23, so they bill like any other model
    // and need model_pricing rows (none exist yet) or transcription 503s.
    'whisper-large-v3': { provider: 'groq', description: 'Whisper Large v3 on Groq — highest accuracy', diarization: false },
    'whisper-large-v3-turbo': { provider: 'groq', description: 'Whisper Large v3 Turbo on Groq — fastest', diarization: false },
    ...Object.fromEntries(vercelModelsOf('transcription').map(({ id, provider, description }): [string, ModelInfo] =>
        [id, { provider, description, diarization: false, listed: true }])),
};

export function listTranscriptionModels() {
    return Object.entries(STT_MODELS).map(([id, info]) => ({
        id,
        provider: info.provider,
        description: info.description,
        diarization: info.diarization,
    }));
}

/**
 * Resolve and validate provider + model without transcribing, so the route can
 * fetch per-minute pricing before the billable provider call.
 */
export function resolveProviderModel(req: Pick<TranscribeRequest, 'provider' | 'model'>): {
    provider: TranscriptionProvider;
    model: string;
} {
    const model = req.model ?? 'whisper-1';
    const info = STT_MODELS[model];
    if (!info) {
        throw new TranscribeRequestError('bad_request', `Unsupported transcription model: ${model}`);
    }
    const provider = req.provider ?? info.provider;
    if (provider !== info.provider) {
        throw new TranscribeRequestError('bad_request', `Model ${model} belongs to provider ${info.provider}, not ${provider}`);
    }
    return { provider, model };
}

// ── Provider key resolution ─────────────────────────────────────

const ENV_KEYS: Record<STTProvider, string | undefined> = {
    openai: process.env.OPENAI_API_KEY,
    deepgram: process.env.DEEPGRAM_API_KEY,
    assemblyai: process.env.ASSEMBLYAI_API_KEY,
    spitch: process.env.SPITCH_API_KEY,
    groq: process.env.GROQ_API_KEY,
    elevenlabs: process.env.ELEVENLABS_API_KEY,
};

async function getProviderKey(ctx: GatewayContext, provider: STTProvider): Promise<{ key: string; usesByok: boolean } | null> {
    const { data: providerKey } = await ctx.supabase
        .from('provider_keys')
        .select('encrypted_key, is_active')
        .eq('project_id', ctx.projectId)
        .eq('provider', provider)
        .eq('is_active', true)
        .maybeSingle();

    if (providerKey?.encrypted_key) {
        return { key: decryptApiKey(providerKey.encrypted_key, ctx.organizationId), usesByok: true };
    }
    const key = ENV_KEYS[provider];
    return key ? { key, usesByok: false } : null;
}

// ── Public entry point ──────────────────────────────────────────

export async function transcribeAudio(ctx: GatewayContext, req: TranscribeRequest): Promise<TranscriptionResult> {
    if (!req.file || typeof (req.file as File).arrayBuffer !== 'function') {
        throw new TranscribeRequestError('bad_request', 'Audio file is required');
    }
    if (req.file.size > MAX_AUDIO_BYTES) {
        throw new TranscribeRequestError('bad_request', 'File size exceeds maximum of 25MB');
    }

    const { provider, model } = resolveProviderModel(req);
    if (STT_MODELS[model].listed) return transcribeListed(ctx, provider, model, req);

    const providerKey = await getProviderKey(ctx, provider as STTProvider);
    if (!providerKey) {
        throw new TranscribeRequestError('provider_not_configured', `No ${provider} API key configured`, 400);
    }
    const apiKey = providerKey.key;

    const diarize = req.diarize === true && STT_MODELS[model].diarization;

    let result: TranscriptionResult;
    switch (provider) {
        case 'openai':
            result = await transcribeOpenAI(apiKey, model, req);
            break;
        case 'deepgram':
            result = await transcribeDeepgram(apiKey, model, req, diarize);
            break;
        case 'assemblyai':
            result = await transcribeAssemblyAI(apiKey, model, req, diarize);
            break;
        case 'spitch':
            result = await transcribeSpitch(apiKey, model, req);
            break;
        case 'elevenlabs':
            result = await transcribeElevenLabs(apiKey, model, req, diarize);
            break;
        case 'groq':
            // Groq serves the OpenAI transcription API verbatim — same multipart
            // form, same verbose_json response — so the OpenAI adapter is reused
            // against a different base URL rather than duplicated.
            result = await transcribeOpenAICompatible('groq', GROQ_TRANSCRIBE_URL, apiKey, model, req);
            break;
        default:
            throw new TranscribeRequestError('bad_request', `Unsupported provider: ${provider}`);
    }

    // Billing is fail-closed: without a real duration we cannot price the call.
    if (!Number.isFinite(result.durationSeconds) || result.durationSeconds <= 0) {
        throw new TranscribeRequestError('provider_error', `${provider} did not return a billable audio duration`, 502);
    }
    return { ...result, usesByok: providerKey.usesByok };
}

async function transcribeListed(ctx: GatewayContext, provider: string, id: string, req: TranscribeRequest): Promise<TranscriptionResult> {
    const model = vercelModel(id)!;
    const audio = await req.file.arrayBuffer();
    const heard = await vercelTranscribe(model, { audio, mediaType: audioContentType(req.file) }, { projectId: ctx.projectId })
        .catch((error: unknown) => {
            if (!(error instanceof ProviderError)) throw error;
            const status = error.status && error.status >= 400 && error.status < 500 && error.status !== 429 ? 400 : error.status === 429 ? 429 : 502;
            throw new TranscribeRequestError('provider_error', error.message, status);
        });
    const seconds = heard.seconds ?? audioDurationSeconds(audio) ?? (heard.segments.at(-1)?.end || 0);
    return {
        text: heard.text,
        language: heard.language ?? req.language,
        durationSeconds: seconds,
        segments: heard.segments.length ? heard.segments : undefined,
        // Vercel reports almost nothing for Voxtral, which it lists by the second: the list price stands.
        costUsd: Math.max(heard.costUsd, (model.perSecond ?? 0) * seconds),
        provider, model: id, usesByok: false,
    };
}

// ── Provider adapters ───────────────────────────────────────────

const PROVIDER_TIMEOUT_MS = 55_000;

const EXT_CONTENT_TYPES: Record<string, string> = {
    mp3: 'audio/mpeg', mpeg: 'audio/mpeg', mpga: 'audio/mpeg', m4a: 'audio/mp4',
    mp4: 'audio/mp4', wav: 'audio/wav', webm: 'audio/webm', ogg: 'audio/ogg', flac: 'audio/flac',
};

/**
 * A usable audio Content-Type for providers that need it in the request header
 * (Deepgram). Multipart uploads often arrive as application/octet-stream, so
 * fall back to the filename extension, then to audio/mpeg.
 */
function audioContentType(file: File): string {
    const type = (file.type || '').toLowerCase();
    if (type.startsWith('audio/')) return type;
    const ext = (file.name || '').toLowerCase().split('.').pop() ?? '';
    return EXT_CONTENT_TYPES[ext] ?? 'audio/mpeg';
}

async function upstreamError(provider: STTProvider, res: Response): Promise<never> {
    let detail = '';
    try {
        detail = (await res.text()).slice(0, 500);
    } catch {
        // ignore
    }
    const status = res.status >= 400 && res.status < 500 ? 400 : 502;
    throw new TranscribeRequestError(
        'provider_error',
        `${provider} transcription failed (${res.status})${detail ? `: ${detail}` : ''}`,
        status,
    );
}

interface WhisperVerbose {
    text?: string;
    duration?: number;
    language?: string;
    segments?: Array<{ start?: number; end?: number; text?: string }>;
}

const OPENAI_TRANSCRIBE_URL = 'https://api.openai.com/v1/audio/transcriptions';
const GROQ_TRANSCRIBE_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';

function transcribeOpenAI(apiKey: string, model: string, req: TranscribeRequest): Promise<TranscriptionResult> {
    return transcribeOpenAICompatible('openai', OPENAI_TRANSCRIBE_URL, apiKey, model, req);
}

/**
 * The OpenAI `/audio/transcriptions` contract, which Groq reimplements exactly.
 * `provider` is threaded through so errors and the returned record name the
 * service that actually ran the request.
 */
async function transcribeOpenAICompatible(
    provider: Extract<STTProvider, 'openai' | 'groq'>,
    url: string,
    apiKey: string,
    model: string,
    req: TranscribeRequest,
): Promise<TranscriptionResult> {
    const form = new FormData();
    form.append('file', req.file);
    form.append('model', model);
    form.append('response_format', 'verbose_json');
    form.append('timestamp_granularities[]', 'segment');
    if (req.language) form.append('language', req.language);
    if (req.prompt) form.append('prompt', req.prompt);
    if (typeof req.temperature === 'number') form.append('temperature', String(req.temperature));

    const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (!res.ok) return upstreamError(provider, res);
    const data = (await res.json()) as WhisperVerbose;

    const segments = (data.segments || []).map((s) => ({
        start: Number(s.start || 0),
        end: Number(s.end || s.start || 0),
        text: (s.text || '').trim(),
    }));
    const duration = Number(data.duration) || segments.at(-1)?.end || 0;
    return {
        text: data.text || '',
        durationSeconds: duration,
        language: data.language,
        segments: segments.length ? segments : undefined,
        provider,
        model,
    };
}

async function transcribeDeepgram(apiKey: string, model: string, req: TranscribeRequest, diarize: boolean): Promise<TranscriptionResult> {
    const query = new URLSearchParams({ model, smart_format: 'true', punctuate: 'true', utterances: 'true' });
    if (diarize) query.set('diarize', 'true');
    if (req.language) query.set('language', req.language);

    const res = await fetch(`https://api.deepgram.com/v1/listen?${query.toString()}`, {
        method: 'POST',
        headers: { Authorization: `Token ${apiKey}`, 'Content-Type': audioContentType(req.file) },
        body: await req.file.arrayBuffer(),
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (!res.ok) return upstreamError('deepgram', res);
    const data = await res.json();

    const alt = data?.results?.channels?.[0]?.alternatives?.[0] ?? {};
    const words: TranscriptWord[] = (alt.words || []).map((w: Record<string, unknown>) => ({
        start: Number(w.start || 0),
        end: Number(w.end || 0),
        word: String(w.punctuated_word ?? w.word ?? ''),
        speaker: w.speaker !== undefined ? `speaker_${w.speaker}` : undefined,
    }));
    const utterances = data?.results?.utterances;
    const segments: TranscriptSegment[] | undefined = Array.isArray(utterances)
        ? utterances.map((u: Record<string, unknown>) => ({
            start: Number(u.start || 0),
            end: Number(u.end || 0),
            text: String(u.transcript ?? '').trim(),
            speaker: u.speaker !== undefined ? `speaker_${u.speaker}` : undefined,
        }))
        : undefined;

    return {
        text: alt.transcript || '',
        durationSeconds: Number(data?.metadata?.duration) || 0,
        language: req.language,
        segments,
        words: words.length ? words : undefined,
        provider: 'deepgram',
        model,
    };
}

async function transcribeAssemblyAI(apiKey: string, model: string, req: TranscribeRequest, diarize: boolean): Promise<TranscriptionResult> {
    const headers = { Authorization: apiKey };
    // 1) upload the raw bytes
    const uploadRes = await fetch('https://api.assemblyai.com/v2/upload', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/octet-stream' },
        body: await req.file.arrayBuffer(),
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (!uploadRes.ok) return upstreamError('assemblyai', uploadRes);
    const { upload_url } = await uploadRes.json();

    // 2) create the transcript job
    const createRes = await fetch('https://api.assemblyai.com/v2/transcript', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            audio_url: upload_url,
            speaker_labels: diarize,
            language_code: req.language || undefined,
        }),
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (!createRes.ok) return upstreamError('assemblyai', createRes);
    const created = await createRes.json();
    const id = created.id as string;

    // 3) poll until complete, staying within the overall request budget
    const deadline = Date.now() + PROVIDER_TIMEOUT_MS;
    let data = created;
    while (data.status !== 'completed' && data.status !== 'error') {
        if (Date.now() > deadline) {
            throw new TranscribeRequestError('provider_timeout', 'assemblyai transcription timed out', 504);
        }
        await new Promise((r) => setTimeout(r, 1500));
        const pollRes = await fetch(`https://api.assemblyai.com/v2/transcript/${id}`, { headers });
        if (!pollRes.ok) return upstreamError('assemblyai', pollRes);
        data = await pollRes.json();
    }
    if (data.status === 'error') {
        throw new TranscribeRequestError('provider_error', `assemblyai transcription failed: ${data.error ?? 'unknown error'}`, 502);
    }

    const words: TranscriptWord[] = (data.words || []).map((w: Record<string, unknown>) => ({
        start: Number(w.start || 0) / 1000, // AssemblyAI reports milliseconds
        end: Number(w.end || 0) / 1000,
        word: String(w.text ?? ''),
        speaker: w.speaker !== undefined && w.speaker !== null ? `speaker_${w.speaker}` : undefined,
    }));
    const segments: TranscriptSegment[] | undefined = Array.isArray(data.utterances)
        ? data.utterances.map((u: Record<string, unknown>) => ({
            start: Number(u.start || 0) / 1000,
            end: Number(u.end || 0) / 1000,
            text: String(u.text ?? '').trim(),
            speaker: u.speaker !== undefined && u.speaker !== null ? `speaker_${u.speaker}` : undefined,
        }))
        : undefined;

    return {
        text: data.text || '',
        durationSeconds: Number(data.audio_duration) || 0,
        language: data.language_code,
        segments,
        words: words.length ? words : undefined,
        provider: 'assemblyai',
        model,
    };
}

async function transcribeSpitch(apiKey: string, model: string, req: TranscribeRequest): Promise<TranscriptionResult> {
    const form = new FormData();
    form.append('language', req.language || 'en');
    form.append('timestamp', 'sentence'); // needed to derive a billable duration
    form.append('content', req.file);

    const res = await fetch('https://api.spi-tch.com/v1/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (!res.ok) return upstreamError('spitch', res);
    const data = await res.json();

    const rawSegments = Array.isArray(data.segments) ? data.segments : (Array.isArray(data.timestamps) ? data.timestamps : []);
    const segments: TranscriptSegment[] = rawSegments.map((s: Record<string, unknown>) => ({
        start: Number(s.start || 0),
        end: Number(s.end || s.start || 0),
        text: String(s.text ?? '').trim(),
    }));

    // Spitch bills the whole upload, but the last sentence ends before any
    // trailing silence. Measure the file when we can read its format.
    const measured = audioDurationSeconds(await req.file.arrayBuffer());

    return {
        text: data.text || '',
        durationSeconds: Math.max(measured ?? 0, segments.at(-1)?.end || 0),
        language: data.detected_language || req.language,
        segments: segments.length ? segments : undefined,
        provider: 'spitch',
        model,
    };
}

interface ScribeWord {
    text?: string;
    start?: number;
    end?: number;
    type?: 'word' | 'spacing' | 'audio_event';
    speaker_id?: string | null;
}

/**
 * ElevenLabs Scribe (POST /v1/speech-to-text, multipart `file` + `model_id`).
 * Its answer has word timings but no duration. Scribe bills every second of
 * the upload, so the file is measured when its format can be read; otherwise
 * the last word's end stands in, and audio with no words at all is billed one
 * second rather than failing a call that was already paid for.
 */
async function transcribeElevenLabs(apiKey: string, model: string, req: TranscribeRequest, diarize: boolean): Promise<TranscriptionResult> {
    const form = new FormData();
    form.append('file', req.file);
    form.append('model_id', model);
    form.append('timestamps_granularity', 'word');
    form.append('tag_audio_events', 'false');
    if (diarize) form.append('diarize', 'true');
    if (req.language) form.append('language_code', req.language);

    const res = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
        method: 'POST',
        headers: { 'xi-api-key': apiKey },
        body: form,
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (!res.ok) return upstreamError('elevenlabs', res);
    const data = (await res.json()) as { text?: string; language_code?: string; words?: ScribeWord[] };

    const words: TranscriptWord[] = (data.words || [])
        .filter((w) => w.type === undefined || w.type === 'word')
        .map((w) => ({
            start: Number(w.start || 0),
            end: Number(w.end || w.start || 0),
            word: String(w.text ?? ''),
            speaker: w.speaker_id ?? undefined,
        }));
    const lastEnd = Math.max(0, ...(data.words || []).map((w) => Number(w.end || 0)));
    const measured = audioDurationSeconds(await req.file.arrayBuffer());

    return {
        text: (data.text || '').trim(),
        durationSeconds: Math.max(measured ?? 0, lastEnd) || 1,
        language: data.language_code || req.language,
        words: words.length ? words : undefined,
        provider: 'elevenlabs',
        model,
    };
}

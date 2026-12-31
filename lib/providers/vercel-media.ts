import { safeProviderFetch } from '@/lib/security/outbound-url';
import { keepsNoText } from '@/lib/gateway/zero-retention';
import { ProviderError, normalizeProviderError } from './errors';
import { accountRefusal } from './vercel-account';
import type { VercelModel } from './vercel-models';
import { vercelKey } from './vercel-routed';
import { VERCEL_BASE_URL } from './vercel-routes';

/**
 * Vercel AI Gateway for everything that isn't chat: embeddings, reranking, images, decisions and
 * voice. Always on Cencori's account. Every answer says what the call cost, and that is what is billed.
 */
type Json = Record<string, unknown>;

/** The endpoints Vercel's own SDK uses, for what its OpenAI-format API has no path for. */
const SDK_BASE_URL = VERCEL_BASE_URL.replace(/\/v1$/, '/v4/ai');

const record = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {});
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(record) : []);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function reportedCost(answer: Json): number {
    const message = record(record(list(answer.choices)[0]).message);
    for (const holder of [answer.providerMetadata, answer.provider_metadata, message.provider_metadata]) {
        const cost = record(record(holder).gateway).cost;
        if (cost !== undefined && Number.isFinite(Number(cost))) return Number(cost);
    }
    const usage = Number(record(answer.usage).cost);
    if (Number.isFinite(usage)) return usage;
    // A free answer still says so. Without a figure the call can't be billed, and that needs noticing.
    throw new Error('Vercel AI Gateway did not say what the call cost');
}

export interface VercelCall { projectId: string; timeoutMs?: number; signal?: AbortSignal }

async function call(model: VercelModel, url: string, body: Json, options: VercelCall & { headers?: Record<string, string> }): Promise<Json> {
    const key = vercelKey();
    if (!key) throw new ProviderError(model.provider, `${model.id} is not configured on this deployment.`, undefined, false, 503);
    const zeroRetention = model.zeroRetention && keepsNoText(options.projectId);
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 55_000);
    let response: Response;
    try {
        response = await safeProviderFetch(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...options.headers },
            body: JSON.stringify({ ...body, ...(zeroRetention ? { providerOptions: { gateway: { zeroDataRetention: true } } } : {}) }),
            signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
        });
    } catch (error) {
        throw normalizeProviderError(model.provider, error);
    }
    const answer = record(await response.json().catch(() => null));
    if (response.ok) return answer;
    // Only the message: the rest of Vercel's error is routing detail.
    const message = text(record(answer.error).message) || `Request failed with status ${response.status}`;
    const refusal = accountRefusal(response.status, message);
    if (refusal) throw new ProviderError(model.provider, refusal, undefined, true, 503);
    throw normalizeProviderError(model.provider, Object.assign(new Error(message), {
        status: response.status, headers: Object.fromEntries(response.headers),
    }));
}

const sdkCall = (kind: 'speech' | 'transcription', model: VercelModel, body: Json, options: VercelCall) =>
    call(model, `${SDK_BASE_URL}/${kind}-model`, body, {
        ...options,
        headers: {
            'ai-gateway-protocol-version': '0.0.1',
            'ai-gateway-auth-method': 'api-key',
            [`ai-${kind}-model-specification-version`]: '4',
            'ai-model-id': model.vercelId,
        },
    });

export async function vercelEmbeddings(model: VercelModel, request: { input: string[]; dimensions?: number }, options: VercelCall) {
    const answer = await call(model, `${VERCEL_BASE_URL}/embeddings`, {
        model: model.vercelId, input: request.input, ...(request.dimensions ? { dimensions: request.dimensions } : {}),
    }, options);
    const usage = record(answer.usage);
    return {
        embeddings: list(answer.data).map((item) => item.embedding as number[]),
        inputTokens: Number(usage.prompt_tokens ?? usage.total_tokens) || 0,
        costUsd: reportedCost(answer),
    };
}

export async function vercelRerank(model: VercelModel, request: { query: string; documents: string[]; topN?: number }, options: VercelCall) {
    const answer = await call(model, `${VERCEL_BASE_URL}/rerank`, {
        model: model.vercelId, query: request.query, documents: request.documents, ...(request.topN ? { top_n: request.topN } : {}),
    }, options);
    return {
        results: list(answer.results).map((item) => ({ index: Number(item.index), relevance_score: Number(item.relevance_score) })),
        inputTokens: Number(record(record(answer.meta).billed_units).input_tokens) || 0,
        costUsd: reportedCost(answer),
    };
}

/** Image models that are really chat models: they draw in the reply. */
const DRAWS_IN_CHAT = /^google\/gemini-/;

export async function vercelImage(model: VercelModel, request: { prompt: string; size?: string; quality?: string }, options: VercelCall) {
    if (DRAWS_IN_CHAT.test(model.vercelId)) {
        const answer = await call(model, `${VERCEL_BASE_URL}/chat/completions`, {
            model: model.vercelId, messages: [{ role: 'user', content: request.prompt }], modalities: ['text', 'image'],
        }, options);
        const drawn = list(record(record(list(answer.choices)[0]).message).images).map((image) => text(record(image.image_url).url));
        return { images: drawn.map((url) => url.slice(url.indexOf(',') + 1)).filter(Boolean), costUsd: reportedCost(answer) };
    }
    const answer = await call(model, `${VERCEL_BASE_URL}/images/generations`, {
        model: model.vercelId, prompt: request.prompt, n: 1,
        ...(request.size ? { size: request.size } : {}), ...(request.quality ? { quality: request.quality } : {}),
    }, options);
    return { images: list(answer.data).map((image) => text(image.b64_json)).filter(Boolean), costUsd: reportedCost(answer) };
}

export async function vercelSpeech(
    model: VercelModel,
    request: { input: string; voice?: string; format: string; speed?: number; language?: string },
    options: VercelCall,
) {
    const answer = await sdkCall('speech', model, {
        text: request.input, outputFormat: request.format,
        ...(request.voice ? { voice: request.voice } : {}),
        ...(request.speed && request.speed !== 1 ? { speed: request.speed } : {}),
        ...(request.language ? { language: request.language } : {}),
    }, options);
    const bytes = Buffer.from(text(answer.audio), 'base64');
    if (!bytes.length) throw new ProviderError(model.provider, `${model.id} returned no audio.`, undefined, true, 502);
    return { audio: new Uint8Array(bytes).buffer as ArrayBuffer, contentType: audioType(bytes), costUsd: reportedCost(answer) };
}

/** What the bytes are: a model that can't make the format asked for sends its own. */
function audioType(bytes: Buffer): string {
    const head = bytes.toString('latin1', 0, 4);
    if (head === 'RIFF') return 'audio/wav';
    if (head === 'OggS') return 'audio/ogg';
    if (head === 'fLaC') return 'audio/flac';
    if (head.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)) return 'audio/mpeg';
    return 'audio/pcm';
}

export async function vercelTranscribe(model: VercelModel, request: { audio: ArrayBuffer; mediaType: string }, options: VercelCall) {
    const answer = await sdkCall('transcription', model, {
        audio: Buffer.from(request.audio).toString('base64'), mediaType: request.mediaType,
    }, options);
    const seconds = Number(answer.durationInSeconds);
    return {
        text: text(answer.text),
        language: text(answer.language) || undefined,
        seconds: seconds > 0 ? seconds : null,
        segments: list(answer.segments).map((segment) => ({
            start: Number(segment.startSecond) || 0, end: Number(segment.endSecond) || 0, text: text(segment.text).trim(),
        })),
        costUsd: reportedCost(answer),
    };
}

export async function vercelDecide(model: VercelModel, request: { input: unknown; questions: Json[] }, options: VercelCall) {
    const answer = await call(model, `${VERCEL_BASE_URL}/decisions`, {
        model: model.vercelId, input: request.input, questions: request.questions,
    }, options);
    const usage = record(answer.usage);
    return {
        answers: list(answer.answers),
        inputTokens: Number(usage.input_tokens) || 0,
        outputTokens: Number(usage.output_tokens) || 0,
        costUsd: reportedCost(answer),
    };
}

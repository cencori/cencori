/**
 * Vision Analysis Core
 *
 * Shared implementation for all /api/ai/vision routes. Accepts an image
 * (URL, base64, or file) plus a prompt, routes to a vision-capable model
 * across OpenAI / Anthropic / Google, and returns a unified response.
 */

import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenerativeAI } from '@google/generative-ai';
import type { NextRequest } from 'next/server';
import { resolveProviderKey } from '@/lib/providers/byok-store';
import { getCreditsBalanceForGate } from '@/lib/credits';
import { getGoogleApiKey } from '@/lib/providers/google-env';
import { geminiCompletionTokens } from '@/lib/providers/gemini';
import { defaultClaudeMaxTokens, defaultGeminiMaxTokens } from '@/lib/providers/output-limits';
import {
    OPENAI_COMPATIBLE_ENDPOINTS,
    openAICompatibleHeaders,
    acceptsTemperature,
} from '@/lib/providers/openai-compatible';
import { getManagedOpenAICompatibleKey, servedByVercel } from '@/lib/gateway/providers-setup';
import { keepsNoText, mayFallBackTo } from '@/lib/gateway/zero-retention';
import {
    VERCEL_ANTHROPIC_BASE_URL, routeLegs, vercelFetch, vercelKey, worthAnotherRoute, type RouteLeg,
} from '@/lib/providers/vercel-routed';
import { vercelModel, vercelModelsOf } from '@/lib/providers/vercel-models';
import { VERCEL_BASE_URL, vercelRoute } from '@/lib/providers/vercel-routes';
import { getPricingFromDB } from '@/lib/providers/pricing';
import { calculateProviderTokenCost } from '@/lib/providers/base';
import type { GatewayContext } from '@/lib/gateway-middleware';
import {
    normalizeProviderError,
    InvalidRequestError,
    ContentFilterError,
    ModelNotFoundError,
} from '@/lib/providers/errors';
import {
    readResponseBuffer,
    safeOutboundFetch,
    safeProviderFetch,
    UnsafeOutboundUrlError,
} from '@/lib/security/outbound-url';
import { USAGE_MARKUP_PERCENT, withUsageMarkup } from '@/lib/billing/usage-markup';

export const MAX_VISION_IMAGE_BYTES = 20 * 1024 * 1024;

// ── Provider capabilities (formats + size) ─────────────────────

export const VISION_PROVIDER_LIMITS = {
    openai: {
        formats: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
        maxBytes: 20 * 1024 * 1024,
        notes: 'Non-animated GIFs only. Max 20MB per image.',
    },
    anthropic: {
        formats: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
        maxBytes: 5 * 1024 * 1024,
        notes: 'Max 5MB per image, max 8000×8000 dimensions.',
    },
    google: {
        formats: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif'],
        maxBytes: 20 * 1024 * 1024,
        notes: 'HEIC/HEIF supported. Max 20MB per image inline.',
    },
    maximo: {
        // Maximo publishes no image format or size limits, so the cross-provider
        // safe set applies: anything accepted here is accepted everywhere, which
        // also keeps failover to another provider from failing validation.
        formats: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
        maxBytes: 20 * 1024 * 1024,
        notes: 'No published limits; the cross-provider safe set is applied.',
    },
    bai: {
        // B.AI proxies DeepSeek and Z.AI models. No published image format or
        // size limits — the cross-provider safe set is applied.
        formats: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
        maxBytes: 20 * 1024 * 1024,
        notes: 'No published limits; the cross-provider safe set is applied.',
    },
    muken: {
        // muken.ai/docs/api/images, read 2027-01-01. Qwen4 reads at most 8 images in a request.
        formats: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
        maxBytes: 20 * 1024 * 1024,
        notes: 'Max 20MB per image, max 8 images per request.',
    },
} as const satisfies Record<string, { formats: readonly string[]; maxBytes: number; notes: string }>;

/** For the vendors reached through Vercel that publish no limits of their own. */
const COMMON_LIMITS = VISION_PROVIDER_LIMITS.maximo;

// Universal set that works across all three providers
export const UNIVERSAL_VISION_FORMATS = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;

function friendlyFormatList(mimes: readonly string[]): string {
    return mimes.map(m => m.replace('image/', '').toUpperCase()).join(', ');
}

function formatBytes(bytes: number): string {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(0)}MB`;
    return `${(bytes / 1024).toFixed(0)}KB`;
}

export class VisionValidationError extends Error {
    readonly code: string;
    readonly details: Record<string, unknown>;
    constructor(code: string, message: string, details: Record<string, unknown> = {}) {
        super(message);
        this.name = 'VisionValidationError';
        this.code = code;
        this.details = details;
    }
}

/**
 * Providers on the OpenAI wire format whose vision-capable models are reached
 * through the same request shape as OpenAI's, just at a different base URL.
 *
 * Vision used to be a closed three-provider world, which meant a model like
 * Maximo Atlas — which reads images perfectly well over the OpenAI wire format —
 * threw `Unknown vision model` before a request was ever made. Adding a provider
 * here plus its models in VISION_MODELS is all it takes; nothing about the
 * payload changes.
 */
export const OPENAI_COMPATIBLE_VISION_PROVIDERS = ['maximo', 'bai', 'muken'] as const;

export type OpenAICompatibleVisionProvider = typeof OPENAI_COMPATIBLE_VISION_PROVIDERS[number];

export type VisionProvider = 'openai' | 'anthropic' | 'google' | OpenAICompatibleVisionProvider | (string & {});

export interface VisionImage {
    // Provide exactly one of these:
    url?: string;                 // https:// or data: URL
    base64?: string;              // raw base64 (no data: prefix)
    mimeType?: string;            // required with base64; auto-detected from url otherwise
    /** OpenAI's image detail level. Dense pages (scans, OCR) need "high"; other providers ignore it. */
    detail?: 'auto' | 'low' | 'high';
}

export interface VisionAnalyzeRequest {
    /** Single image. Use this OR `images`. Sent as the first (and only) image when both are omitted-except-this. */
    image?: VisionImage;
    /** Multiple images to analyze together. Prefer this when you have more than one. */
    images?: VisionImage[];
    prompt?: string;
    model?: string;
    maxTokens?: number;
    temperature?: number;
    responseFormat?: 'text' | 'json';
    stream?: boolean;
    /**
     * Reasoning effort for models that think before answering (e.g. Maximo
     * Atlas). Their thinking counts against `maxTokens`, so without a low
     * effort a description can run out of room partway through.
     */
    reasoningEffort?: string;
    /** The project's customer the request is for (`user`), when the project charges its customers. */
    user?: string;
}

export interface VisionAnalyzeResult {
    analysis: string;
    model: string;
    provider: VisionProvider;
    usage: {
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
    };
    cost: {
        providerCostUsd: number;
        cencoriChargeUsd: number;
        markupPercentage: number;
    };
    /** Set when the requested provider failed and another one served the request */
    usedFallback?: boolean;
    originalModel?: string;
    originalProvider?: VisionProvider;
}

// ── Model registry ─────────────────────────────────────────────
//
// This registry only routes model names to a provider + description.
// Pricing lives in the model_pricing DB table and is resolved via
// getPricingFromDB() at request time — matches the pattern used by chat
// completions and prevents this file from drifting from real pricing.

interface ModelInfo {
    provider: VisionProvider;
    apiModel: string;
    description: string;
}

const VISION_MODELS: Record<string, ModelInfo> = {
    // OpenAI
    'gpt-4o': { provider: 'openai', apiModel: 'gpt-4o', description: 'GPT-4o multimodal' },
    'gpt-4o-mini': { provider: 'openai', apiModel: 'gpt-4o-mini', description: 'Fast, cheap vision — good default' },
    'gpt-4-turbo': { provider: 'openai', apiModel: 'gpt-4-turbo', description: 'GPT-4 Turbo vision' },
    // Anthropic
    'claude-sonnet-4-6': { provider: 'anthropic', apiModel: 'claude-sonnet-4-6', description: 'Claude Sonnet 4.6 — strong OCR' },
    'claude-3-5-sonnet-latest': { provider: 'anthropic', apiModel: 'claude-3-5-sonnet-latest', description: 'Claude 3.5 Sonnet' },
    'claude-3-5-haiku-latest': { provider: 'anthropic', apiModel: 'claude-3-5-haiku-latest', description: 'Claude 3.5 Haiku' },
    // Google
    'gemini-2.5-pro': { provider: 'google', apiModel: 'gemini-2.5-pro', description: 'Gemini 2.5 Pro — 1M context' },
    'gemini-2.5-flash': { provider: 'google', apiModel: 'gemini-2.5-flash', description: 'Cheapest, 1M context' },
    'gemini-2.5-flash-lite': { provider: 'google', apiModel: 'gemini-2.5-flash-lite', description: 'Fastest Gemini' },
    // Maximo (OpenAI wire format)
    // Atlas 1.2 retired 2026-11-07; 1.5 is its successor with image input,
    // and what Copilot uses to read attached images.
    'maximo-atlas-1.5': { provider: 'maximo', apiModel: 'maximo-atlas-1.5', description: 'Atlas 1.5 — agentic coding with text and image input, 1M context' },
    // B.AI (OpenAI wire format)
    'glm-5.4': { provider: 'bai', apiModel: 'glm-5.4', description: 'GLM-5.4 with image input' },
    'glm-5.3-flashx': { provider: 'bai', apiModel: 'glm-5.3-flashx', description: 'GLM-5.3 FlashX with image input' },
    'kimi-k3.1-pro': { provider: 'bai', apiModel: 'kimi-k3.1-pro', description: 'Kimi K3.1 Pro with image input' },
    'kimi-k3.1-pro-highspeed': { provider: 'bai', apiModel: 'kimi-k3.1-pro-highspeed', description: 'Kimi K3.1 Pro Highspeed with image input' },
    'kimi-k3': { provider: 'bai', apiModel: 'kimi-k3', description: 'Kimi K3 with image input' },
    'kimi-k2.8-preview': { provider: 'bai', apiModel: 'kimi-k2.8-preview', description: 'Kimi K2.8 Preview with image input' },
    'qwen4-max': { provider: 'bai', apiModel: 'qwen4-max', description: 'Qwen4 Max with image input' },
    'qwen3.8-max': { provider: 'bai', apiModel: 'qwen3.8-max', description: 'Qwen3.8 Max with image input' },
    'qwen3.8-27b': { provider: 'bai', apiModel: 'qwen3.8-27b', description: 'Qwen3.8 27B with image input' },
    'qwen4-35b-a3b-abliterated': { provider: 'muken', apiModel: 'qwen4-35b-a3b-abliterated', description: 'Qwen4 35B-A3B with its refusals removed, with image input' },
    // OpenRouter `:free` vision entries were removed 2026-09-23 with the
    // free-tier retirement (nemotron-3-nano-omni, ling-3.0-flash-vl,
    // nex-n2.5-pro/mini, dots-3-note-preview). They have no pricing rows, so
    // they fail closed like any unpriced model. Restore one with a pricing row
    // if a zero-cost vision path is ever offered again.
    // `deepseek-v4-flash-vision-exp` (B.AI) was removed 2026-09-10. This list is
    // served publicly by GET /api/ai/vision, and B.AI had stopped honouring the
    // zero-credit promo for it — every request returns "credit insufficient
    // balance: balance=0 required=4" — so it was advertising a vision model
    // nobody could call. Restore it with a funded account and a pricing row.
};

const DEFAULT_MODEL = 'gpt-4o-mini';

function resolveModel(requested?: string): ModelInfo & { key: string } {
    const key = requested ?? DEFAULT_MODEL;
    const info = VISION_MODELS[key];
    if (info) return { ...info, key };

    const listed = vercelModel(key);
    if (listed?.types?.includes('vision')) {
        return { key: listed.id, provider: listed.provider, apiModel: listed.id, description: listed.description };
    }

    // Fallback: infer provider from name prefix so callers can use models we haven't listed
    const lower = key.toLowerCase();
    if (lower.startsWith('gpt') || lower.startsWith('o1') || lower.startsWith('o3')) {
        return { key, provider: 'openai', apiModel: key, description: 'OpenAI model' };
    }
    if (lower.startsWith('claude')) {
        return { key, provider: 'anthropic', apiModel: key, description: 'Anthropic model' };
    }
    if (lower.startsWith('gemini')) {
        return { key, provider: 'google', apiModel: key, description: 'Google model' };
    }
    for (const provider of OPENAI_COMPATIBLE_VISION_PROVIDERS) {
        if (lower.startsWith(`${provider}-`)) {
            return { key, provider, apiModel: key, description: `${provider} model` };
        }
    }
    throw new Error(`Unknown vision model: ${key}. See GET /api/ai/vision for supported models.`);
}

export function listVisionModels() {
    return [
        ...Object.entries(VISION_MODELS).map(([id, info]) => ({ id, provider: info.provider, description: info.description })),
        ...vercelModelsOf('chat').filter((model) => model.types?.includes('vision'))
            .map(({ id, provider, description }) => ({ id, provider, description })),
    ];
}

// ── Provider key resolution ─────────────────────────────────────

/** `key` is empty when Cencori has no direct key and the model is served through Vercel. */
export type ProviderCallKey = { key: string; usesByok: boolean };

/**
 * A call that has no key it may run on. `credit_balance_exhausted`: Cencori has a key for
 * the provider but the organization's wallet is empty and the project has no key of its own.
 * `provider_not_configured`: nobody has a key for it.
 */
export class ProviderKeyError extends Error {
    readonly code: 'credit_balance_exhausted' | 'provider_not_configured';
    readonly provider: string;
    readonly status: number;
    constructor(code: ProviderKeyError['code'], provider: string, model?: string) {
        const subject = model ? `${model} runs on ${provider}` : `This call runs on ${provider}`;
        super(code === 'credit_balance_exhausted'
            ? `Your organization has run out of credits. ${subject}, and this project has no active ${provider} key of its own, so the call would use Cencori's. Add your ${provider} key to this project, name a model from a provider you have connected, or top up to continue.`
            : `No ${provider} API key configured for this project. Add one in project settings.`);
        this.name = 'ProviderKeyError';
        this.code = code;
        this.provider = provider;
        this.status = code === 'credit_balance_exhausted' ? 403 : 400;
    }
}

/**
 * The project's own key for a provider: one saved in the console, else one added through the
 * API. The same lookup the empty-wallet check runs (lib/gateway/credit-policy.ts), so a call
 * that check lets through finds the key it was let through on.
 */
async function getOwnProviderKey(ctx: GatewayContext, provider: string): Promise<ProviderCallKey | null> {
    const own = await resolveProviderKey(ctx.supabase, {
        projectId: ctx.projectId,
        organizationId: ctx.organizationId,
        provider,
    });
    return own ? { key: own.apiKey, usesByok: true } : null;
}

type KeyLookup = { key: ProviderCallKey } | { key: null; reason: ProviderKeyError['code'] };

/**
 * The key a call to this provider runs on: the project's own, else Cencori's. Cencori's is
 * only handed out while the organization has credits to pay for the call.
 */
async function lookUpProviderKey(ctx: GatewayContext, provider: VisionProvider, apiModel?: string): Promise<KeyLookup> {
    const own = await getOwnProviderKey(ctx, provider);
    if (own) return { key: own };
    // Managed keys for OpenAI-compatible providers are named in one place
    // (providers-setup), including historical aliases like MAXIMOAI_API_KEY.
    const managedKey = provider === 'openai' ? process.env.OPENAI_API_KEY
        : provider === 'anthropic' ? process.env.ANTHROPIC_API_KEY
        : provider === 'google' ? getGoogleApiKey()
        : getManagedOpenAICompatibleKey(provider);
    if (!managedKey && !(apiModel && servedByVercel(provider, apiModel))) return { key: null, reason: 'provider_not_configured' };
    if (ctx.tier !== 'enterprise' && !ctx.fullySponsoredKey
        && await getCreditsBalanceForGate(ctx.organizationId) <= 0) {
        return { key: null, reason: 'credit_balance_exhausted' };
    }
    return { key: { key: managedKey ?? '', usesByok: false } };
}

async function getProviderKey(ctx: GatewayContext, provider: VisionProvider, apiModel: string): Promise<ProviderCallKey | null> {
    return (await lookUpProviderKey(ctx, provider, apiModel)).key;
}

/** As above, for callers outside vision that need one provider's key or a refusal to return. */
export async function requireProviderKey(ctx: GatewayContext, provider: VisionProvider, model?: string): Promise<ProviderCallKey> {
    const found = await lookUpProviderKey(ctx, provider, model);
    if (!found.key) throw new ProviderKeyError(found.reason, provider, model);
    return found.key;
}

/** An OpenAI client for a key from requireProviderKey: through Vercel on Cencori's account when it serves the model. */
export function openAIClientFor(ctx: GatewayContext, call: ProviderCallKey, model: string, timeout: number): OpenAI {
    return visionLegs(ctx, 'openai', call, model)[0] === 'vercel'
        ? new OpenAI({ ...visionViaVercel(ctx, 'openai', model), baseURL: VERCEL_BASE_URL, timeout })
        : new OpenAI({ apiKey: call.key, timeout, maxRetries: 0 });
}

/**
 * What a request that names no model runs on when the usual default cannot be used: the
 * project's own key, on that provider's everyday vision model. Someone who connected only a
 * Google key and has no credits gets their image read by Gemini, not a refusal about OpenAI.
 */
const OWN_KEY_DEFAULTS = ['gemini-2.5-flash', 'claude-3-5-haiku-latest'];

/** The model a request runs on and the key for it. Throws ProviderKeyError when there is none. */
export async function resolveModelAndKey(
    ctx: GatewayContext,
    requested: string | undefined,
): Promise<{ model: ModelInfo & { key: string }; providerKey: ProviderCallKey }> {
    const model = resolveModel(requested);
    const found = await lookUpProviderKey(ctx, model.provider, model.apiModel);
    if (found.key) return { model, providerKey: found.key };
    if (!requested) {
        for (const id of OWN_KEY_DEFAULTS) {
            const candidate = resolveModel(id);
            const own = await getOwnProviderKey(ctx, candidate.provider);
            if (own) return { model: candidate, providerKey: own };
        }
    }
    throw new ProviderKeyError(found.reason, model.provider, model.key);
}

// ── Image normalization ─────────────────────────────────────────

interface NormalizedImage {
    dataUrl: string;      // data:mime;base64,... (or https:// URL)
    base64: string;       // raw base64 only (no data: prefix)
    mimeType: string;
    isRemote: boolean;
    detail?: 'auto' | 'low' | 'high';
}

async function normalizeImage(image: VisionImage): Promise<NormalizedImage> {
    if (image.url) {
        // Data URL: data:image/png;base64,xxxx
        if (image.url.startsWith('data:')) {
            const match = image.url.match(/^data:([^;]+);base64,(.+)$/);
            if (!match) throw new Error('Invalid data URL');
            return { dataUrl: image.url, base64: match[2], mimeType: match[1], isRemote: false };
        }
        // Remote URL: fetch bytes so all three providers can consume it
        if (image.url.startsWith('http://') || image.url.startsWith('https://')) {
            try {
                // Some hosts (e.g. Wikimedia) reject UA-less requests with 400/403.
                const res = await safeOutboundFetch(
                    image.url,
                    {
                        headers: { 'User-Agent': 'Cencori-Gateway/1.0 (+https://cencori.com)' },
                        signal: AbortSignal.timeout(15_000),
                    },
                    { maxRedirects: 3 },
                );
                if (!res.ok) throw new VisionValidationError('fetch_failed', `Failed to fetch image: ${res.status}`);
                const buf = await readResponseBuffer(res, MAX_VISION_IMAGE_BYTES);
                const mimeType = res.headers.get('content-type')?.split(';')[0] ?? 'image/jpeg';
                const base64 = buf.toString('base64');
                return { dataUrl: `data:${mimeType};base64,${base64}`, base64, mimeType, isRemote: false };
            } catch (error) {
                if (error instanceof VisionValidationError) throw error;
                const code = error instanceof UnsafeOutboundUrlError ? 'unsafe_image_url' : 'fetch_failed';
                throw new VisionValidationError(code, error instanceof Error ? error.message : 'Failed to fetch image');
            }
        }
        throw new Error('Image URL must be http(s):// or data:');
    }
    if (image.base64) {
        // Lenient: callers routinely paste a full data URL into the base64
        // field. Strip the prefix instead of forwarding it to providers
        // (OpenAI tolerates the mistake; Google/Anthropic hard-fail on it).
        if (image.base64.startsWith('data:')) {
            const match = image.base64.match(/^data:([^;]+);base64,(.+)$/);
            if (!match) throw new Error('Invalid data URL in base64 field');
            return { dataUrl: image.base64, base64: match[2], mimeType: match[1], isRemote: false };
        }
        const mimeType = image.mimeType ?? 'image/jpeg';
        const dataUrl = `data:${mimeType};base64,${image.base64}`;
        return { dataUrl, base64: image.base64, mimeType, isRemote: false };
    }
    throw new Error('image.url or image.base64 is required');
}

// ── Image list resolution ──────────────────────────────────────

function resolveImageList(request: VisionAnalyzeRequest): VisionImage[] {
    if (request.images && request.images.length > 0) {
        return request.images;
    }
    if (request.image) {
        return [request.image];
    }
    throw new Error('vision request requires `image` or `images[]`');
}

async function normalizeImages(images: VisionImage[]): Promise<NormalizedImage[]> {
    return Promise.all(images.map(async (image) => {
        const normalized = await normalizeImage(image);
        return image.detail ? { ...normalized, detail: image.detail } : normalized;
    }));
}

// ── Validation ─────────────────────────────────────────────────

function imageSizeBytes(img: NormalizedImage): number {
    // base64 → raw bytes: 4 chars encode 3 bytes; trailing '=' padding trims the last group
    const b64 = img.base64;
    const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
    return Math.floor((b64.length * 3) / 4) - padding;
}

export function validateImageForProvider(img: NormalizedImage, provider: VisionProvider): void {
    const limits = Object.hasOwn(VISION_PROVIDER_LIMITS, provider)
        ? VISION_PROVIDER_LIMITS[provider as keyof typeof VISION_PROVIDER_LIMITS]
        : COMMON_LIMITS;
    const mime = img.mimeType.toLowerCase();

    if (!(limits.formats as readonly string[]).includes(mime)) {
        throw new VisionValidationError(
            'unsupported_format',
            `Image format "${mime}" is not supported by ${provider}. ` +
            `Supported formats: ${friendlyFormatList(limits.formats)}.`,
            {
                provider,
                receivedFormat: mime,
                supportedFormats: [...limits.formats],
                universalFormats: [...UNIVERSAL_VISION_FORMATS],
            }
        );
    }

    const bytes = imageSizeBytes(img);
    if (bytes > limits.maxBytes) {
        throw new VisionValidationError(
            'image_too_large',
            `Image is ${formatBytes(bytes)} but ${provider} allows a maximum of ${formatBytes(limits.maxBytes)} per image.`,
            {
                provider,
                receivedBytes: bytes,
                maxBytes: limits.maxBytes,
            }
        );
    }
}

// ── Provider callers ────────────────────────────────────────────

function openaiImageContent(imgs: NormalizedImage[]) {
    return imgs.map(img => ({
        type: 'image_url' as const,
        image_url: {
            url: img.isRemote ? img.dataUrl : `data:${img.mimeType};base64,${img.base64}`,
            ...(img.detail ? { detail: img.detail } : {}),
        },
    }));
}

/**
 * Client for an OpenAI-compatible provider's endpoint.
 *
 * Base URL and headers come from the same registry the chat path uses, so a
 * provider quirk fixed for chat (Maximo's WAF User-Agent rule) is fixed here
 * too, and `safeProviderFetch` keeps the SSRF guard consistent across both.
 */
function openAICompatibleClient(provider: string, apiKey: string): OpenAI {
    const endpoint = OPENAI_COMPATIBLE_ENDPOINTS[provider];
    if (!endpoint) {
        throw new Error(`No OpenAI-compatible endpoint is configured for provider '${provider}'.`);
    }
    return new OpenAI({
        apiKey,
        baseURL: endpoint.baseURL,
        fetch: safeProviderFetch,
        timeout: 180_000,
        maxRetries: 0,
        defaultHeaders: openAICompatibleHeaders(provider),
    });
}

async function analyzeOpenAI(
    apiKey: string,
    model: string,
    prompt: string,
    imgs: NormalizedImage[],
    opts: { maxTokens?: number; temperature?: number; jsonMode?: boolean; reasoningEffort?: string },
    client: OpenAI = new OpenAI({ apiKey, timeout: 180_000, maxRetries: 0 })
): Promise<{ analysis: string; promptTokens: number; completionTokens: number }> {
    const response = await client.chat.completions.create({
        model,
        // No hidden cap: with no limit from the caller the model's own applies, as when calling
        // the provider directly. A 1,024 default cut OCR of a dense page short.
        ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
        temperature: acceptsTemperature(model) ? opts.temperature : undefined,
        ...(opts.reasoningEffort ? { reasoning_effort: opts.reasoningEffort as OpenAI.ReasoningEffort } : {}),
        response_format: opts.jsonMode ? { type: 'json_object' } : undefined,
        messages: [
            {
                role: 'user',
                content: [
                    { type: 'text', text: prompt },
                    ...openaiImageContent(imgs),
                ],
            },
        ],
    });
    return {
        analysis: response.choices[0]?.message?.content ?? '',
        promptTokens: response.usage?.prompt_tokens ?? 0,
        completionTokens: response.usage?.completion_tokens ?? 0,
    };
}

function anthropicImageContent(imgs: NormalizedImage[]) {
    return imgs.map(img => ({
        type: 'image' as const,
        source: {
            type: 'base64' as const,
            media_type: img.mimeType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
            data: img.base64,
        },
    }));
}

async function analyzeAnthropic(
    apiKey: string,
    model: string,
    prompt: string,
    imgs: NormalizedImage[],
    opts: { maxTokens?: number; temperature?: number },
    client: Anthropic = new Anthropic({ apiKey })
): Promise<{ analysis: string; promptTokens: number; completionTokens: number }> {
    const response = await client.messages.create({
        model,
        max_tokens: opts.maxTokens ?? defaultClaudeMaxTokens(model, false),
        temperature: opts.temperature,
        messages: [
            {
                role: 'user',
                content: [
                    ...anthropicImageContent(imgs),
                    { type: 'text', text: prompt },
                ],
            },
        ],
    });
    const text = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === 'text')
        .map(block => block.text)
        .join('');
    return {
        analysis: text,
        promptTokens: response.usage.input_tokens,
        completionTokens: response.usage.output_tokens,
    };
}

function googleImageContent(imgs: NormalizedImage[]) {
    return imgs.map(img => ({
        inlineData: { mimeType: img.mimeType, data: img.base64 },
    }));
}

async function analyzeGoogle(
    apiKey: string,
    model: string,
    prompt: string,
    imgs: NormalizedImage[],
    opts: { maxTokens?: number; temperature?: number }
): Promise<{ analysis: string; promptTokens: number; completionTokens: number }> {
    const genAI = new GoogleGenerativeAI(apiKey);
    const genModel = genAI.getGenerativeModel({
        model,
        generationConfig: {
            maxOutputTokens: opts.maxTokens ?? defaultGeminiMaxTokens(model),
            temperature: opts.temperature,
        },
    });
    const result = await genModel.generateContent([
        { text: prompt },
        ...googleImageContent(imgs),
    ]);
    const response = result.response;
    const text = response.text();
    const meta = response.usageMetadata;
    return {
        analysis: text,
        promptTokens: meta?.promptTokenCount ?? 0,
        completionTokens: geminiCompletionTokens(meta),
    };
}

// ── Streaming provider callers ─────────────────────────────────
//
// Each yields text deltas and finishes with a `final` event carrying total
// token counts. The top-level `streamVision()` wraps these and dispatches by
// provider.

export interface VisionStreamChunk {
    delta?: string;
    done?: boolean;
    usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
    cost?: { providerCostUsd: number; cencoriChargeUsd: number; markupPercentage: number };
    model?: string;
    provider?: VisionProvider;
    error?: string;
    usedFallback?: boolean;
    originalModel?: string;
    originalProvider?: VisionProvider;
}

async function* streamOpenAI(
    apiKey: string,
    model: string,
    prompt: string,
    imgs: NormalizedImage[],
    opts: { maxTokens?: number; temperature?: number; reasoningEffort?: string },
    client: OpenAI = new OpenAI({ apiKey, timeout: 180_000, maxRetries: 0 })
): AsyncGenerator<{ delta: string } | { done: true; promptTokens: number; completionTokens: number }> {
    const stream = await client.chat.completions.create({
        model,
        // No hidden cap: with no limit from the caller the model's own applies, as when calling
        // the provider directly. A 1,024 default cut OCR of a dense page short.
        ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
        temperature: acceptsTemperature(model) ? opts.temperature : undefined,
        ...(opts.reasoningEffort ? { reasoning_effort: opts.reasoningEffort as OpenAI.ReasoningEffort } : {}),
        stream: true,
        stream_options: { include_usage: true },
        messages: [
            {
                role: 'user',
                content: [
                    { type: 'text', text: prompt },
                    ...openaiImageContent(imgs),
                ],
            },
        ],
    });
    let promptTokens = 0;
    let completionTokens = 0;
    for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta?.content;
        if (delta) yield { delta };
        if (chunk.usage) {
            promptTokens = chunk.usage.prompt_tokens ?? 0;
            completionTokens = chunk.usage.completion_tokens ?? 0;
        }
    }
    yield { done: true, promptTokens, completionTokens };
}

async function* streamAnthropic(
    apiKey: string,
    model: string,
    prompt: string,
    imgs: NormalizedImage[],
    opts: { maxTokens?: number; temperature?: number },
    client: Anthropic = new Anthropic({ apiKey })
): AsyncGenerator<{ delta: string } | { done: true; promptTokens: number; completionTokens: number }> {
    const stream = client.messages.stream({
        model,
        max_tokens: opts.maxTokens ?? defaultClaudeMaxTokens(model, true),
        temperature: opts.temperature,
        messages: [
            {
                role: 'user',
                content: [
                    ...anthropicImageContent(imgs),
                    { type: 'text', text: prompt },
                ],
            },
        ],
    });
    for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            yield { delta: event.delta.text };
        }
    }
    const final = await stream.finalMessage();
    yield {
        done: true,
        promptTokens: final.usage.input_tokens,
        completionTokens: final.usage.output_tokens,
    };
}

async function* streamGoogle(
    apiKey: string,
    model: string,
    prompt: string,
    imgs: NormalizedImage[],
    opts: { maxTokens?: number; temperature?: number }
): AsyncGenerator<{ delta: string } | { done: true; promptTokens: number; completionTokens: number }> {
    const genAI = new GoogleGenerativeAI(apiKey);
    const genModel = genAI.getGenerativeModel({
        model,
        generationConfig: {
            maxOutputTokens: opts.maxTokens ?? defaultGeminiMaxTokens(model),
            temperature: opts.temperature,
        },
    });
    const result = await genModel.generateContentStream([
        { text: prompt },
        ...googleImageContent(imgs),
    ]);
    for await (const chunk of result.stream) {
        const text = chunk.text();
        if (text) yield { delta: text };
    }
    const aggregate = await result.response;
    const meta = aggregate.usageMetadata;
    yield {
        done: true,
        promptTokens: meta?.promptTokenCount ?? 0,
        completionTokens: geminiCompletionTokens(meta),
    };
}

// ── Streaming entry point ──────────────────────────────────────

type VisionEvent = { delta: string } | { done: true; promptTokens: number; completionTokens: number };

/** The ways to make this call, in order. A project's own key only ever goes to its provider. */
function visionLegs(ctx: GatewayContext, provider: VisionProvider, call: ProviderCallKey, apiModel: string): RouteLeg[] {
    if (call.usesByok) return ['direct'];
    const legs = routeLegs({
        provider, model: apiModel, hasDirect: !!call.key, hasVercel: !!vercelKey(), zeroRetention: keepsNoText(ctx.projectId),
    });
    if (legs.length === 0) throw new ProviderKeyError('provider_not_configured', provider, apiModel);
    return legs;
}

/** Client options for reaching Vercel instead of the provider. */
function visionViaVercel(ctx: GatewayContext, provider: VisionProvider, apiModel: string) {
    return {
        apiKey: vercelKey()!,
        fetch: vercelFetch(vercelRoute(provider, apiModel)!, keepsNoText(ctx.projectId)),
        timeout: 180_000,
        maxRetries: 0,
    };
}

async function* makeVisionStreamGenerator(
    ctx: GatewayContext,
    provider: VisionProvider,
    call: ProviderCallKey,
    apiModel: string,
    prompt: string,
    imgs: NormalizedImage[],
    opts: VisionCallOpts,
): AsyncGenerator<VisionEvent> {
    const legs = visionLegs(ctx, provider, call, apiModel);
    for (const [index, leg] of legs.entries()) {
        let started = false;
        try {
            const events = leg === 'direct'
                ? directVisionStream(provider, call.key, apiModel, prompt, imgs, opts)
                : provider === 'anthropic'
                    ? streamAnthropic('', apiModel, prompt, imgs, opts, new Anthropic({ ...visionViaVercel(ctx, provider, apiModel), baseURL: VERCEL_ANTHROPIC_BASE_URL }))
                    : streamOpenAI('', apiModel, prompt, imgs, opts, new OpenAI({ ...visionViaVercel(ctx, provider, apiModel), baseURL: VERCEL_BASE_URL }));
            for await (const event of events) {
                started = true;
                yield event;
            }
            return;
        } catch (error) {
            if (started || !legs[index + 1] || !worthAnotherRoute(normalizeProviderError(provider, error))) throw error;
            console.warn(`[Vision] ${provider}/${apiModel}: ${leg} route failed, trying ${legs[index + 1]}:`, error instanceof Error ? error.message : error);
        }
    }
}

function directVisionStream(
    provider: VisionProvider,
    apiKey: string,
    apiModel: string,
    prompt: string,
    imgs: NormalizedImage[],
    opts: { maxTokens?: number; temperature?: number; reasoningEffort?: string }
) {
    // Explicit per-provider dispatch, not a trailing else: this used to fall
    // through to Google for anything that wasn't OpenAI or Anthropic, which
    // would have sent an OpenAI-compatible provider's request to Gemini.
    if (provider === 'openai') return streamOpenAI(apiKey, apiModel, prompt, imgs, opts);
    if (provider === 'anthropic') return streamAnthropic(apiKey, apiModel, prompt, imgs, opts);
    if (provider === 'google') return streamGoogle(apiKey, apiModel, prompt, imgs, opts);
    return streamOpenAI(apiKey, apiModel, prompt, imgs, opts, openAICompatibleClient(provider, apiKey));
}

export async function* streamVision(
    ctx: GatewayContext,
    request: VisionAnalyzeRequest
): AsyncGenerator<VisionStreamChunk> {
    const resolved = await resolveModelAndKey(ctx, request.model);
    let model = resolved.model;
    const originalModel = model;
    let usedFallback = false;
    const initialKey = resolved.providerKey;
    let usesByok = initialKey.usesByok;

    const imgs = await normalizeImages(resolveImageList(request));
    for (const img of imgs) validateImageForProvider(img, model.provider);
    const prompt = request.prompt ?? (imgs.length > 1 ? 'Analyze these images together.' : 'Describe this image in detail.');
    const opts = { maxTokens: request.maxTokens, temperature: request.temperature, reasoningEffort: request.reasoningEffort };
    let pricing = await getPricingFromDB(model.provider, model.apiModel);

    // Failover window: only before the first chunk is emitted. Once bytes
    // have flowed to the client we can't switch providers mid-answer.
    let generator = makeVisionStreamGenerator(
        ctx, model.provider, initialKey, model.apiModel, prompt, imgs, opts
    );
    let iterator = generator[Symbol.asyncIterator]();
    let first: IteratorResult<Awaited<ReturnType<typeof iterator.next>>['value']>;

    try {
        first = await iterator.next();
    } catch (primaryError) {
        if (!isFailoverWorthy(primaryError, model.provider)) {
            throw normalizeProviderError(model.provider, primaryError);
        }

        console.warn(
            `[Vision] Stream ${model.provider}/${model.apiModel} failed, attempting failover:`,
            primaryError instanceof Error ? primaryError.message : primaryError
        );

        let recovered = false;
        for (const candidate of VISION_FALLBACK_CANDIDATES) {
            if (candidate.provider === model.provider) continue;
            const fallbackModel = resolveModel(candidate.modelKey);
            const fallbackKey = await getProviderKey(ctx, candidate.provider, fallbackModel.apiModel);
            if (!fallbackKey) continue;
            if (!mayFallBackTo({
                projectId: ctx.projectId,
                from: { provider: model.provider, model: model.apiModel, ownKey: initialKey.usesByok },
                to: { provider: candidate.provider, model: fallbackModel.apiModel, ownKey: fallbackKey.usesByok },
            })) continue;

            try {
                const fallbackPricing = await getPricingFromDB(candidate.provider, fallbackModel.apiModel);
                for (const img of imgs) validateImageForProvider(img, candidate.provider);
                generator = makeVisionStreamGenerator(
                    ctx, candidate.provider, fallbackKey, fallbackModel.apiModel, prompt, imgs, opts
                );
                iterator = generator[Symbol.asyncIterator]();
                first = await iterator.next();
                model = fallbackModel;
                pricing = fallbackPricing;
                usesByok = fallbackKey.usesByok;
                usedFallback = true;
                recovered = true;
                break;
            } catch (fallbackError) {
                console.warn(
                    `[Vision] Stream fallback ${candidate.provider}/${candidate.modelKey} also failed:`,
                    fallbackError instanceof Error ? fallbackError.message : fallbackError
                );
            }
        }

        if (!recovered) {
            throw normalizeProviderError(model.provider, primaryError);
        }
    }

    let promptTokens = 0;
    let completionTokens = 0;

    while (!first!.done) {
        const chunk = first!.value;
        if ('done' in chunk) {
            promptTokens = chunk.promptTokens;
            completionTokens = chunk.completionTokens;
            break;
        }
        yield { delta: chunk.delta };
        first = await iterator.next();
    }

    const providerCost = calculateProviderTokenCost(
        promptTokens,
        completionTokens,
        pricing
    );
    const cencoriCharge = usesByok ? 0 : withUsageMarkup(providerCost);

    yield {
        done: true,
        model: model.key,
        provider: model.provider,
        usage: {
            promptTokens,
            completionTokens,
            totalTokens: promptTokens + completionTokens,
        },
        cost: {
            providerCostUsd: providerCost,
            cencoriChargeUsd: cencoriCharge,
            markupPercentage: usesByok ? 0 : USAGE_MARKUP_PERCENT,
        },
        usedFallback,
        ...(usedFallback
            ? { originalModel: originalModel.key, originalProvider: originalModel.provider }
            : {}),
    };
}

// ── Main entry point ────────────────────────────────────────────

// ── Vision failover ─────────────────────────────────────────────
// When the requested provider fails at the account/service level (quota
// exhausted, bad key, outage), retry on another vision-capable provider
// with an available key instead of failing the customer's request.
// Mirrors chat failover, which vision never had.

const VISION_FALLBACK_CANDIDATES: Array<{ provider: VisionProvider; modelKey: string }> = [
    { provider: 'google', modelKey: 'gemini-2.5-flash' },
    { provider: 'openai', modelKey: 'gpt-4o-mini' },
    { provider: 'anthropic', modelKey: 'claude-3-5-haiku-latest' },
    // No billing-proof last resort remains: the OpenRouter `:free` fallback
    // was removed 2026-09-23 with the free-tier retirement (and its final id
    // had 404'd upstream weeks earlier). An unfunded window now fails vision
    // requests instead of rerouting them.
];

/**
 * Whether a provider failure is worth retrying on a different provider.
 * Caller mistakes (bad image, filtered content, unknown model) fail
 * everywhere — don't burn a second provider call on them.
 */
export function isFailoverWorthy(error: unknown, provider: string): boolean {
    // Its model has the refusals removed: another provider's would refuse (see failover.ts).
    if (provider === 'muken') return false;
    const normalized = normalizeProviderError(provider, error);
    return !(
        normalized instanceof InvalidRequestError
        || normalized instanceof ContentFilterError
        || normalized instanceof ModelNotFoundError
    );
}

type VisionCallOpts = { maxTokens?: number; temperature?: number; jsonMode?: boolean; reasoningEffort?: string };
type VisionCallResult = { analysis: string; promptTokens: number; completionTokens: number };

async function callVisionProvider(
    ctx: GatewayContext,
    provider: VisionProvider,
    call: ProviderCallKey,
    apiModel: string,
    prompt: string,
    imgs: NormalizedImage[],
    opts: VisionCallOpts,
): Promise<VisionCallResult> {
    const legs = visionLegs(ctx, provider, call, apiModel);
    for (const [index, leg] of legs.entries()) {
        try {
            if (leg === 'direct') return await directVisionCall(provider, call.key, apiModel, prompt, imgs, opts);
            return provider === 'anthropic'
                ? await analyzeAnthropic('', apiModel, prompt, imgs, opts, new Anthropic({ ...visionViaVercel(ctx, provider, apiModel), baseURL: VERCEL_ANTHROPIC_BASE_URL }))
                : await analyzeOpenAI('', apiModel, prompt, imgs, opts, new OpenAI({ ...visionViaVercel(ctx, provider, apiModel), baseURL: VERCEL_BASE_URL }));
        } catch (error) {
            if (!legs[index + 1] || !worthAnotherRoute(normalizeProviderError(provider, error))) throw error;
            console.warn(`[Vision] ${provider}/${apiModel}: ${leg} route failed, trying ${legs[index + 1]}:`, error instanceof Error ? error.message : error);
        }
    }
    throw new ProviderKeyError('provider_not_configured', provider, apiModel);
}

async function directVisionCall(
    provider: VisionProvider,
    apiKey: string,
    apiModel: string,
    prompt: string,
    imgs: NormalizedImage[],
    opts: VisionCallOpts
): Promise<VisionCallResult> {
    if (provider === 'openai') return analyzeOpenAI(apiKey, apiModel, prompt, imgs, opts);
    if (provider === 'anthropic') return analyzeAnthropic(apiKey, apiModel, prompt, imgs, opts);
    if (provider === 'google') return analyzeGoogle(apiKey, apiModel, prompt, imgs, opts);
    return analyzeOpenAI(apiKey, apiModel, prompt, imgs, opts, openAICompatibleClient(provider, apiKey));
}

export async function analyzeVision(
    ctx: GatewayContext,
    request: VisionAnalyzeRequest
): Promise<VisionAnalyzeResult> {
    const resolved = await resolveModelAndKey(ctx, request.model);
    let model = resolved.model;
    const initialKey = resolved.providerKey;
    let usesByok = initialKey.usesByok;

    const imgs = await normalizeImages(resolveImageList(request));
    for (const img of imgs) validateImageForProvider(img, model.provider);
    const prompt = request.prompt ?? (imgs.length > 1 ? 'Analyze these images together.' : 'Describe this image in detail.');
    const opts = {
        maxTokens: request.maxTokens,
        temperature: request.temperature,
        jsonMode: request.responseFormat === 'json',
        reasoningEffort: request.reasoningEffort,
    };
    let pricing = await getPricingFromDB(model.provider, model.apiModel);

    let result: VisionCallResult;
    let usedFallback = false;
    const originalModel = model;

    try {
        result = await callVisionProvider(ctx, model.provider, initialKey, model.apiModel, prompt, imgs, opts);
    } catch (primaryError) {
        if (!isFailoverWorthy(primaryError, model.provider)) {
            throw normalizeProviderError(model.provider, primaryError);
        }

        console.warn(
            `[Vision] ${model.provider}/${model.apiModel} failed, attempting failover:`,
            primaryError instanceof Error ? primaryError.message : primaryError
        );

        let recovered: { result: VisionCallResult; candidate: ModelInfo & { key: string } } | null = null;
        for (const candidate of VISION_FALLBACK_CANDIDATES) {
            if (candidate.provider === model.provider) continue;

            const fallbackModel = resolveModel(candidate.modelKey);
            const fallbackKey = await getProviderKey(ctx, candidate.provider, fallbackModel.apiModel);
            if (!fallbackKey) continue;
            if (!mayFallBackTo({
                projectId: ctx.projectId,
                from: { provider: model.provider, model: model.apiModel, ownKey: initialKey.usesByok },
                to: { provider: candidate.provider, model: fallbackModel.apiModel, ownKey: fallbackKey.usesByok },
            })) continue;

            try {
                const fallbackPricing = await getPricingFromDB(candidate.provider, fallbackModel.apiModel);
                for (const img of imgs) validateImageForProvider(img, candidate.provider);
                const fallbackResult = await callVisionProvider(
                    ctx,
                    candidate.provider,
                    fallbackKey,
                    fallbackModel.apiModel,
                    prompt,
                    imgs,
                    opts
                );
                recovered = { result: fallbackResult, candidate: fallbackModel };
                pricing = fallbackPricing;
                usesByok = fallbackKey.usesByok;
                break;
            } catch (fallbackError) {
                console.warn(
                    `[Vision] Fallback ${candidate.provider}/${candidate.modelKey} also failed:`,
                    fallbackError instanceof Error ? fallbackError.message : fallbackError
                );
            }
        }

        if (!recovered) {
            // Typed error so routes can map to an honest status (429/401/503)
            // instead of a blanket 500.
            throw normalizeProviderError(model.provider, primaryError);
        }

        result = recovered.result;
        model = recovered.candidate;
        usedFallback = true;
    }

    const providerCost = calculateProviderTokenCost(
        result.promptTokens,
        result.completionTokens,
        pricing
    );
    const cencoriCharge = usesByok ? 0 : withUsageMarkup(providerCost);

    return {
        analysis: result.analysis,
        model: model.key,
        provider: model.provider,
        usage: {
            promptTokens: result.promptTokens,
            completionTokens: result.completionTokens,
            totalTokens: result.promptTokens + result.completionTokens,
        },
        cost: {
            providerCostUsd: providerCost,
            cencoriChargeUsd: cencoriCharge,
            markupPercentage: usesByok ? 0 : USAGE_MARKUP_PERCENT,
        },
        ...(usedFallback
            ? {
                  usedFallback: true,
                  originalModel: originalModel.key,
                  originalProvider: originalModel.provider,
              }
            : {}),
    };
}

// ── Request parsing ────────────────────────────────────────────

export async function parseVisionRequest(req: NextRequest): Promise<VisionAnalyzeRequest> {
    const contentType = req.headers.get('content-type') ?? '';

    if (contentType.includes('multipart/form-data')) {
        const form = await req.formData();
        // Accept single `file` or multiple `files[]` (and repeated `file` fields).
        const rawFiles = form.getAll('files').concat(form.getAll('file'));
        const files = rawFiles.filter((v): v is File => v instanceof File);
        if (files.length === 0) throw new Error('Multipart request requires a `file` (or `files[]`) field with the image(s)');
        const images: VisionImage[] = [];
        for (const file of files) {
            if (file.size > MAX_VISION_IMAGE_BYTES) {
                throw new Error(`Image "${file.name}" exceeds maximum size of ${MAX_VISION_IMAGE_BYTES / (1024 * 1024)}MB`);
            }
            const buf = Buffer.from(await file.arrayBuffer());
            images.push({ base64: buf.toString('base64'), mimeType: file.type || 'image/jpeg' });
        }
        return {
            images,
            prompt: (form.get('prompt') as string) || undefined,
            model: (form.get('model') as string) || undefined,
            maxTokens: form.get('max_tokens') ? Number(form.get('max_tokens')) : undefined,
            temperature: form.get('temperature') ? Number(form.get('temperature')) : undefined,
            responseFormat: (form.get('response_format') as 'text' | 'json') || undefined,
            user: (form.get('user') as string) || undefined,
        };
    }

    const body = await req.json();

    // Multi-image body: `images: [{ url|base64, mime_type? }, ...]`
    if (Array.isArray(body.images) && body.images.length > 0) {
        const images: VisionImage[] = body.images.map((img: { url?: string; base64?: string; mime_type?: string; mimeType?: string }) => {
            if (!img.url && !img.base64) throw new Error('Each entry in `images` requires `url` or `base64`');
            return img.url
                ? { url: img.url }
                : { base64: img.base64, mimeType: img.mime_type ?? img.mimeType };
        });
        return {
            images,
            prompt: body.prompt,
            model: body.model,
            maxTokens: body.max_tokens,
            temperature: body.temperature,
            responseFormat: body.response_format,
            stream: body.stream === true,
            user: typeof body.user === 'string' ? body.user : undefined,
        };
    }

    if (!body.image_url && !body.image_base64) {
        throw new Error('Request requires `image_url`, `image_base64`, or `images[]`');
    }
    return {
        image: body.image_url
            ? { url: body.image_url }
            : { base64: body.image_base64, mimeType: body.mime_type },
        prompt: body.prompt,
        model: body.model,
        maxTokens: body.max_tokens,
        temperature: body.temperature,
        responseFormat: body.response_format,
        stream: body.stream === true,
        user: typeof body.user === 'string' ? body.user : undefined,
    };
}

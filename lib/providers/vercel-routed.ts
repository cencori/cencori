import { safeProviderFetch } from '@/lib/security/outbound-url';
import { AnthropicProvider } from './anthropic';
import {
    AIProvider,
    type ModelPricing,
    type ProviderFetch,
    type ProviderTransportOptions,
    type StreamChunk,
    type UnifiedChatRequest,
    type UnifiedChatResponse,
} from './base';
import {
    BudgetExceededError,
    ContentFilterError,
    InvalidRequestError,
    PricingUnavailableError,
    ProviderError,
} from './errors';
import { OpenAIProvider } from './openai';
import { OpenAICompatibleProvider } from './openai-compatible';
import { accountRefusal } from './vercel-account';
import { VERCEL_BASE_URL, vercelRoute, type VercelRoute } from './vercel-routes';
import { hasDirectZeroRetention, hasZeroRetention } from './zero-retention';

/** Vercel's Anthropic-format endpoint is the same host as its OpenAI-format one, without `/v1`. */
export const VERCEL_ANTHROPIC_BASE_URL = VERCEL_BASE_URL.replace(/\/v1$/, '');

export function vercelKey(): string | null {
    return process.env.AI_GATEWAY_API_KEY?.trim() || null;
}

/**
 * A fetch that turns a provider's own request into Vercel's version of it: Vercel's model id, the
 * hosts allowed, and zero retention when the project asks. Done on the wire so the adapters, which
 * decide a model's quirks from its catalog id, need not know.
 */
export function vercelFetch(route: VercelRoute, zeroRetention: boolean, base: ProviderFetch = safeProviderFetch): ProviderFetch {
    return async (input, init) => {
        if (typeof init?.body !== 'string') return base(input, init);
        const body = JSON.parse(init.body) as Record<string, unknown>;
        if (typeof body.model !== 'string') return base(input, init);
        body.model = route.id;
        body.providerOptions = {
            gateway: {
                ...(route.hosts ? { only: route.hosts, order: route.hosts } : {}),
                ...(zeroRetention ? { zeroDataRetention: true } : {}),
            },
        };
        // Vercel bills a reporting fee for each user id, and Cencori keeps its own per-user usage.
        delete body.user;
        // Without it a stream carries no usage, and the bill becomes a guess.
        if (body.stream === true && Array.isArray(body.messages) && String(input instanceof Request ? input.url : input).endsWith('/chat/completions')) {
            body.stream_options = { include_usage: true };
        }
        const headers = new Headers(init.headers);
        headers.delete('content-length');
        const response = await base(input, { ...init, headers, body: JSON.stringify(body) });
        return response.ok ? response : plainError(response);
    };
}

/**
 * Vercel's error with only its message. The full body carries routing details, timings and ids, and
 * errors here are sorted by words and numbers in the text, so a bad request could read as an outage.
 */
async function plainError(response: Response): Promise<Response> {
    let message = `Request failed with status ${response.status}`;
    let type = 'error';
    try {
        const { error } = await response.json() as { error?: { message?: unknown; type?: unknown } };
        if (typeof error?.message === 'string') message = error.message;
        if (typeof error?.type === 'string') type = error.type;
    } catch {
        // Not JSON: the status says enough.
    }
    const refusal = type === 'no_zdr_providers_available' ? null : accountRefusal(response.status, message);
    if (refusal) {
        // Asking again won't fund the account, so the SDKs are told not to.
        return Response.json(
            { type: 'error', error: { type: 'service_unavailable', message: refusal } },
            { status: 503, headers: { 'x-should-retry': 'false' } },
        );
    }
    if (type === 'no_zdr_providers_available') {
        message = 'No provider that keeps zero data can serve this model right now. Try another model marked ZDR.';
    }
    const headers = new Headers({ 'content-type': 'application/json' });
    const retryAfter = response.headers.get('retry-after');
    if (retryAfter) headers.set('retry-after', retryAfter);
    return new Response(JSON.stringify({ type: 'error', error: { type, message } }), { status: response.status, headers });
}

export type RouteLeg = 'vercel' | 'direct';

/**
 * Where a call on Cencori's keys goes, in order. A project keeping nothing gets only the ways that
 * keep nothing, if the model has any: an empty list then means refuse, never use another. A model
 * with none goes the usual way, with the warning every response carries.
 */
export function routeLegs(params: {
    provider: string;
    model: string;
    hasDirect: boolean;
    hasVercel: boolean;
    zeroRetention: boolean;
}): RouteLeg[] {
    const { provider, model, zeroRetention } = params;
    const route = vercelRoute(provider, model);
    let legs: RouteLeg[] = !route ? ['direct'] : route.use === 'first' ? ['vercel', 'direct'] : ['direct', 'vercel'];
    if (zeroRetention && hasZeroRetention(provider, model)) {
        legs = legs.filter((leg) => leg === 'direct' ? hasDirectZeroRetention(provider, model) : route!.zeroRetention);
    }
    return legs.filter((leg) => leg === 'direct' ? params.hasDirect : params.hasVercel);
}

/** Whether another account might do better. What's wrong with the request itself is wrong everywhere. */
export function worthAnotherRoute(error: unknown, signal?: AbortSignal): boolean {
    if (signal?.aborted) return false;
    if (error instanceof InvalidRequestError || error instanceof ContentFilterError
        || error instanceof BudgetExceededError || error instanceof PricingUnavailableError) return false;
    const status = error instanceof ProviderError ? error.status : undefined;
    return status !== 400 && status !== 413 && status !== 422;
}

function warnMoved(provider: string, model: string, from: RouteLeg, to: RouteLeg, error: unknown): void {
    console.warn(`[Gateway] ${provider}/${model}: ${from} route failed, trying ${to}:`, error instanceof Error ? error.message : error);
}

/** A provider on Cencori's keys that can be reached through Vercel, directly, or both. */
export class VercelRoutedProvider extends AIProvider {
    readonly providerName: string;
    readonly supportsTools: boolean;

    constructor(
        providerName: string,
        private readonly vercel: AIProvider,
        private readonly direct: AIProvider | null,
        private readonly zeroRetention: boolean,
        private readonly transport?: ProviderTransportOptions,
    ) {
        super();
        this.providerName = providerName;
        this.supportsTools = (direct ?? vercel).supportsTools;
    }

    private legs(model: string): RouteLeg[] {
        const legs = routeLegs({
            provider: this.providerName, model, hasDirect: !!this.direct, hasVercel: true, zeroRetention: this.zeroRetention,
        });
        if (legs.length === 0) {
            throw new ProviderError(this.providerName, `Provider '${this.providerName}' is not configured for ${model}.`, undefined, false);
        }
        return legs;
    }

    private call(leg: RouteLeg, request: UnifiedChatRequest): { provider: AIProvider; request: UnifiedChatRequest } {
        if (leg === 'direct') return { provider: this.direct!, request };
        const base = request.transport?.fetch ?? this.transport?.fetch;
        const fetch = vercelFetch(vercelRoute(this.providerName, request.model)!, this.zeroRetention, base);
        return { provider: this.vercel, request: { ...request, transport: { ...request.transport, fetch } } };
    }

    async chat(request: UnifiedChatRequest): Promise<UnifiedChatResponse> {
        const legs = this.legs(request.model);
        let firstError: unknown;
        for (const [index, leg] of legs.entries()) {
            const attempt = this.call(leg, request);
            try {
                const response = await attempt.provider.chat(attempt.request);
                return leg === 'vercel' ? { ...response, model: request.model } : response;
            } catch (error) {
                // The first route's reason: the second is often just an unfunded spare key.
                firstError ??= error;
                const next = legs[index + 1];
                if (!next || !worthAnotherRoute(error, request.signal)) throw firstError;
                warnMoved(this.providerName, request.model, leg, next, error);
            }
        }
        throw firstError;
    }

    async *stream(request: UnifiedChatRequest): AsyncGenerator<StreamChunk> {
        const legs = this.legs(request.model);
        let firstError: unknown;
        for (const [index, leg] of legs.entries()) {
            const attempt = this.call(leg, request);
            let started = false;
            try {
                for await (const chunk of attempt.provider.stream(attempt.request)) {
                    started = true;
                    yield chunk;
                }
                return;
            } catch (error) {
                // Once anything has been sent, another route would start the answer again.
                if (started) throw error;
                firstError ??= error;
                const next = legs[index + 1];
                if (!next || !worthAnotherRoute(error, request.signal)) throw firstError;
                warnMoved(this.providerName, request.model, leg, next, error);
            }
        }
    }

    countTokens(text: string, model?: string): Promise<number> {
        return (this.direct ?? this.vercel).countTokens(text, model);
    }

    /** Checked before every call, so a model no route serves is refused here. */
    async getPricing(model: string): Promise<ModelPricing> {
        this.legs(model);
        return (this.direct ?? this.vercel).getPricing(model);
    }

    testConnection(): Promise<boolean> {
        return (this.direct ?? this.vercel).testConnection();
    }
}

/** The adapter that speaks to Vercel in the format this provider's models are best served in. */
export function vercelAdapter(provider: string, key: string, transport?: ProviderTransportOptions): AIProvider {
    // Claude keeps Anthropic's format for prompt caching, and OpenAI its Responses API for reasoning with tools.
    if (provider === 'anthropic') return new AnthropicProvider(key, { baseURL: VERCEL_ANTHROPIC_BASE_URL, ...(transport ? { transport } : {}) });
    if (provider === 'openai') return new OpenAIProvider(key, transport, VERCEL_BASE_URL);
    return new OpenAICompatibleProvider(provider, key, VERCEL_BASE_URL, undefined, transport);
}

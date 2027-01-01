/**
 * OpenAI-Compatible Provider
 *
 * Handles all providers that use the OpenAI API format with different base URLs.
 * Supports: Mistral, Groq, Together, Perplexity, xAI, DeepSeek, Qwen, Moonshot
 */

import { vercelModel } from './vercel-models';
import OpenAI from 'openai';
import type { ChatCompletionTool } from 'openai/resources/chat/completions';
import {
    AIProvider,
    UnifiedChatRequest,
    UnifiedChatResponse,
    StreamChunk,
    ModelPricing,
    ToolCall,
    TokenUsage,
    splitOpenAICachedTokens,
    ProviderTransportOptions,
    ResolvedProviderTransport,
    attemptSignal,
    enforceRequestBudget,
    resolveProviderTransport,
    runWithProviderRetry,
    streamSignal,
    type ToolCallDelta,
} from './base';
import { getPricingFromDB } from './pricing';
import { toOpenAIMessages, estimateTokenCount } from './utils';
import { normalizeProviderError, ServiceUnavailableError } from './errors';
import { openAIReasoningEffort } from './openai';
import { safeProviderFetch } from '@/lib/security/outbound-url';
import { VERCEL_BASE_URL } from './vercel-routes';
import { USAGE_MARKUP_PERCENT, withUsageMarkup } from '@/lib/billing/usage-markup';

/**
 * Provider configuration with base URLs
 */
export const OPENAI_COMPATIBLE_ENDPOINTS: Record<string, { baseURL: string; name: string }> = {
    mistral: {
        baseURL: 'https://api.mistral.ai/v1',
        name: 'Mistral AI',
    },
    groq: {
        baseURL: 'https://api.groq.com/openai/v1',
        name: 'Groq',
    },
    // Vercel AI Gateway — unified inference front door (zero markup, provider
    // list prices). Memory uses it as a routed leg for GPT-OSS; upstream
    // expects the catalog model id (e.g. `openai/gpt-oss-20b`), see the
    // vercel strip rule in router.normalizeModelName.
    vercel: {
        baseURL: VERCEL_BASE_URL,
        name: 'Vercel AI Gateway',
    },
    together: {
        baseURL: 'https://api.together.xyz/v1',
        name: 'Together AI',
    },
    perplexity: {
        baseURL: 'https://api.perplexity.ai',
        name: 'Perplexity',
    },
    // Moonshot AI (Kimi) — endpoint only, no catalog rows yet. Add models plus
    // pricing rows to serve Kimi direct now that OpenRouter is gone (removed
    // 2026-09-23); ids are `moonshotai/<model>` upstream.
    moonshot: {
        baseURL: 'https://api.moonshot.ai/v1',
        name: 'Moonshot AI',
    },
    xai: {
        baseURL: 'https://api.x.ai/v1',
        name: 'xAI',
    },
    deepseek: {
        baseURL: 'https://api.deepseek.com',
        name: 'DeepSeek',
    },
    qwen: {
        baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        name: 'Qwen',
    },
    // Meta and HuggingFace typically go through other providers like Together
    meta: {
        baseURL: 'https://api.together.xyz/v1', // Meta models via Together
        name: 'Meta AI',
    },
    huggingface: {
        baseURL: 'https://api-inference.huggingface.co/v1/',
        name: 'Hugging Face',
    },
    zai: {
        baseURL: 'https://api.z.ai/api/paas/v4/',
        name: 'Z.AI',
    },
    cerebras: {
        baseURL: 'https://api.cerebras.ai/v1',
        name: 'Cerebras',
    },
    maximo: {
        baseURL: 'https://api.maximoai.co/v1',
        name: 'Maximo AI',
    },
    helix: {
        baseURL: 'https://api.launchverse.app/api/v1',
        name: 'Helix',
    },
    centaur: {
        baseURL: 'https://api.okeymeta.com.ng/v1',
        name: 'Centaur',
    },
    bai: {
        baseURL: 'https://api.b.ai/v1',
        name: 'B.AI',
    },
    ordina: {
        baseURL: 'https://www.useordina.com/api/soltura/v1',
        name: 'Ordina',
    },
    muken: {
        baseURL: 'https://api.muken.ai/v1',
        name: 'Muken',
    },
};

/**
 * Provider-specific headers required to reach an OpenAI-compatible endpoint.
 *
 * Exported because the vision path builds its own OpenAI client against these
 * same endpoints. Maximo's WAF rule in particular has to be applied wherever a
 * client is constructed, or image requests 403 while chat works fine.
 */
export function openAICompatibleHeaders(providerName: string): Record<string, string> {
    const headers: Record<string, string> = {};

    // Maximo's WAF blocks the OpenAI SDK's default User-Agent (`OpenAI/NodeJS …`),
    // returning `403 "Your request was blocked."`. Override it so requests pass.
    if (providerName === 'maximo') {
        headers['User-Agent'] = 'Cencori/1.0';
    }

    return headers;
}

/**
 * Providers verified to accept `prompt_cache_key` and to report usage on a
 * stream when asked. This adapter fronts a dozen vendors and an unrecognised
 * parameter can fail a whole request, so each is added only once it has been
 * seen to work.
 *
 * Maximo (verified 2026-10-12): caches a repeated prefix and reports
 * `prompt_tokens_details.cached_tokens`, but on a stream only when
 * `stream_options.include_usage` is set. Without it the gateway fell back to
 * estimating tokens from text, so every Maximo request looked uncached, its
 * output was undercounted, and cached input was billed at the full rate.
 *
 * Muken (verified 2027-01-01): takes both, and sends usage on a stream only when asked.
 */
const PROMPT_CACHE_PROVIDERS = new Set(['maximo', 'muken']);

/** The request fields that turn caching on, and make it visible, for a provider. */
export function openAICompatibleCacheParams(
    providerName: string,
    request: Pick<UnifiedChatRequest, 'promptCacheKey'>,
    { stream }: { stream: boolean },
): Record<string, unknown> {
    if (!PROMPT_CACHE_PROVIDERS.has(providerName)) return {};
    return {
        ...(request.promptCacheKey ? { prompt_cache_key: request.promptCacheKey } : {}),
        ...(stream ? { stream_options: { include_usage: true } } : {}),
    };
}

/** How long a finished answer waits for its token counts; they normally follow at once. */
const USAGE_AFTER_FINISH_MS = 2_000;

/**
 * The counts a provider asked for `include_usage` sends in a chunk of their own, after the one
 * that finishes the answer. The gateway settles the bill on the finishing chunk, so they have to
 * be read before it is passed on. Undefined when none come in time: a missing [DONE] must not
 * turn a finished answer into a timeout.
 */
async function usageAfterFinish(
    chunks: AsyncIterator<OpenAI.ChatCompletionChunk>,
    giveUp: () => void,
): Promise<OpenAI.CompletionUsage | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => {
            // Ends the read still pending, or closing the stream would wait behind it.
            giveUp();
            resolve(undefined);
        }, USAGE_AFTER_FINISH_MS);
    });
    const read = (async () => {
        try {
            for (let next = await chunks.next(); !next.done; next = await chunks.next()) {
                if (next.value.usage) return next.value.usage;
            }
        } catch {
            // The answer is already whole; only its counts are missing.
        }
        return undefined;
    })();
    try {
        return await Promise.race([read, late]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Providers whose thinking models take their trace back as `reasoning_content`
 * on assistant turns: DeepSeek requires it after a tool call (400 without),
 * and Kimi (Moonshot) and GLM (Z.ai) expect it across tool calls. B.AI proxies
 * DeepSeek and GLM, so it echoes for the same reason. Everyone
 * else gets history without it, as they always had.
 */
const REASONING_ECHO_PROVIDERS: ReadonlySet<string> = new Set(['deepseek', 'moonshot', 'zai', 'bai']);

export function echoesReasoning(providerName: string): boolean {
    return REASONING_ECHO_PROVIDERS.has(providerName);
}

/** Thinking-trace fields across vendors: DeepSeek `reasoning_content`,
 *  with `reasoning` (plain string) accepted as a fallback. Anything else —
 *  nulls, part lists — is not a replayable trace and is ignored here. */
function readReasoningText(value: unknown): string | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const record = value as Record<string, unknown>;
    for (const key of ['reasoning_content', 'reasoning'] as const) {
        if (typeof record[key] === 'string' && (record[key] as string)) {
            return record[key] as string;
        }
    }
    return undefined;
}

/**
 * The model name a provider's own API expects, when it differs from the
 * catalog id (which stays the name for pricing, logs and the console).
 */
const UPSTREAM_MODEL: Record<string, Record<string, string>> = {
    // DeepSeek's API calls V4.1 Flash `deepseek-flash` (listed by /models, 2026-10-28).
    deepseek: { 'deepseek-v4.1-flash': 'deepseek-flash', 'deepseek-v4-flash': 'deepseek-flash' },
};

export function upstreamModel(providerName: string, model: string): string {
    return UPSTREAM_MODEL[providerName]?.[model] ?? model;
}

/** The caller's, else 0.7. Some of the models listed from Vercel refuse any default but their own, so those get none. */
function temperatureFor(request: Pick<UnifiedChatRequest, 'model' | 'temperature'>): number | undefined {
    if (!acceptsTemperature(request.model)) return undefined;
    return request.temperature ?? (vercelModel(request.model) ? undefined : 0.7);
}

/**
 * Kimi models that run at one fixed temperature: B.AI answers 400 to any other value, 0.7 included
 * (checked live 2026-12-28). kimi-k3.1-pro takes any.
 */
const FIXED_TEMPERATURE_MODELS = new Set(['kimi-k3.1-pro-highspeed', 'kimi-k3', 'kimi-k2.8-preview']);

export function acceptsTemperature(model: string): boolean {
    return !FIXED_TEMPERATURE_MODELS.has(model);
}

/** Only providers and model families with a documented effort control receive it. */
export function openAICompatibleReasoningEffort(
    providerName: string,
    request: Pick<UnifiedChatRequest, 'model' | 'reasoningEffort'>,
): OpenAI.ReasoningEffort | undefined {
    if ((providerName === 'bai' || providerName === 'deepseek') && /^deepseek-v4/.test(request.model)) {
        // DeepSeek V4 (on B.AI and DeepSeek's own API) thinks before every reply unless told not to; 'none'
        // turns that off (verified 2026-10-27: first word 4.5 s -> 2.1 s on a
        // business prompt). Callers that want speed ask for it; the default stays.
        const effort = request.reasoningEffort;
        return effort && ['none', 'low', 'medium', 'high'].includes(effort) ? effort as OpenAI.ReasoningEffort : undefined;
    }
    if (providerName === 'bai' && /^(glm-5|kimi-k|qwen[34])/.test(request.model)) {
        // These always think, or think by default, and each takes both of these (checked 2026-12-28).
        // Anything else (`none`, `medium`) is a level some of them lack, so it is left at their default.
        const effort = request.reasoningEffort;
        return effort && ['low', 'high'].includes(effort) ? effort as OpenAI.ReasoningEffort : undefined;
    }
    if (providerName === 'muken') {
        // Checked live 2027-01-01. Qwen3.8 refuses `high`: it is left at its default, which is higher.
        const effort = request.reasoningEffort;
        const taken = request.model.startsWith('qwen3.8') ? ['none', 'low', 'medium'] : ['none', 'low', 'medium', 'high'];
        return effort && taken.includes(effort) ? effort as OpenAI.ReasoningEffort : undefined;
    }
    if (providerName === 'maximo' && /^maximo-atlas-1\.[2-5]$/.test(request.model)) {
        // Maximo supports Low through Max; max extends the OpenAI SDK's enum.
        const effort = request.reasoningEffort;
        return effort && ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)
            ? effort as OpenAI.ReasoningEffort
            : undefined;
    }
    return openAIReasoningEffort(request);
}

function isCompleteArgumentsObject(value: string): boolean {
    try {
        const parsed: unknown = JSON.parse(value);
        return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
    } catch {
        return false;
    }
}

/**
 * Generic OpenAI-compatible provider
 * Works with any provider that implements the OpenAI API format
 */
export class OpenAICompatibleProvider extends AIProvider {
    readonly supportsTools = true;
    readonly providerName: string;
    private client: OpenAI;
    private displayName: string;
    private pricingOverride?: ModelPricing;
    private readonly transport?: ProviderTransportOptions;
    /** Constructor-resolved defaults (fetch filled in) — the no-override hot path reuses `client` verbatim. */
    private readonly defaultTransport: ResolvedProviderTransport;

    constructor(providerName: string, apiKey: string, customBaseURL?: string, pricingOverride?: ModelPricing, transport?: ProviderTransportOptions) {
        super();

        this.providerName = providerName;
        this.pricingOverride = pricingOverride;
        this.transport = transport;

        const config = OPENAI_COMPATIBLE_ENDPOINTS[providerName];
        if (!config && !customBaseURL) {
            throw new Error(`Unknown provider: ${providerName}. Provide a customBaseURL.`);
        }

        this.displayName = config?.name || providerName;
        const baseURL = customBaseURL || config.baseURL;
        const resolved = resolveProviderTransport(transport);
        this.defaultTransport = { ...resolved, fetch: resolved.fetch ?? safeProviderFetch };

        // Initialize OpenAI client with custom base URL
        this.client = new OpenAI({
            apiKey,
            baseURL,
            fetch: this.defaultTransport.fetch,
            timeout: this.defaultTransport.timeoutMs,
            // Retries are provider-enforced (runWithProviderRetry, with hooks)
            // rather than SDK-hidden, so every attempt is observable.
            maxRetries: 0,
            // Some providers need extra headers
            defaultHeaders: this.getDefaultHeaders(providerName),
        });
    }

    /**
     * Per-call client view: the shared client unless this call overrides
     * fetch or timeout, in which case a scoped client is minted via
     * withOptions (the same mechanism the stream path already uses).
     */
    private clientFor(transport: ResolvedProviderTransport): OpenAI {
        const fetch = transport.fetch ?? this.defaultTransport.fetch;
        if (fetch === this.defaultTransport.fetch && transport.timeoutMs === this.defaultTransport.timeoutMs) {
            return this.client;
        }
        return this.client.withOptions({ fetch, timeout: transport.timeoutMs, maxRetries: 0 });
    }

    /**
     * Get provider-specific headers
     */
    private getDefaultHeaders(providerName: string): Record<string, string> {
        return openAICompatibleHeaders(providerName);
    }

    /**
     * Convert unified tools to OpenAI format
     */
    private toOpenAITools(request: UnifiedChatRequest): ChatCompletionTool[] | undefined {
        return request.tools?.map(t => ({
            type: 'function' as const,
            function: {
                name: t.function.name,
                description: t.function.description,
                parameters: t.function.parameters,
            },
        }));
    }

    async chat(request: UnifiedChatRequest): Promise<UnifiedChatResponse> {
        const transport = resolveProviderTransport(this.transport, request);
        return runWithProviderRetry({
            provider: this.providerName,
            model: request.model,
            transport,
            callerSignal: request.signal,
            operation: () => this.executeChat(request, transport),
        });
    }

    private async executeChat(request: UnifiedChatRequest, transport: ResolvedProviderTransport): Promise<UnifiedChatResponse> {
        const startTime = Date.now();
        const { signal, timedOut } = attemptSignal(request.signal, transport.timeoutMs);

        try {
            const completion = await this.clientFor(transport).chat.completions.create({
                model: upstreamModel(this.providerName, request.model),
                messages: toOpenAIMessages(request.messages, {
                    echoReasoning: echoesReasoning(this.providerName),
                }) as any,
                temperature: temperatureFor(request),
                max_tokens: request.maxTokens,
                ...(openAICompatibleReasoningEffort(this.providerName, request) ? { reasoning_effort: openAICompatibleReasoningEffort(this.providerName, request) } : {}),
                stream: false,
                ...openAICompatibleCacheParams(this.providerName, request, { stream: false }),
                user: request.userId,
                tools: this.toOpenAITools(request),
                tool_choice: request.toolChoice as any,
                frequency_penalty: request.frequencyPenalty,
                presence_penalty: request.presencePenalty,
            }, { signal, timeout: transport.timeoutMs, maxRetries: 0 });

            // Handle usage - some providers may not return it
            const usage = completion.usage || {
                prompt_tokens: estimateTokenCount(request.messages.map(m => m.content).join(' ')),
                completion_tokens: estimateTokenCount(completion.choices[0]?.message?.content || ''),
                total_tokens: 0,
            };
            usage.total_tokens = usage.total_tokens || (usage.prompt_tokens + usage.completion_tokens);

            const pricing = await this.getPricing(request.model);
            // Providers on this wire format that support caching report hits
            // inside prompt_tokens, the same as OpenAI; ones that don't report
            // no cache activity and bill exactly as before.
            const { promptTokens: billablePromptTokens, cached } = splitOpenAICachedTokens(usage);
            const providerCost = this.calculateCost(
                billablePromptTokens,
                usage.completion_tokens,
                pricing,
                cached
            );
            const cencoriCharge = withUsageMarkup(providerCost);

            enforceRequestBudget({
                provider: this.providerName,
                model: request.model,
                costUsd: providerCost,
                budgetUsd: request.maxCostUsd,
                usage: {
                    promptTokens: usage.prompt_tokens,
                    completionTokens: usage.completion_tokens,
                    totalTokens: usage.total_tokens,
                },
            });

            const finishReason = completion.choices[0]?.finish_reason;

            const message = completion.choices[0]?.message;
            // DeepSeek thinking mode returns its trace as `reasoning_content`
            // beside `content`, and requires it back on the next request.
            // The Responses layer persists and replays it; dropping it here
            // is what turned every follow-up turn into a 400.
            const reasoningContent = readReasoningText(message);
            const toolCalls: ToolCall[] | undefined = message?.tool_calls?.map(tc => {
                // A call is read by its function, not its `type`. Some OpenAI-compatible
                // upstreams (Maximo among them) leave `type` off; requiring it turned every
                // non-streaming call from them into `unknown` with no arguments. The stream
                // reader never checked `type`, which is why streamed calls were fine.
                const fn = (tc as { function?: { name?: string; arguments?: string } }).function;
                if (fn?.name) {
                    return {
                        id: tc.id,
                        type: 'function' as const,
                        function: {
                            name: fn.name,
                            arguments: fn.arguments ?? '{}',
                        },
                    };
                }
                return {
                    id: tc.id,
                    type: 'function' as const,
                    function: { name: 'unknown', arguments: '{}' },
                };
            });

            return {
                content: message?.content || '',
                model: completion.model || request.model,
                provider: this.providerName,
                usage: {
                    promptTokens: usage.prompt_tokens,
                    completionTokens: usage.completion_tokens,
                    totalTokens: usage.total_tokens,
                    uncachedPromptTokens: billablePromptTokens,
                    ...(cached.cacheReadTokens ? { cacheReadTokens: cached.cacheReadTokens } : {}),
                },
                cost: {
                    providerCostUsd: providerCost,
                    cencoriChargeUsd: cencoriCharge,
                    markupPercentage: USAGE_MARKUP_PERCENT,
                },
                latencyMs: Date.now() - startTime,
                finishReason: finishReason === 'stop' || finishReason === 'length' || finishReason === 'content_filter' || finishReason === 'tool_calls'
                    ? finishReason
                    : undefined,
                toolCalls,
                ...(reasoningContent ? { reasoning: reasoningContent } : {}),
            };
        } catch (error) {
            // Our attempt deadline fired while the caller was still live: a
            // retryable timeout, whatever the SDK wrapped the abort as.
            if (timedOut()) {
                throw new ServiceUnavailableError(this.providerName, error);
            }
            throw normalizeProviderError(this.providerName, error);
        }
    }

    async *stream(request: UnifiedChatRequest): AsyncGenerator<StreamChunk> {
        // Streams never retry: a partially-yielded stream cannot be replayed,
        // so the first error surfaces immediately. Per-call timeout and custom
        // fetch still apply.
        const transport = resolveProviderTransport(this.transport, request, {
            timeoutMs: this.providerName === 'maximo' ? 120_000 : undefined,
        });
        const fetchImpl = transport.fetch ?? this.defaultTransport.fetch ?? safeProviderFetch;
        try {
            // Keep activity scoped to this request; the shared client may serve concurrent turns.
            // Large Maximo tool drafts can pause during reasoning/prefill. Match the
            // gateway's bounded 120s quiet window instead of aborting headers at 55s.
            const needsScopedClient = Boolean(request.onStreamActivity) ||
                PROMPT_CACHE_PROVIDERS.has(this.providerName) ||
                fetchImpl !== this.defaultTransport.fetch ||
                transport.timeoutMs !== this.defaultTransport.timeoutMs;
            // Ends the answer being read, as if the provider had closed the connection.
            let endBody = () => {};
            const client = needsScopedClient
                ? this.client.withOptions({
                    timeout: transport.timeoutMs,
                    maxRetries: 0,
                    fetch: async (input, init) => {
                        const response = await fetchImpl(input, init);
                        if (!response.body) return response;
                        const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
                            start(controller) {
                                endBody = () => controller.terminate();
                            },
                            transform(bytes, controller) {
                                if (bytes.byteLength) request.onStreamActivity?.();
                                controller.enqueue(bytes);
                            },
                        }));
                        return new Response(body, {
                            status: response.status, statusText: response.statusText, headers: response.headers,
                        });
                    },
                })
                : this.client;
            const stream = await client.chat.completions.create({
                model: upstreamModel(this.providerName, request.model),
                messages: toOpenAIMessages(request.messages, {
                    echoReasoning: echoesReasoning(this.providerName),
                }) as any,
                temperature: temperatureFor(request),
                max_tokens: request.maxTokens,
                ...(openAICompatibleReasoningEffort(this.providerName, request) ? { reasoning_effort: openAICompatibleReasoningEffort(this.providerName, request) } : {}),
                stream: true,
                ...openAICompatibleCacheParams(this.providerName, request, { stream: true }),
                user: request.userId,
                tools: this.toOpenAITools(request),
                tool_choice: request.toolChoice as any,
                frequency_penalty: request.frequencyPenalty,
                presence_penalty: request.presencePenalty,
            }, {
                signal: streamSignal(request.signal),
                timeout: transport.timeoutMs,
                maxRetries: 0,
            });

            // Track tool calls across chunks (they stream incrementally)
            const toolCallsInProgress: Map<number, { id: string; name: string; arguments: string }> = new Map();

            const iterator = stream[Symbol.asyncIterator]();
            for await (const chunk of { [Symbol.asyncIterator]: () => iterator }) {
                const delta = chunk.choices[0]?.delta?.content || '';
                const finishReason = chunk.choices[0]?.finish_reason;
                const toolCallDeltas = chunk.choices[0]?.delta?.tool_calls;
                // Thinking-trace delta, same streaming shape as content.
                // Accumulated by the caller exactly like `delta`.
                const reasoningDelta = readReasoningText(chunk.choices[0]?.delta) ?? '';

                const isFinished = !!finishReason
                    && ['stop', 'length', 'content_filter', 'tool_calls'].includes(finishReason);

                // Usage comes on a stream from the providers asked for it (see
                // openAICompatibleCacheParams), after the finish, or from one that volunteers
                // it. Providers that stay silent keep the gateway's estimate.
                const reported = chunk.usage
                    ?? (isFinished && PROMPT_CACHE_PROVIDERS.has(this.providerName)
                        ? await usageAfterFinish(iterator, () => endBody())
                        : undefined);
                let usage: TokenUsage | undefined;
                if (reported) {
                    const { promptTokens, cached } = splitOpenAICachedTokens(reported);
                    usage = {
                        promptTokens,
                        completionTokens: reported.completion_tokens ?? 0,
                        totalTokens: reported.total_tokens ?? 0,
                        ...(cached.cacheReadTokens ? { cacheReadTokens: cached.cacheReadTokens } : {}),
                    };
                }

                const liveToolCalls: ToolCallDelta[] = [];
                if (toolCallDeltas) {
                    for (const tc of toolCallDeltas) {
                        const existing = toolCallsInProgress.get(tc.index);
                        if (existing) {
                            if (tc.function?.arguments) {
                                // Maximo replays the fully assembled call before its finish frame.
                                // A confirmed snapshot of this same call is not an argument delta.
                                // Ordinary fragments, including repeated text, still append.
                                // Its fragments carry no id; the replay does, and is the whole call. A
                                // replay that differs from the fragments in any byte (escaping, say) is
                                // still the replay: it replaces them, never appends to them.
                                const replaysSnapshot = this.providerName === 'maximo'
                                    && !!tc.id
                                    && tc.id === existing.id
                                    && existing.arguments.length > 0
                                    && isCompleteArgumentsObject(tc.function.arguments);
                                if (replaysSnapshot) {
                                    existing.arguments = tc.function.arguments;
                                } else {
                                    existing.arguments += tc.function.arguments;
                                    liveToolCalls.push({ index: tc.index, id: existing.id, name: existing.name, arguments: tc.function.arguments });
                                }
                            }
                        } else {
                            toolCallsInProgress.set(tc.index, {
                                id: tc.id || '',
                                name: tc.function?.name || '',
                                arguments: tc.function?.arguments || '',
                            });
                            if (tc.function?.arguments) {
                                liveToolCalls.push({ index: tc.index, id: tc.id || '', name: tc.function?.name || '', arguments: tc.function.arguments });
                            }
                        }
                    }
                }

                let toolCalls: ToolCall[] | undefined;
                if (finishReason === 'tool_calls' && toolCallsInProgress.size > 0) {
                    toolCalls = Array.from(toolCallsInProgress.values()).map(tc => ({
                        id: tc.id,
                        type: 'function' as const,
                        function: {
                            name: tc.name,
                            arguments: tc.arguments,
                        },
                    }));
                }

                yield {
                    delta,
                    finishReason: finishReason === 'tool_calls' ? 'tool_calls'
                        : finishReason === 'stop' || finishReason === 'length' || finishReason === 'content_filter'
                            ? finishReason
                            : undefined,
                    toolCalls,
                    ...(liveToolCalls.length > 0 ? { toolCallDeltas: liveToolCalls } : {}),
                    ...(usage ? { usage } : {}),
                    ...(reasoningDelta ? { reasoning: reasoningDelta } : {}),
                };
                // A terminal choice completes the output. Waiting for a missing [DONE] can
                // otherwise turn a completed answer or tool call into a timeout.
                if (isFinished) return;
            }
        } catch (error) {
            throw normalizeProviderError(this.providerName, error);
        }
    }

    async countTokens(text: string, _model?: string): Promise<number> {
        // Use rough estimation for OpenAI-compatible providers
        return estimateTokenCount(text);
    }

    async getPricing(model: string): Promise<ModelPricing> {
        return this.pricingOverride || getPricingFromDB(this.providerName, model);
    }

    async testConnection(): Promise<boolean> {
        try {
            // Try to list models - most providers support this
            await this.client.models.list();
            return true;
        } catch {
            // Some providers don't support model listing, try a minimal chat
            try {
                await this.client.chat.completions.create({
                    model: 'gpt-3.5-turbo', // Fallback model, may not work
                    messages: [{ role: 'user', content: 'test' }],
                    max_tokens: 1,
                });
                return true;
            } catch {
                return false;
            }
        }
    }
}

/**
 * Factory function to create provider instances
 */
export function createOpenAICompatibleProvider(
    providerName: string,
    apiKey: string,
    transport?: ProviderTransportOptions
): OpenAICompatibleProvider {
    return new OpenAICompatibleProvider(providerName, apiKey, undefined, undefined, transport);
}

/**
 * Check if a provider is OpenAI-compatible
 */
export function isOpenAICompatible(providerName: string): boolean {
    return providerName in OPENAI_COMPATIBLE_ENDPOINTS;
}

/**
 * OpenAI Provider
 * 
 * Implements the AIProvider interface for OpenAI's GPT models
 */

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
import {
    needsOpenAIResponsesApi,
    responsesFinishReason,
    responsesText,
    responsesToolCalls,
    responsesUsageAsChat,
    toResponsesParams,
} from './openai-responses';
import { USAGE_MARKUP_PERCENT, withUsageMarkup } from '@/lib/billing/usage-markup';

export function openAICompletionLimits(request: Pick<UnifiedChatRequest, 'model' | 'maxTokens' | 'temperature'>) {
    // GPT-6 defaults to reasoning effort "medium", which rejects sampling
    // parameters just like the GPT-5 and o-series reasoning models.
    const reasoningModel = /^(?:gpt-[56](?:[.-]|$)|o[1-9](?:[.-]|$))/.test(request.model);
    return {
        temperature: reasoningModel ? undefined : (request.temperature ?? 0.7),
        max_completion_tokens: request.maxTokens,
    };
}

export function openAIReasoningEffort(request: Pick<UnifiedChatRequest, 'model' | 'reasoningEffort'>) {
    // reasoning_effort is only valid on reasoning models; sending it
    // elsewhere risks a 400, so non-reasoning models silently omit it.
    if (!request.reasoningEffort) return undefined;
    const reasoningModel = /^(?:gpt-[56](?:[.-]|$)|o[1-9](?:[.-]|$))/.test(request.model);
    if (!reasoningModel) return undefined;
    // The first GPT-5 models and the o-series cannot turn reasoning off: OpenAI answers
    // 400 "does not support 'none'". Give them the lowest setting they take, so one
    // setting works on every model. Only the models known to take 'minimal' or 'low' are
    // mapped; any other is sent what was asked for.
    if (request.reasoningEffort === 'none') {
        if (/^gpt-5(?:-(?:mini|nano))?(?:-\d{4}|$)/.test(request.model)) return 'minimal' as OpenAI.ReasoningEffort;
        if (/^o[1-9](?:[.-]|$)/.test(request.model)) return 'low' as OpenAI.ReasoningEffort;
    }
    // The SDK types predate the max effort used by newer reasoning models.
    return request.reasoningEffort as OpenAI.ReasoningEffort;
}

/**
 * OpenAI caches a repeated prompt prefix on its own, but drops it after a few
 * idle minutes unless asked to keep it. `24h` keeps it for a day at no extra
 * charge, so a conversation picked up after lunch is still a cache read.
 * Verified accepted on every family listed (2026-10-12); a model outside them
 * is sent nothing rather than a parameter it might reject.
 */
export function openAICacheRetention(model: string): { prompt_cache_retention: '24h' } | Record<string, never> {
    return /^(gpt-5|gpt-4\.1|gpt-4o|o3|o4)/.test(model) ? { prompt_cache_retention: '24h' } : {};
}

export class OpenAIProvider extends AIProvider {
    readonly providerName = 'openai';
    readonly supportsTools = true;
    private client: OpenAI;
    private readonly transport?: ProviderTransportOptions;
    private readonly defaultTimeoutMs: number;

    constructor(apiKey?: string, transport?: ProviderTransportOptions, baseURL?: string) {
        super();

        const key = apiKey || process.env.OPENAI_API_KEY;
        if (!key) {
            throw new Error('OpenAI API key is required - either pass it or set OPENAI_API_KEY env var');
        }

        this.transport = transport;
        const resolved = resolveProviderTransport(transport);
        this.defaultTimeoutMs = resolved.timeoutMs;

        this.client = new OpenAI({
            apiKey: key,
            ...(baseURL ? { baseURL } : {}),
            ...(resolved.fetch ? { fetch: resolved.fetch } : {}),
            timeout: resolved.timeoutMs,
            maxRetries: 0,
        });
    }

    /**
     * Per-call client view: the shared client unless this call overrides
     * fetch or timeout. This adapter historically runs on the SDK/global
     * default fetch — that stays the default.
     */
    private clientFor(transport: ResolvedProviderTransport): OpenAI {
        const fetch = transport.fetch;
        if (!fetch && transport.timeoutMs === this.defaultTimeoutMs) {
            return this.client;
        }
        return this.client.withOptions({
            ...(fetch ? { fetch } : {}),
            timeout: transport.timeoutMs,
            maxRetries: 0,
        });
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
            if (needsOpenAIResponsesApi(request)) {
                return await this.executeResponses(request, transport, signal, startTime);
            }

            // Convert tools to OpenAI format
            const tools: ChatCompletionTool[] | undefined = request.tools?.map(t => ({
                type: 'function' as const,
                function: {
                    name: t.function.name,
                    description: t.function.description,
                    parameters: t.function.parameters,
                },
            }));

            const completion = await this.clientFor(transport).chat.completions.create({
                model: request.model,
                messages: toOpenAIMessages(request.messages, { nativeFiles: true }) as any,
                ...openAICompletionLimits(request),
                ...(openAIReasoningEffort(request) ? { reasoning_effort: openAIReasoningEffort(request) } : {}),
                stream: false,
                user: request.userId,
                tools,
                tool_choice: request.toolChoice as any,
                frequency_penalty: request.frequencyPenalty,
                presence_penalty: request.presencePenalty,
                prompt_cache_key: request.promptCacheKey,
                ...(request.promptCacheKey ? openAICacheRetention(request.model) : {}),
            }, { signal, timeout: transport.timeoutMs, maxRetries: 0 });

            const usage = completion.usage!;
            const pricing = await this.getPricing(request.model);

            // OpenAI caches automatically above ~1k tokens and counts the hits
            // inside prompt_tokens, so billing that figure charges cache reads
            // at the full input rate — up to 10x the real cost on GPT-5.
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

            // Parse finish reason
            const finishReason = completion.choices[0].finish_reason;

            // Parse tool calls if present
            const message = completion.choices[0].message;
            const toolCalls: ToolCall[] | undefined = message.tool_calls?.map(tc => {
                // Handle different tool call types
                if (tc.type === 'function') {
                    return {
                        id: tc.id,
                        type: 'function' as const,
                        function: {
                            name: tc.function.name,
                            arguments: tc.function.arguments,
                        },
                    };
                }
                // For other types, create a placeholder
                return {
                    id: tc.id,
                    type: 'function' as const,
                    function: {
                        name: 'unknown',
                        arguments: '{}',
                    },
                };
            });

            return {
                content: message.content || '',
                model: completion.model,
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
                finishReason: finishReason === 'tool_calls' ? 'tool_calls'
                    : finishReason === 'stop' || finishReason === 'length' || finishReason === 'content_filter'
                        ? finishReason
                        : undefined,
                toolCalls,
            };
        } catch (error) {
            if (timedOut()) {
                throw new ServiceUnavailableError(this.providerName, error);
            }
            throw normalizeProviderError(this.providerName, error);
        }
    }

    async *stream(request: UnifiedChatRequest): AsyncGenerator<StreamChunk> {
        // Streams never retry: a partially-yielded stream cannot be replayed.
        const transport = resolveProviderTransport(this.transport, request);
        if (needsOpenAIResponsesApi(request)) {
            yield* this.streamResponses(request, transport);
            return;
        }
        try {
            // Convert tools to OpenAI format
            const tools: ChatCompletionTool[] | undefined = request.tools?.map(t => ({
                type: 'function' as const,
                function: {
                    name: t.function.name,
                    description: t.function.description,
                    parameters: t.function.parameters,
                },
            }));

            const stream = await this.clientFor(transport).chat.completions.create({
                model: request.model,
                messages: toOpenAIMessages(request.messages, { nativeFiles: true }) as any,
                ...openAICompletionLimits(request),
                ...(openAIReasoningEffort(request) ? { reasoning_effort: openAIReasoningEffort(request) } : {}),
                stream: true,
                user: request.userId,
                tools,
                tool_choice: request.toolChoice as any,
                frequency_penalty: request.frequencyPenalty,
                presence_penalty: request.presencePenalty,
                prompt_cache_key: request.promptCacheKey,
                ...(request.promptCacheKey ? openAICacheRetention(request.model) : {}),
                // Without this OpenAI reports no usage on a stream at all, and
                // the gateway has to fall back to estimating tokens from text.
                stream_options: { include_usage: true },
            }, {
                signal: streamSignal(request.signal),
                timeout: transport.timeoutMs,
                maxRetries: 0,
            });

            // Track tool calls across chunks (they stream incrementally)
            const toolCallsInProgress: Map<number, { id: string; name: string; arguments: string }> = new Map();

            // The finish chunk, held until the usage chunk that follows it. Callers stop
            // reading at the finish, so yielding it first meant the usage was never seen
            // and tokens were estimated from message text, leaving out tool definitions.
            let terminal: StreamChunk | undefined;
            for await (const chunk of stream) {
                // Usage arrives on a final chunk of its own, after the content
                // is done, with an empty choices array.
                let usage: TokenUsage | undefined;
                if (chunk.usage) {
                    const { promptTokens, cached } = splitOpenAICachedTokens(chunk.usage);
                    usage = {
                        promptTokens,
                        completionTokens: chunk.usage.completion_tokens ?? 0,
                        totalTokens: chunk.usage.total_tokens ?? 0,
                        ...(cached.cacheReadTokens ? { cacheReadTokens: cached.cacheReadTokens } : {}),
                    };
                }

                const delta = chunk.choices[0]?.delta?.content || '';
                const finishReason = chunk.choices[0]?.finish_reason;
                const toolCallDeltas = chunk.choices[0]?.delta?.tool_calls;

                // Accumulate tool call data
                const liveToolCalls: ToolCallDelta[] = [];
                if (toolCallDeltas) {
                    for (const tc of toolCallDeltas) {
                        const existing = toolCallsInProgress.get(tc.index);
                        if (existing) {
                            // Append to existing tool call
                            if (tc.function?.arguments) {
                                existing.arguments += tc.function.arguments;
                                liveToolCalls.push({ index: tc.index, id: existing.id, name: existing.name, arguments: tc.function.arguments });
                            }
                        } else {
                            // New tool call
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

                // Build tool calls array if we have completed calls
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

                const out: StreamChunk = {
                    delta,
                    finishReason: finishReason === 'tool_calls' ? 'tool_calls'
                        : finishReason === 'stop' || finishReason === 'length' || finishReason === 'content_filter'
                            ? finishReason
                            : undefined,
                    toolCalls,
                    ...(liveToolCalls.length > 0 ? { toolCallDeltas: liveToolCalls } : {}),
                    ...(usage ? { usage } : {}),
                };
                if (terminal) {
                    // What follows the finish is the usage chunk: fold it in.
                    if (usage) terminal = { ...terminal, usage };
                    continue;
                }
                if (out.finishReason && !usage) {
                    terminal = out;
                    continue;
                }
                yield out;
            }
            if (terminal) yield terminal;
        } catch (error) {
            throw normalizeProviderError(this.providerName, error);
        }
    }

    /** Unary call through the Responses API; see openai-responses.ts for why. */
    private async executeResponses(
        request: UnifiedChatRequest,
        transport: ResolvedProviderTransport,
        signal: AbortSignal | undefined,
        startTime: number,
    ): Promise<UnifiedChatResponse> {
        const response = await this.clientFor(transport).responses.create(
            { ...toResponsesParams(request), stream: false },
            { signal, timeout: transport.timeoutMs, maxRetries: 0 },
        );

        const usage = responsesUsageAsChat(response.usage);
        const pricing = await this.getPricing(request.model);
        const { promptTokens: billablePromptTokens, cached } = splitOpenAICachedTokens(usage);
        const providerCost = this.calculateCost(billablePromptTokens, usage.completion_tokens, pricing, cached);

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

        return {
            content: responsesText(response),
            model: response.model,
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
                cencoriChargeUsd: withUsageMarkup(providerCost),
                markupPercentage: USAGE_MARKUP_PERCENT,
            },
            latencyMs: Date.now() - startTime,
            finishReason: responsesFinishReason(response),
            toolCalls: responsesToolCalls(response),
        };
    }

    /**
     * Streaming call through the Responses API. Text streams as it arrives;
     * tool calls, finish reason and usage land together on the terminal
     * chunk, because consumers stop reading at the first finishReason.
     */
    private async *streamResponses(
        request: UnifiedChatRequest,
        transport: ResolvedProviderTransport,
    ): AsyncGenerator<StreamChunk> {
        try {
            const stream = await this.clientFor(transport).responses.create(
                { ...toResponsesParams(request), stream: true },
                {
                    signal: streamSignal(request.signal),
                    timeout: transport.timeoutMs,
                    maxRetries: 0,
                },
            );

            for await (const event of stream) {
                if (event.type === 'response.output_text.delta') {
                    yield { delta: event.delta };
                } else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
                    const { promptTokens, cached } = splitOpenAICachedTokens(responsesUsageAsChat(event.response.usage));
                    const usage = event.response.usage;
                    yield {
                        delta: '',
                        finishReason: responsesFinishReason(event.response),
                        toolCalls: responsesToolCalls(event.response),
                        usage: {
                            promptTokens,
                            completionTokens: usage?.output_tokens ?? 0,
                            totalTokens: usage?.total_tokens ?? 0,
                            ...(cached.cacheReadTokens ? { cacheReadTokens: cached.cacheReadTokens } : {}),
                        },
                    };
                    return;
                } else if (event.type === 'response.failed') {
                    throw new Error(event.response.error?.message || 'OpenAI response failed');
                } else if (event.type === 'error') {
                    throw new Error(event.message);
                }
            }
        } catch (error) {
            throw normalizeProviderError(this.providerName, error);
        }
    }

    async countTokens(text: string, model?: string): Promise<number> {
        // OpenAI doesn't have a direct token counting API
        // Using tiktoken for accurate estimation
        try {
            const { encoding_for_model } = await import('tiktoken');
            const modelName = model || 'gpt-3.5-turbo';
            // Type assertion for tiktoken model names
            const encoding = encoding_for_model(modelName as Parameters<typeof encoding_for_model>[0]);
            const tokens = encoding.encode(text);
            encoding.free();
            return tokens.length;
        } catch (error) {
            // Fallback to rough estimation if tiktoken fails
            console.warn('[OpenAI] Tiktoken failed, using estimation:', error);
            return estimateTokenCount(text);
        }
    }

    async getPricing(model: string): Promise<ModelPricing> {
        return getPricingFromDB('openai', model);
    }

    async testConnection(): Promise<boolean> {
        try {
            await this.client.models.list();
            return true;
        } catch {
            return false;
        }
    }
}

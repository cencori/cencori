/**
 * Anthropic Provider
 * 
 * Implements the AIProvider interface for Anthropic's Claude models
 */

import Anthropic from '@anthropic-ai/sdk';
import { defaultClaudeMaxTokens } from './output-limits';
import {
    AIProvider,
    UnifiedChatRequest,
    UnifiedChatResponse,
    StreamChunk,
    ModelPricing,
    ToolCall,
    ProviderTransportOptions,
    ResolvedProviderTransport,
    attemptSignal,
    enforceRequestBudget,
    resolveProviderTransport,
    runWithProviderRetry,
    streamSignal,
} from './base';
import { getPricingFromDB } from './pricing';
import { toAnthropicMessages, type AnthropicMessage } from './utils';
import { normalizeProviderError, ServiceUnavailableError } from './errors';
import { safeProviderFetch } from '@/lib/security/outbound-url';
import { USAGE_MARKUP_PERCENT, withUsageMarkup } from '@/lib/billing/usage-markup';

/**
 * Map Anthropic's stop_reason onto the unified finish reason.
 * `pause_turn` is deliberately unmapped — the turn isn't finished.
 */
function toFinishReason(
    stopReason: string | null | undefined
): StreamChunk['finishReason'] {
    switch (stopReason) {
        case 'end_turn':
        case 'stop_sequence':
            return 'stop';
        case 'max_tokens':
            return 'length';
        case 'tool_use':
            return 'tool_calls';
        case 'refusal':
            return 'content_filter';
        default:
            return undefined;
    }
}

/**
 * Anthropic requires an explicit `type: 'object'` on a tool's input schema.
 * OpenAI does not — it accepts `parameters: {}`, or a schema with only
 * `properties`, which is how no-argument tools are usually written. Normalise
 * rather than forward a schema the API will reject.
 */
function toInputSchema(parameters: Record<string, any> | undefined): Anthropic.Tool.InputSchema {
    if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) {
        return { type: 'object', properties: {} };
    }
    if (parameters.type !== 'object') {
        return { ...parameters, type: 'object', properties: parameters.properties ?? {} };
    }
    return parameters as Anthropic.Tool.InputSchema;
}

/**
 * Claude Fable 5.1 and Mythos 5.1 removed forced tool use: `tool_choice` of
 * `any` or `tool` returns a 400 rather than a response. Anthropic's stated
 * migration is `auto` plus an instruction naming the tool, so a request that
 * asks to force a call is downgraded to `auto` instead of being forwarded to a
 * guaranteed rejection — with tools present and a caller who wanted one used,
 * `auto` almost always calls it, whereas the 400 returns nothing at all.
 *
 * Claude Sonnet 5.5 (2026-09-28) does the same: `tool_choice` `any`/`tool`
 * returns 400 `tool_choice: type "tool" and "any" are not supported for this
 * model` (see "Forced tool use is not supported" in its what's-new page), so
 * it rides the same downgrade. Haiku 5.5 is unaffected — its change table
 * lists no forced-tool-use removal — hence no blanket 5.5 rule.
 *
 * Every other Claude model still honours the forced forms, so this is keyed to
 * the affected ids rather than applied across the provider. `none` is
 * unaffected on all models, and `disable_parallel_tool_use` still rides along
 * with `auto`.
 */
function rejectsForcedToolChoice(model: string): boolean {
    return /^claude-(fable|mythos)-5-1\b/.test(model)
        || model === 'claude-sonnet-5-5';
}

/**
 * Claude 5 family (`claude-opus-5`, `claude-sonnet-5`, `claude-haiku-5-5`,
 * `claude-fable-5-1`, etc.) rejects `temperature` with 400
 * "`temperature` is deprecated for this model" — verified live 2026-10-09
 * across opus-5-5/sonnet-5-5/haiku-5-5/opus-5/sonnet-5/fable-5-1, while
 * Claude 4.5 accepts it. Strip it (send undefined) so callers that pass
 * a default 0.7 don't get an empty stream / provider_invalid_request.
 * Keyed to the 5 family so older models keep their sampling control.
 */
function supportsTemperature(model: string): boolean {
    return !/^claude-(?:opus|sonnet|haiku|fable|mythos)-5(?:[.-]|$)/.test(model);
}

/**
 * One cache mark, with Anthropic's default five-minute lifetime. Every read
 * renews it, so it holds for as long as an agent keeps working; a conversation
 * left idle for longer is written again on its next request. The one-hour
 * lifetime (`ttl: '1h'`) would survive that pause but costs 2x the input rate
 * to write against 1.25x here.
 */
const CACHE_BREAKPOINT = { cache_control: { type: 'ephemeral' as const } };

type MessageBlocks = Exclude<AnthropicMessage['content'], string>;

/** A message with its last block marked, or null where there is nothing markable. */
function markedAtEnd(message: AnthropicMessage): AnthropicMessage | null {
    if (typeof message.content === 'string') {
        // An empty text block is rejected outright, marked or not.
        return message.content
            ? { ...message, content: [{ type: 'text', text: message.content, ...CACHE_BREAKPOINT }] as MessageBlocks }
            : null;
    }
    const last = message.content[message.content.length - 1];
    if (!last || (last.type === 'text' && !last.text)) return null;
    return {
        ...message,
        content: [...message.content.slice(0, -1), { ...last, ...CACHE_BREAKPOINT }] as MessageBlocks,
    };
}

/**
 * Asks Anthropic to cache the part of a request that the next request will
 * repeat. Anthropic caches nothing unless a block is marked, so without this
 * an agent re-sends — and waits on, and pays full price for — its whole system
 * prompt, every tool schema and the entire conversation on each step of a
 * tool loop. Read from cache, those tokens come back faster and at a tenth of
 * the input price.
 *
 * The cached prefix runs tools → system → messages, and all four marks
 * Anthropic allows are used:
 *
 *  - the last tool and the system prompt, which do not change within a
 *    conversation;
 *  - the last block of the last message, which moves forward each turn so the
 *    next request finds everything before it already stored;
 *  - the end of the user message before that, which is where the previous
 *    request left its mark. Anthropic only looks back twenty blocks from a
 *    mark for an earlier entry, and one step of parallel tool calls can add
 *    more than that; marking the old position again makes the read certain.
 *
 * A prefix under the model's minimum length is simply not cached; the marks
 * cost nothing then.
 */
export function withPromptCaching(input: {
    system?: string;
    messages: AnthropicMessage[];
    tools?: Anthropic.Tool[];
}): {
    system?: Anthropic.TextBlockParam[];
    messages: Anthropic.MessageParam[];
    tools?: Anthropic.Tool[];
} {
    const tools = input.tools?.length
        ? input.tools.map((tool, index, all) =>
            index === all.length - 1 ? { ...tool, ...CACHE_BREAKPOINT } : tool)
        : input.tools;

    const system = input.system
        ? [{ type: 'text' as const, text: input.system, ...CACHE_BREAKPOINT }]
        : undefined;

    const lastIndex = input.messages.length - 1;
    // Where the previous request ended: the nearest earlier user message.
    let previousIndex = -1;
    for (let index = lastIndex - 1; index >= 0; index -= 1) {
        if (input.messages[index].role === 'user') {
            previousIndex = index;
            break;
        }
    }
    const messages = input.messages.map((message, index) =>
        index === lastIndex || index === previousIndex
            ? markedAtEnd(message) ?? message
            : message);

    return { system, messages: messages as Anthropic.MessageParam[], tools };
}

/**
 * How many of a response's cache-write tokens went in with the one-hour
 * lifetime. Anthropic prices those apart from five-minute writes, so they are
 * reported apart; older API versions that only give the total report none.
 */
function longCacheWrites(usage: unknown): number {
    const breakdown = (usage as { cache_creation?: { ephemeral_1h_input_tokens?: number } | null })
        ?.cache_creation;
    return Math.max(0, Number(breakdown?.ephemeral_1h_input_tokens) || 0);
}

export class AnthropicProvider extends AIProvider {
    readonly providerName = 'anthropic';
    readonly supportsTools = true;
    private client: Anthropic;
    private pricingOverride?: ModelPricing;
    private readonly transport?: ProviderTransportOptions;
    private readonly defaultTimeoutMs: number;
    /** Whether the constructor client routes through the SSRF-guarded fetch. */
    private readonly defaultFetch?: ProviderTransportOptions['fetch'];
    private readonly apiKey: string;
    private readonly baseURL?: string;

    constructor(apiKey?: string, options?: { baseURL?: string; pricing?: ModelPricing; transport?: ProviderTransportOptions }) {
        super();

        const key = apiKey || process.env.ANTHROPIC_API_KEY;
        if (!key) {
            throw new Error('Anthropic API key is required - either pass it or set ANTHROPIC_API_KEY env var');
        }

        this.apiKey = key;
        this.baseURL = options?.baseURL;
        this.transport = options?.transport;
        const resolved = resolveProviderTransport(options?.transport);
        this.defaultTimeoutMs = resolved.timeoutMs;
        // Historical behaviour preserved: the guarded fetch applies only to
        // custom base URLs (proxies); direct Anthropic calls use the SDK default.
        this.defaultFetch = resolved.fetch ?? (options?.baseURL ? safeProviderFetch : undefined);

        this.client = new Anthropic({
            apiKey: key,
            ...(this.baseURL ? { baseURL: this.baseURL } : {}),
            ...(this.defaultFetch ? { fetch: this.defaultFetch } : {}),
            timeout: resolved.timeoutMs,
            maxRetries: 0,
        });
        this.pricingOverride = options?.pricing;
    }

    /**
     * Per-call client view: the shared client unless this call overrides
     * fetch or timeout.
     */
    private clientFor(transport: ResolvedProviderTransport): Anthropic {
        const fetch = transport.fetch ?? this.defaultFetch;
        if (fetch === this.defaultFetch && transport.timeoutMs === this.defaultTimeoutMs) {
            return this.client;
        }
        return new Anthropic({
            apiKey: this.apiKey,
            ...(this.baseURL ? { baseURL: this.baseURL } : {}),
            ...(fetch ? { fetch } : {}),
            timeout: transport.timeoutMs,
            maxRetries: 0,
        });
    }

    /**
     * Anthropic names the JSON Schema `input_schema`, and flattens the
     * `{ type: 'function', function: {...} }` wrapper OpenAI uses.
     */
    private toAnthropicTools(request: UnifiedChatRequest): Anthropic.Tool[] | undefined {
        if (!request.tools || request.tools.length === 0) return undefined;

        return request.tools.map(tool => ({
            name: tool.function.name,
            description: tool.function.description,
            input_schema: toInputSchema(tool.function.parameters),
        }));
    }

    private toAnthropicToolChoice(
        request: UnifiedChatRequest
    ): Anthropic.ToolChoice | undefined {
        const choice = request.toolChoice;

        // Anthropic expresses "don't parallelise" on the choice, not the
        // request, so opting out without naming a choice still has to send one.
        const disableParallel = request.parallelToolCalls === false
            ? { disable_parallel_tool_use: true }
            : {};

        if (!choice) {
            return request.parallelToolCalls === false && request.tools?.length
                ? { type: 'auto', ...disableParallel }
                : undefined;
        }

        const noForcing = rejectsForcedToolChoice(request.model);

        if (choice === 'auto') return { type: 'auto', ...disableParallel };
        if (choice === 'required') {
            return noForcing
                ? { type: 'auto', ...disableParallel }
                : { type: 'any', ...disableParallel };
        }
        if (choice === 'none') return { type: 'none' };
        if (typeof choice === 'object' && choice.function?.name) {
            return noForcing
                ? { type: 'auto', ...disableParallel }
                : { type: 'tool', name: choice.function.name, ...disableParallel };
        }
        return undefined;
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
            // Anthropic handles system messages separately
            const { system, messages, tools } = withPromptCaching({
                ...toAnthropicMessages(request.messages),
                tools: this.toAnthropicTools(request),
            });
            const toolChoice = this.toAnthropicToolChoice(request);

            const response = await this.clientFor(transport).messages.create({
                model: request.model,
                max_tokens: request.maxTokens ?? defaultClaudeMaxTokens(request.model, false),
                // Claude 5 family rejects temperature — omit it (undefined)
                // rather than forwarding a default that guarantees a 400.
                temperature: supportsTemperature(request.model) ? request.temperature : undefined,
                system,
                messages,
                ...(tools ? { tools } : {}),
                ...(toolChoice ? { tool_choice: toolChoice } : {}),
            }, { signal, timeout: transport.timeoutMs, maxRetries: 0 });

            const pricing = await this.getPricing(request.model);
            // Anthropic reports cache reads and writes as fields of their own,
            // excluded from input_tokens — so they have to be billed explicitly
            // or they are billed at nothing.
            const cached = {
                cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
                cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
                cacheWriteLongTokens: longCacheWrites(response.usage),
            };
            const providerCost = this.calculateCost(
                response.usage.input_tokens,
                response.usage.output_tokens,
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
                    promptTokens: response.usage.input_tokens,
                    completionTokens: response.usage.output_tokens,
                    totalTokens: response.usage.input_tokens + response.usage.output_tokens,
                },
            });

            // A response can interleave several blocks — prose plus one
            // tool_use per requested call — so walk all of them rather than
            // assuming the first block is the answer.
            const textParts: string[] = [];
            const toolCalls: ToolCall[] = [];
            for (const block of response.content) {
                if (block.type === 'text') {
                    textParts.push(block.text);
                } else if (block.type === 'tool_use') {
                    toolCalls.push({
                        id: block.id,
                        type: 'function',
                        function: {
                            name: block.name,
                            arguments: JSON.stringify(block.input ?? {}),
                        },
                    });
                }
            }

            return {
                content: textParts.join(''),
                model: response.model,
                provider: this.providerName,
                usage: {
                    promptTokens: response.usage.input_tokens,
                    completionTokens: response.usage.output_tokens,
                    totalTokens: response.usage.input_tokens + response.usage.output_tokens,
                    uncachedPromptTokens: response.usage.input_tokens,
                    ...(cached.cacheReadTokens ? { cacheReadTokens: cached.cacheReadTokens } : {}),
                    ...(cached.cacheWriteTokens ? { cacheWriteTokens: cached.cacheWriteTokens } : {}),
                    ...(cached.cacheWriteLongTokens ? { cacheWriteLongTokens: cached.cacheWriteLongTokens } : {}),
                },
                cost: {
                    providerCostUsd: providerCost,
                    cencoriChargeUsd: cencoriCharge,
                    markupPercentage: USAGE_MARKUP_PERCENT,
                },
                latencyMs: Date.now() - startTime,
                finishReason: toFinishReason(response.stop_reason),
                ...(toolCalls.length > 0 ? { toolCalls } : {}),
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
        try {
            const { system, messages, tools } = withPromptCaching({
                ...toAnthropicMessages(request.messages),
                tools: this.toAnthropicTools(request),
            });
            const toolChoice = this.toAnthropicToolChoice(request);

            const stream = await this.clientFor(transport).messages.create({
                model: request.model,
                max_tokens: request.maxTokens ?? defaultClaudeMaxTokens(request.model, true),
                temperature: supportsTemperature(request.model) ? request.temperature : undefined,
                system,
                messages,
                ...(tools ? { tools } : {}),
                ...(toolChoice ? { tool_choice: toolChoice } : {}),
                stream: true,
            }, {
                signal: streamSignal(request.signal),
                timeout: transport.timeoutMs,
                maxRetries: 0,
            });

            // Tool arguments arrive as partial JSON fragments spread across
            // events, keyed by content block index. Nothing is emitted until
            // the model stops, so callers always see complete arguments.
            const toolCallsInProgress = new Map<number, { id: string; name: string; argumentsJson: string }>();

            // Anthropic splits usage across two events: message_start carries
            // the prompt side (including the cache fields, which are excluded
            // from input_tokens), message_delta the running output count.
            let promptTokens = 0;
            let cacheReadTokens = 0;
            let cacheWriteTokens = 0;
            let cacheWriteLongTokens = 0;
            let completionTokens = 0;

            for await (const event of stream) {
                if (event.type === 'message_start') {
                    const usage = event.message.usage;
                    promptTokens = usage.input_tokens ?? 0;
                    cacheReadTokens = usage.cache_read_input_tokens ?? 0;
                    cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
                    cacheWriteLongTokens = longCacheWrites(usage);
                    completionTokens = usage.output_tokens ?? 0;
                }
                if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
                    toolCallsInProgress.set(event.index, {
                        id: event.content_block.id,
                        name: event.content_block.name,
                        argumentsJson: '',
                    });
                }
                if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
                    yield {
                        delta: event.delta.text,
                    };
                }
                if (event.type === 'content_block_delta' && event.delta.type === 'input_json_delta') {
                    const inProgress = toolCallsInProgress.get(event.index);
                    if (inProgress) {
                        inProgress.argumentsJson += event.delta.partial_json;
                    }
                    if (inProgress && event.delta.partial_json) {
                        yield { delta: '', toolCallDeltas: [{ index: event.index, id: inProgress.id, name: inProgress.name, arguments: event.delta.partial_json }] };
                        continue;
                    }
                    // An empty chunk is progress, not output. The gateway aborts a stream that yields
                    // nothing for 180s (stream-timeout.ts), and the arguments are only emitted when
                    // the call is complete, so a tool call Claude spends minutes writing (a whole
                    // file) was cut off every time and the agent resent it forever. The
                    // OpenAI-compatible provider already yields a chunk for every event.
                    yield { delta: '' };
                }
                if (event.type === 'message_delta') {
                    // Cumulative, not incremental — assign rather than add.
                    completionTokens = event.usage?.output_tokens ?? completionTokens;
                    // Vercel sends zeros in message_start and the prompt side here. Only read when the
                    // start had nothing, so Anthropic's own streams are counted as before.
                    if (event.usage && promptTokens + cacheReadTokens + cacheWriteTokens === 0) {
                        promptTokens = event.usage.input_tokens ?? 0;
                        cacheReadTokens = event.usage.cache_read_input_tokens ?? 0;
                        cacheWriteTokens = event.usage.cache_creation_input_tokens ?? 0;
                        cacheWriteLongTokens = longCacheWrites(event.usage as Parameters<typeof longCacheWrites>[0]);
                    }
                    const finishReason = toFinishReason(event.delta.stop_reason);
                    const toolCalls: ToolCall[] | undefined = toolCallsInProgress.size > 0
                        ? Array.from(toolCallsInProgress.values()).map(call => ({
                            id: call.id,
                            type: 'function' as const,
                            function: {
                                name: call.name,
                                // A no-argument tool streams no deltas at all.
                                arguments: call.argumentsJson || '{}',
                            },
                        }))
                        : undefined;
                    yield {
                        delta: '',
                        finishReason,
                        ...(toolCalls ? { toolCalls } : {}),
                        usage: {
                            promptTokens,
                            completionTokens,
                            totalTokens: promptTokens + cacheReadTokens + cacheWriteTokens
                                + completionTokens,
                            ...(cacheReadTokens ? { cacheReadTokens } : {}),
                            ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
                            ...(cacheWriteLongTokens ? { cacheWriteLongTokens } : {}),
                        },
                    };
                }
            }
        } catch (error) {
            throw normalizeProviderError(this.providerName, error);
        }
    }

    async countTokens(text: string, model?: string): Promise<number> {
        try {
            // Anthropic has a count_tokens beta API
            const response = await this.client.messages.countTokens({
                model: model || 'claude-3-haiku-20240307',
                messages: [{ role: 'user', content: text }],
            });
            return response.input_tokens;
        } catch (error) {
            // Fallback to estimation if API fails
            console.warn('[Anthropic] Token counting failed, using estimation:', error);
            return Math.ceil(text.length / 4);
        }
    }

    async getPricing(model: string): Promise<ModelPricing> {
        return this.pricingOverride || getPricingFromDB('anthropic', model);
    }

    async testConnection(): Promise<boolean> {
        try {
            await this.countTokens('test', 'claude-3-haiku-20240307');
            return true;
        } catch {
            return false;
        }
    }
}

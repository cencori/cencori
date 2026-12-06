/**
 * The gateway engine: every model request runs here, whichever endpoint it arrived at.
 *
 * One pipeline (provider resolution, tools, guards, failover, settlement, logging) and three
 * wires it can answer in: the Responses API (`/v1/responses`, the main API), OpenAI Chat
 * Completions (`/v1/chat/completions`, kept for OpenAI-compatible clients) and the legacy
 * Cencori shape (`/api/ai/chat`, which every deployed SDK parses). The wire changes only how
 * the answer is written, never what happens to the request.
 */

import { customToolInput, translateCustomTools } from '@/lib/gateway/responses-custom-tools';
import { namespacedCall, translateNamespaceTools, type NamespacedName } from '@/lib/gateway/responses-namespace-tools';
import { asNestedFunctionTool } from '@/lib/gateway/function-tools';
import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { recoverXmlToolCalls, releasableLength } from '@/lib/gateway/tool-call-xml';
import {
    translateResponsesInputItems,
    translateResponsesOutputItems,
    validateToolPairing,
    findTracelessCallTurns,
} from '@/lib/gateway/responses-translate';
import {
    type TokenUsage,
    type UnifiedMessage,
    type Tool,
    type UnifiedChatRequest,
} from '@/lib/providers/base';
import { settleStreamUsage, toOpenAiUsage } from '@/lib/gateway/stream-usage';
import { buildCencoriChatResponse } from '@/lib/gateway/ai-chat-support';
import { estimateTokenCount } from '@/lib/providers/utils';
import { parseRequestControls } from '@/lib/gateway/request-controls';
import { executeGatewayChat, isCreditExhaustedError, streamGatewayChat } from '@/lib/gateway/chat-executor';
import { resolveGatewayProvider } from '@/lib/gateway/providers-setup';
import { mapProviderErrorToHttpResponse } from '@/lib/gateway-reliability';
import type { GatewayContext } from '@/lib/gateway-middleware';
import type { SubscriptionTier } from '@/lib/entitlements';
import type {
    GatewayPerformanceMetrics,
    GatewayPerformanceTracker,
} from '@/lib/gateway/performance';
import { calculateGatewayCharge, type GatewayBillingMode } from '@/lib/gateway/model-access';
import type { QuotaCheckResult } from '@/lib/end-user-billing';
import type { SecurityCheckResult } from '@/lib/safety/multi-layer-check';
import { deTokenize } from '@/lib/safety/custom-data-rules';
import {
    STREAM_GUARD_EMIT_BATCH_CHARS,
    STREAM_GUARD_HOLDBACK_CHARS,
} from '@/lib/gateway/stream-guard';
import { runGatewayOutputGuard } from '@/lib/gateway/output-guard';
import { orgHasOutputPolicies } from '@/lib/governance/policy-enforcement';
import { runGatewayInputPipeline } from '@/lib/gateway/input-guard';
import {
    type ResponsesContentPart,
} from '@/lib/gateway/responses-content';
import {
    preProcessBuiltInTools,
    executeCodeInterpreter,
    indexFileContent,
    type ResponsesBuiltInTool,
    type ToolCallOutput,
} from '@/lib/gateway/v1-responses-tools';
import { storeResponse, getResponse } from '@/lib/gateway/v1-responses-store';
import type { ToolCallPayload } from '@/lib/gateway/v1-types';

// ── Types ──

export type ResponseFormat =
    | { type: 'text' }
    | { type: 'json_object' }
    | { type: 'json_schema'; json_schema: { name: string; description?: string; schema: Record<string, unknown>; strict?: boolean } };

/**
 * Message content and tool output are a string or a list of content parts. An agent's image tool
 * answers with parts, and so does a user turn that carries a screenshot.
 */
export type ResponseInputItem =
    | { type: 'message'; role: 'user' | 'assistant' | 'system'; content: string | ResponsesContentPart[] }
    | { type: 'function_call'; id: string; call_id: string; name: string; namespace?: string; arguments: string; status?: string }
    | { type: 'function_call_output'; call_id: string; output: string | ResponsesContentPart[] }
    | { type: 'file'; filename: string; content: string; mime_type?: string }
    | { type: 'reasoning'; summary?: unknown; content?: unknown; text?: unknown };

export type ResponsesTool = ResponsesBuiltInTool | Tool;

export type ResponsesRequest = {
    model: string;
    input: string | ResponseInputItem[];
    instructions?: string;
    tools?: ResponsesTool[];
    tool_choice?: 'auto' | 'none' | 'required' | { type: 'function'; name: string };
    temperature?: number;
    reasoning?: { effort?: UnifiedChatRequest['reasoningEffort']; summary?: 'auto' | 'concise' | 'detailed' | null };
    max_output_tokens?: number;
    top_p?: number;
    store?: boolean;
    metadata?: Record<string, string>;
    previous_response_id?: string;
    response_format?: ResponseFormat;
    include?: string[];
    parallel_tool_calls?: boolean;
    truncation?: 'auto' | 'disabled';
    stream?: boolean;
    user?: string;
    /** The client's own key for its conversation, used to route to a warm provider cache. */
    prompt_cache_key?: string;
    /** Per-request provider timeout override (ms). */
    timeout_ms?: unknown;
    /** Per-request cost budget (USD). */
    max_cost_usd?: unknown;
};

export type ResponsesUsage = {
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
    input_tokens_details?: {
        cached_tokens?: number;
        text_tokens?: number;
        audio_tokens?: number;
    };
    output_tokens_details?: {
        text_tokens?: number;
        audio_tokens?: number;
    };
};

export type ResponsesOutputItem = {
    id: string;
    type: 'message' | 'function_call' | 'custom_tool_call' | 'web_search_call' | 'file_search_call' | 'code_interpreter_call' | 'reasoning';
    status?: 'completed' | 'failed' | 'in_progress';
    role?: 'assistant';
    content?: Array<{
        type: 'output_text' | 'refusal' | 'reasoning_text';
        text?: string;
        annotations?: Array<unknown>;
    }> | string;
    call_id?: string;
    name?: string;
    /** The namespace a call's tool was offered in (see responses-namespace-tools.ts). */
    namespace?: string;
    arguments?: string;
    /** A `custom_tool_call`'s text (see responses-custom-tools.ts). */
    input?: string;
    /** Thinking trace, OpenAI Responses shape. Replayed verbatim on the next turn. */
    summary?: Array<{ type: string; text?: string }>;
    output?: Record<string, unknown>;
    error?: string;
};

export type ResponsesResponse = {
    id: string;
    object: 'response';
    created: number;
    model: string;
    output: ResponsesOutputItem[];
    usage: ResponsesUsage;
    status: 'completed' | 'failed' | 'in_progress';
    /**
     * Why a failed response failed, in the response object where the Responses API puts it.
     *
     * Clients read `response.error.message` — a sibling of `response` is not looked at — so a
     * failed stream that omits this reports itself as a bare "upstream response failed" and the
     * real cause never leaves the gateway.
     */
    error?: { code: string; message: string };
    metadata?: Record<string, string>;
};

/**
 * How the engine writes its answer. 'responses' is the Responses API, 'openai' is Chat
 * Completions, 'cencori' is the legacy /api/ai/chat superset shape the deployed SDKs parse.
 */
export type GatewayWire = 'responses' | 'openai' | 'cencori';

export type GatewayEngineParams = {
    wire: GatewayWire;
    supabase: ReturnType<typeof import('@/lib/supabaseAdmin').createAdminClient>;
    gatewayCtx: GatewayContext;
    model: string;
    body: ResponsesRequest;
    /** Pre-parsed messages from the security pipeline. When provided, body.input is not re-parsed. */
    messages?: UnifiedMessage[];
    inputText: string;
    inputSecurity: SecurityCheckResult;
    tokenMap?: Map<string, string>;
    endUserId: string | null;
    endUserQuota: QuotaCheckResult | null;
    tier: SubscriptionTier;
    recordEndUserUsage: (usage: {
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
        providerCostUsd: number;
        cencoriChargeUsd: number;
        markupPercentage: number;
    }) => void;
    logSuccess: (meta: {
        provider: string;
        model: string;
        status: 'success' | 'success_fallback' | 'error';
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
        /** Token buckets — see LogRequestParams. */
        cacheReadTokens?: number;
        cacheWriteTokens?: number;
        uncachedPromptTokens?: number;
        providerCostUsd: number;
        cencoriChargeUsd: number;
        markupPercentage: number;
        errorMessage?: string;
        /**
         * Model output, so the request log has something to show in the console.
         * Left unset on guard-blocked paths — nothing was delivered to the caller.
         */
        responseText?: string;
        /**
         * Tool calls the model made, including any recovered from XML markup. An agentic turn
         * often produces no prose at all, so without these the log records that a request happened
         * and nothing whatsoever about the work it did.
         */
        toolCalls?: Array<{ name: string; arguments: string }>;
        /** This response's id, so the log row can be joined to the run it belongs to. */
        responseId?: string;
        /** Why the model stopped: stop, length, tool_calls, content_filter. */
        finishReason?: string;
    }) => void;
    /**
     * Fires once with the full (detokenized) answer when a completion finishes, after the
     * response is built. Used for post-response work such as memory extraction. Must not throw.
     */
    onCompletion?: (result: { fullText: string }) => void;
    incrementUsage: (chargeUsd: number) => void;
    agentId?: string | null;
    shadowMode?: boolean;
    createPendingAction?: (toolCall: ToolCallPayload) => Promise<string | null>;
    createDispatchedAction?: (toolCall: ToolCallPayload) => void;
    /**
     * Request-scoped latency tracker. Preflight completes at provider
     * resolution; provider TTFT and client first byte are marked in the
     * stream loop / non-stream return below. Without this the Responses
     * surface — the one Tensor actually speaks — records no TTFT splits at
     * all, which is why the greeting investigation had server numbers for
     * chat/completions and nothing for /v1/responses.
     */
    performance?: GatewayPerformanceTracker;
    onPerformance?: (metrics: GatewayPerformanceMetrics) => void;
    /**
     * Explicit dashboard opt-in for the legacy output scanner. Absent/false =
     * output passes with zero risk signals; governance policies still enforce.
     */
    securityEnabled?: boolean;
    /**
     * Tool choice already in the provider's shape. The chat wires pass theirs through as
     * sent; the Responses wire leaves it unset and `body.tool_choice` is translated instead.
     */
    toolChoice?: UnifiedChatRequest['toolChoice'];
    frequencyPenalty?: number;
    presencePenalty?: number;
    /**
     * OpenAI `stream_options.include_usage`: on the 'openai' wire, end the stream with one
     * extra chunk carrying `usage` and empty `choices`, as OpenAI does, plus Cencori's
     * `cost_usd`. Off by default.
     */
    includeUsage?: boolean;
    /**
     * Server-side max_tokens enforcement: some providers ignore max_tokens, so the stream is
     * cut off with finish_reason "length" (and non-stream content sliced) past the limit.
     */
    enforceMaxTokens?: boolean;
    /** Speed profile: start a second provider attempt when the first is slow to answer. */
    hedgeDelayMs?: number;
    /**
     * Fast lane: skip the output guard (per-chunk and final) in the critical path. Logging
     * still runs. The caller runs its own safety layers.
     */
    skipOutputGuard?: boolean;
    /** Fast lane: a single upstream attempt, with no gateway retries or fallback. */
    singleProviderAttempt?: boolean;
};

export type GatewayEngineResult =
    | { ok: true; response: NextResponse }
    | { ok: false; status: number; body: Record<string, unknown> };

// ── Input Parsing ──

function parseInputToMessages(
    input: string | ResponseInputItem[],
    instructions?: string,
): UnifiedMessage[] {
    // Single shared translator (see responses-translate.ts): the route already
    // translated once for the security pipeline, and this path only runs when
    // it did not (no pre-parsed messages). Two independent translators is how
    // balanced histories reached providers unbalanced.
    const { messages, dropped } = translateResponsesInputItems(input, instructions);
    if (dropped.length > 0) {
        console.warn('[Gateway/Responses] Translator dropped input items before dispatch', { dropped });
    }
    return messages;
}

function extractTools(tools?: ResponsesTool[]): {
    functionTools: Tool[];
    builtInTools: ResponsesBuiltInTool[];
} {
    const functionTools: Tool[] = [];
    const builtInTools: ResponsesBuiltInTool[] = [];

    if (!tools) return { functionTools, builtInTools };

    for (const given of tools) {
        const tool = asNestedFunctionTool(given);
        if (tool.type === 'function') {
            functionTools.push(tool as Tool);
        } else {
            builtInTools.push(tool as ResponsesBuiltInTool);
        }
    }

    return { functionTools, builtInTools };
}

// ── Response Building ──

function generateId(prefix: string): string {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
}

export function buildResponsesJson(params: {
    /**
     * The id this response is published under. Passed in rather than minted here so that every
     * body built during one execution -- the answer, and the failure bodies -- carries the same id
     * as the request log, which is what lets a run be followed across rows.
     */
    id?: string;
    model: string;
    content: string;
    toolOutputs: ToolCallOutput[];
    functionCalls?: Array<{ id: string; name: string; arguments: string; callId: string }>;
    /** Tools the client offered as `custom`: their calls go back as `custom_tool_call`. */
    customToolNames?: ReadonlySet<string>;
    /** Tools the client offered inside a namespace: their calls go back carrying it. */
    namespacedNames?: ReadonlyMap<string, NamespacedName>;
    usage: {
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
        cacheReadTokens?: number;
    };
    status?: 'completed' | 'failed' | 'in_progress';
    annotations?: Array<{ type: string; start_index: number; end_index: number; url: string; title?: string }>;
    error?: { code: string; message: string };
    metadata?: Record<string, string>;
    /**
     * Provider thinking trace (DeepSeek `reasoning_content`), emitted as a
     * `reasoning` output item ahead of the message — generation order — so
     * the client stores it and the next turn's translation can echo it back.
     * Without this the trace is dropped at the boundary and every follow-up
     * turn 400s deterministically.
     */
    reasoning?: string;
}): ResponsesResponse {
    const output: ResponsesOutputItem[] = [];

    if (params.reasoning) {
        output.push({
            id: generateId('rsn'),
            type: 'reasoning',
            status: 'completed',
            // The full trace in BOTH shapes: `summary` for OpenAI-shape
            // readers, `content` for pipelines that serialize reasoning
            // items through a content field. A reader keeping only one of
            // them still holds the whole trace — a stored item with text in
            // neither is what made client-side echo impossible.
            //
            // `content` is a list of `reasoning_text` parts, as the Responses
            // format defines it, never a bare string. Tensor's runtime types
            // the field as that list, and a string there failed to parse the
            // WHOLE item, summary and all; it was dropped on arrival, so the
            // trace never reached the transcript and DeepSeek 400'd the next
            // tool follow-up ("`reasoning_content` ... must be passed back").
            content: [{ type: 'reasoning_text', text: params.reasoning }],
            summary: [{ type: 'summary_text', text: params.reasoning }],
        });
    }

    if (params.content) {
        output.push({
            id: generateId('msg'),
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: params.content, annotations: params.annotations ?? [] }],
        });
    }

    if (params.functionCalls) {
        for (const fc of params.functionCalls) {
            const named = namespacedCall(fc.name, params.namespacedNames);
            if (params.customToolNames?.has(fc.name)) {
                output.push({
                    id: generateId('ctc'),
                    type: 'custom_tool_call',
                    status: 'completed',
                    call_id: fc.callId,
                    ...named,
                    input: customToolInput(fc.arguments),
                });
                continue;
            }
            output.push({
                id: generateId('fc'),
                type: 'function_call',
                status: 'completed',
                call_id: fc.callId,
                ...named,
                arguments: fc.arguments,
            });
        }
    }

    for (const toolOutput of params.toolOutputs) {
        output.push({
            id: toolOutput.id,
            type: toolOutput.type,
            status: toolOutput.status,
            ...(toolOutput.output ? { output: toolOutput.output } : {}),
            ...(toolOutput.error ? { error: toolOutput.error } : {}),
        });
    }

    return {
        id: params.id ?? generateId('resp'),
        object: 'response',
        created: Math.floor(Date.now() / 1000),
        model: params.model,
        output,
        usage: {
            input_tokens: params.usage.promptTokens,
            output_tokens: params.usage.completionTokens,
            total_tokens: params.usage.totalTokens,
            input_tokens_details: {
                // Cached tokens are part of the prompt, so text tokens are what is left after
                // them; reporting the whole prompt as text double-counted the cached part.
                text_tokens: Math.max(
                    0,
                    params.usage.promptTokens - (params.usage.cacheReadTokens ?? 0),
                ),
                // Always present, never omitted. It was hardcoded to 0, which made prompt
                // caching unobservable — a cold prefix and a fully cached one reported
                // identically — so this now carries the real figure. But the field itself is
                // required by the Responses API shape: the agent runtime deserializes
                // `cached_tokens: i64` with no serde default, so omitting it fails the whole
                // response with "missing field `cached_tokens`" and kills the turn. Unlike
                // /v1/chat/completions, this endpoint cannot express "the provider said
                // nothing" — it reports 0, and 0 here means unknown-or-miss.
                cached_tokens: params.usage.cacheReadTokens ?? 0,
            },
            output_tokens_details: {
                text_tokens: params.usage.completionTokens,
            },
        },
        status: params.status || 'completed',
        ...(params.error ? { error: params.error } : {}),
        ...(params.metadata && Object.keys(params.metadata).length > 0 ? { metadata: params.metadata } : {}),
    };
}

function providerFailureResult(
    error: unknown,
    model: string | undefined,
    wire: GatewayWire,
    providerHint?: string,
): GatewayEngineResult {
    // The provider that was tried lets a plain failover error ("All providers exhausted",
    // an open circuit) be classified and scrubbed; without it the caller got a 500 that
    // named every provider the gateway tried.
    const failure = mapProviderErrorToHttpResponse(error, providerHint, model);
    const body: Record<string, unknown> = {
        error: {
            message: failure.message,
            type: 'invalid_request_error',
            code: failure.error,
        },
        // The Responses shape says so in the body too; the chat shapes never have.
        ...(wire === 'responses' ? { status: 'failed' } : {}),
    };
    if (failure.retryAfter != null) {
        body.retry_after = failure.retryAfter;
    }
    return { ok: false, status: failure.status, body };
}

/**
 * Credit-exhaustion check that survives mocked chat-executor modules in tests:
 * when the mock factory does not re-export the helper, fall back to the
 * message/code shape.
 */
function isCreditExhausted(error: unknown): boolean {
    try {
        if (typeof isCreditExhaustedError === 'function' && isCreditExhaustedError(error)) {
            return true;
        }
    } catch {
        // Fall through to the structural check below.
    }
    return error instanceof Error
        && (error.message.includes('Credit balance exhausted')
            || (error as { code?: unknown }).code === 'credit_balance_exhausted');
}

// ── Chat Completions wire ──

function buildOpenAiCompletionJson(params: {
    model: string;
    content: string;
    toolCalls?: Array<{ id: string; type: string; function: { name: string; arguments: string } }>;
    usage: {
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
        cacheReadTokens?: number;
        cacheWriteTokens?: number;
    };
    finishReason?: string;
    fallbackMeta?: { usedFallback: boolean; originalProvider: string; originalModel: string };
}) {
    const finishReason =
        params.finishReason ||
        (params.toolCalls && params.toolCalls.length > 0 ? 'tool_calls' : 'stop');

    const body: Record<string, unknown> = {
        id: 'chatcmpl-' + crypto.randomUUID().replace(/-/g, '').slice(0, 24),
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: params.model,
        choices: [
            {
                index: 0,
                message: {
                    role: 'assistant',
                    content: params.content,
                    ...(params.toolCalls && params.toolCalls.length > 0
                        ? { tool_calls: params.toolCalls }
                        : {}),
                },
                finish_reason: finishReason,
            },
        ],
        usage: toOpenAiUsage(params.usage),
    };

    if (params.fallbackMeta?.usedFallback) {
        body.fallback_used = true;
        body.original_provider = params.fallbackMeta.originalProvider;
        body.original_model = params.fallbackMeta.originalModel;
    }

    return body;
}

function buildOpenAiStreamChunk(id: string, model: string, delta: Record<string, unknown>, finishReason: string | null) {
    return {
        id,
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [
            {
                index: 0,
                delta,
                finish_reason: finishReason,
            },
        ],
    };
}

// ── Streaming ──

export function buildResponsesStreamChunk(params: {
    type: 'response.in_progress' | 'response.output_text.delta' | 'response.output_text.done' | 'response.function_call_arguments.delta' | 'response.function_call_arguments.done' | 'response.web_search_call.completed' | 'response.file_search_call.completed' | 'response.code_interpreter_call.completed' | 'response.output_item.added' | 'response.output_item.done' | 'response.reasoning_text.delta' | 'response.done';
    data: Record<string, unknown>;
}): string {
    return `event: ${params.type}\ndata: ${JSON.stringify(params.data)}\n\n`;
}

// ── Main Execution ──

/**
 * The key a provider routes cache lookups by. A client that names its
 * conversation gets a cache of its own: an agent sends the same growing
 * prefix on every step, and a key shared by a whole project spreads those
 * requests across machines that have never seen it. The project is folded in
 * so one tenant's key can never address another's cache; without a client key
 * the project and model are the best stable thing there is.
 */
export function promptCacheKey(clientKey: unknown, projectId: string, model: string): string {
    if (typeof clientKey !== 'string' || !clientKey) return `cencori:${projectId}:${model}`;
    // Hashed, not joined: providers cap the key at 64 characters, and a
    // project id with a conversation id on the end is longer than that.
    const digest = createHash('sha256').update(`${projectId}\n${clientKey}`).digest('hex');
    return `cencori:${digest.slice(0, 48)}`;
}

/**
 * The gateway engine: the one path every model request takes, whichever door it came in by.
 *
 * `/v1/responses`, `/v1/chat/completions` and `/api/ai/chat` used to run two executors that
 * did the same work twice and drifted apart. They now share this one; what differs is only
 * the wire each speaks, written at the edges (see `wire` and the encoders above).
 */
export async function runGatewayEngine(
    params: GatewayEngineParams
): Promise<GatewayEngineResult> {
    const { gatewayCtx, model, body, inputSecurity, inputText, tokenMap, tier, wire } = params;
    const isResponsesWire = wire === 'responses';
    const isCencoriWire = wire === 'cencori';
    const effectiveTokenMap = new Map(tokenMap ?? []);
    // One id for this execution, so the response, its failure bodies and the request log all agree.
    const responseId = generateId('resp');
    // Which provider the request was resolved to, once it is known, for classifying failures.
    let providerHint: string | undefined;
    const fail = (status: number, payload: Record<string, unknown>): GatewayEngineResult => ({
        ok: false,
        status,
        body: isResponsesWire ? { ...payload, status: 'failed' } : payload,
    });

    try {
        const controls = parseRequestControls(body);
        if ('error' in controls) {
            return fail(400, {
                error: {
                    message: controls.error,
                    type: 'invalid_request_error',
                    code: 'invalid_request_controls',
                },
            });
        }

        // Media decides which model `auto` may pick: one that can see, when the turn carries
        // images or PDFs. Read off the translated messages so every door counts it the same way.
        const turnHasMedia = (params.messages ?? []).some(
            (m) => (m.images?.length ?? 0) > 0 || (m.files?.length ?? 0) > 0
        );

        params.performance?.step('input_pipeline');
        const resolved = await resolveGatewayProvider({
            supabase: params.supabase,
            projectId: gatewayCtx.projectId,
            organizationId: gatewayCtx.organizationId,
            requestedModel: model,
            tensorModelPolicy: gatewayCtx.tensorModelPolicy,
            allowedModels: gatewayCtx.allowedModels,
            sponsoredModels: gatewayCtx.sponsoredModels,
            autoRouterInput: {
                text: params.messages?.map((m) => m.content ?? '').join('\n') ?? inputText ?? null,
                tools: (body.tools as unknown[] | null) ?? null,
                hasImage: turnHasMedia,
            },
        });
        providerHint = resolved.providerName;

        // Separate function tools from built-in tools
        // Custom tools (Codex's apply_patch) become function tools every provider can call.
        // So do namespaces (every MCP server's tools, from Tensor's runtime), flattened first so a
        // custom tool inside one is translated too.
        const { tools: flatTools, namespacedNames } = translateNamespaceTools(body.tools);
        const { tools: requestTools, customToolNames } = translateCustomTools(flatTools);
        const { functionTools, builtInTools } = extractTools(requestTools as ResponsesTool[] | undefined);
        // Tools this endpoint can't run are refused by name. Dropping one
        // quietly left the model without the tool the caller asked for, and a
        // tool_choice naming it then failed for no visible reason.
        if (builtInTools.some((tool) => (tool as { type?: string }).type === 'image_generation')) {
            return fail(400, {
                error: {
                    message: "The image_generation tool isn't available on /v1/responses. Generate images with POST /v1/images/generations.",
                    type: 'invalid_request_error',
                    code: 'unsupported_tool',
                },
            });
        }
        params.performance?.step('provider');
        params.performance?.markPreflightComplete();

        // Make files supplied on this request searchable during this request,
        // before built-in file_search is pre-processed.
        if (builtInTools.some(tool => tool.type === 'file_search') && typeof body.input !== 'string') {
            const fileItems = body.input.filter((i): i is { type: 'file'; filename: string; content: string; mime_type?: string } => i.type === 'file');
            for (const file of fileItems) {
                await indexFileContent(gatewayCtx.projectId, file.filename, file.content);
            }
        }

        // Pre-process built-in tools (web search, file search)
        const userInputText = typeof body.input === 'string' ? body.input : '';
        const preProcessResult = builtInTools.length > 0
            ? await preProcessBuiltInTools(
                  userInputText || inputText,
                  builtInTools,
                  gatewayCtx.projectId,
                  undefined,
                  { organizationId: gatewayCtx.organizationId, tier: gatewayCtx.tier, requestId: gatewayCtx.requestId, covered: gatewayCtx.businessPlanCovered === true },
              )
            : { systemContext: '', toolOutputs: [] as ToolCallOutput[] };

        // Search/file results are untrusted external input and can contain
        // prompt injection or project-rule matches. Scan and transform them
        // before they become a privileged system message.
        if (preProcessResult.systemContext) {
            const contextPipeline = await runGatewayInputPipeline({
                supabase: params.supabase,
                projectId: gatewayCtx.projectId,
                apiKeyId: gatewayCtx.apiKeyId,
                environment: gatewayCtx.environment,
                tier,
                messages: [{ role: 'user', content: preProcessResult.systemContext }],
                endUserId: params.endUserId,
            });
            if (!contextPipeline.ok) {
                preProcessResult.systemContext = '';
                for (const output of preProcessResult.toolOutputs) {
                    output.status = 'failed';
                    output.error = 'Retrieved context was blocked by the project security policy';
                    delete output.output;
                }
            } else {
                preProcessResult.systemContext = contextPipeline.messages[0]?.content ?? '';
                // Do not merge the external context's token map. Tokens from
                // web/file results must stay redacted in model output rather
                // than being rehydrated into newly fetched sensitive data.
            }
        }

        const messages = params.messages ?? parseInputToMessages(body.input, body.instructions);

        // Inject built-in tool context as system message
        if (preProcessResult.systemContext) {
            const citationInstruction = builtInTools.some(t => t.type === 'web_search_preview')
                ? `\n\nWhen citing information from search results, reference them using [N] notation where N is the result number (e.g., [1], [2]).`
                : '';
            messages.unshift({
                role: 'system',
                content: `You have access to the following real-time information. Use it to answer the user's question naturally.${citationInstruction}\n\n${preProcessResult.systemContext}`,
            });
        }

        // Resolve previous_response_id: fetch prior response and replay its output
        // through the shared translator — the same shapes as live input, full
        // `tool_calls` and reasoning included. The old replay emitted a bare
        // `toolCallId` with no calls, so chained runs replayed tool history
        // the provider could not see and 400'd on pairing.
        if (body.previous_response_id) {
            const prior = await getResponse(params.supabase, gatewayCtx.projectId, body.previous_response_id);
            if (prior) {
                const { messages: priorMessages, dropped: priorDropped } =
                    translateResponsesOutputItems(prior.output);
                if (priorDropped.length > 0) {
                    console.warn('[Gateway/Responses] Translator dropped stored items before dispatch', {
                        requestId: gatewayCtx.requestId,
                        responseId: body.previous_response_id,
                        dropped: priorDropped,
                    });
                }
                let insertAt = 0;
                while (insertAt < messages.length && messages[insertAt].role === 'system') insertAt++;
                messages.splice(insertAt, 0, ...priorMessages);
            }
        }

        // Fail fast on unbalanced tool history: an assistant turn declaring a
        // call no `tool` turn answers (or vice versa) is a provider 400 after
        // seconds of burned generation. The translator warns on every drop
        // above; this catches histories that arrived unbalanced, before any
        // provider sees them. Split blocks stay warnings — tolerated by some
        // providers, rejected by strict ones.
        //
        // Refused on the Responses wire only. Chat Completions has always passed
        // a history straight through, and some providers accept one this check
        // would stop; its callers keep that behaviour.
        const pairingViolations = validateToolPairing(messages);
        if (pairingViolations.length > 0) {
            console.warn('[Gateway/Responses] Tool pairing check before provider dispatch', {
                requestId: gatewayCtx.requestId,
                model: resolved.model,
                violations: pairingViolations,
            });
            const hard = pairingViolations.filter((v) => v.kind !== 'split_block');
            if (hard.length > 0 && isResponsesWire) {
                const first = hard[0];
                const detail = first.kind === 'dangling_call'
                    ? `assistant tool call '${first.id}' has no answering tool message`
                    : `tool message for '${first.id}' answers a call the history never declares`;
                return fail(400, {
                    error: {
                        message: `Unbalanced tool history: ${detail}. Resend the turn with every function_call paired to its function_call_output.`,
                        type: 'invalid_request_error',
                        code: 'unbalanced_tool_history',
                    },
                });
            }
        }

        const tracelessCallIds = findTracelessCallTurns(messages);
        if (tracelessCallIds.length > 0) {
            console.warn('[Gateway/Responses] Tool-call turn without its thinking trace; provider may require reasoning_content back', {
                requestId: gatewayCtx.requestId,
                model: resolved.model,
                callIds: tracelessCallIds,
            });
        }

        // Handle response_format: json_schema → hidden structured output tool
        let forceSchemaResult = false;
        let schemaToolName: string | null = null;
        if (body.response_format?.type === 'json_schema') {
            const schema = body.response_format.json_schema;
            schemaToolName = schema.name || 'structured_output';
            const schemaTool: Tool = {
                type: 'function',
                function: {
                    name: schemaToolName,
                    description: schema.description || 'Generate structured output matching the provided schema',
                    parameters: schema.schema,
                },
            };
            functionTools.push(schemaTool);
            forceSchemaResult = true;
        }

        if (functionTools.length > 0 && resolved.provider.supportsTools === false) {
            try {
                params.logSuccess({
                    provider: resolved.providerName,
                    model: resolved.model,
                    status: 'error',
                    promptTokens: 0,
                    completionTokens: 0,
                    totalTokens: 0,
                    providerCostUsd: 0,
                    cencoriChargeUsd: 0,
                    markupPercentage: 0,
                    errorMessage: `Tool calling is not implemented for provider '${resolved.providerName}'.`,
                });
            } catch {
                // Logging must never break the error response.
            }
            return fail(400, {
                error: {
                    message: `Tool calling is not implemented for provider '${resolved.providerName}'.`,
                    type: 'invalid_request_error',
                    code: 'tools_not_supported_by_provider',
                },
            });
        }

        const toolNames = functionTools.map(tool => tool.function.name);
        const chatRequest: UnifiedChatRequest = {
            messages,
            model: resolved.model,
            temperature: body.temperature,
            reasoningEffort: body.reasoning?.effort,
            maxTokens: body.max_output_tokens,
            stream: body.stream || false,
            tools: functionTools.length > 0 ? functionTools : undefined,
            toolChoice: forceSchemaResult && schemaToolName
                ? { type: 'function' as const, function: { name: schemaToolName } }
                : params.toolChoice !== undefined
                ? params.toolChoice
                : body.tool_choice === 'none'
                ? 'none'
                : body.tool_choice === 'required'
                ? 'required'
                : body.tool_choice && typeof body.tool_choice === 'object' && 'name' in body.tool_choice
                ? { type: 'function' as const, function: { name: (body.tool_choice as { name: string }).name } }
                : undefined,
            truncation: body.truncation,
            parallelToolCalls: body.parallel_tool_calls,
            userId: params.endUserId || undefined,
            frequencyPenalty: params.frequencyPenalty,
            presencePenalty: params.presencePenalty,
            timeoutMs: controls.timeoutMs,
            maxCostUsd: controls.maxCostUsd,
            promptCacheKey: promptCacheKey(body.prompt_cache_key, gatewayCtx.projectId, resolved.model),
        };

        // Check if code_interpreter is enabled
        const codeInterpreterEnabled = builtInTools.some(t => t.type === 'code_interpreter');

        const recordActions = async (
            calls: Array<{ id: string; name: string; arguments: string }>
        ): Promise<string[]> => {
            const pendingIds: string[] = [];
            if (!params.agentId || calls.length === 0) return pendingIds;
            if (params.shadowMode && params.createPendingAction) {
                for (const tc of calls) {
                    const id = await params.createPendingAction({
                        tool_call_id: tc.id,
                        tool: tc.name,
                        arguments: tc.arguments,
                    });
                    if (id) pendingIds.push(id);
                }
            } else if (params.createDispatchedAction) {
                for (const tc of calls) {
                    params.createDispatchedAction({
                        tool_call_id: tc.id,
                        tool: tc.name,
                        arguments: tc.arguments,
                    });
                }
            }
            return pendingIds;
        };

        const runOutputGuard = (outputText: string, actualModel: string) => params.skipOutputGuard
            ? Promise.resolve({ ok: true as const })
            : runGatewayOutputGuard({
                supabase: params.supabase,
                projectId: gatewayCtx.projectId,
                apiKeyId: gatewayCtx.apiKeyId,
                environment: gatewayCtx.environment,
                outputText,
                inputText,
                inputSecurity,
                conversationHistory: messages,
                endUserId: params.endUserId,
                organizationId: gatewayCtx.organizationId,
                model: actualModel,
                region: gatewayCtx.countryCode,
                securityEnabled: params.securityEnabled,
            });

        if (!body.stream) {
            // ── Non-Streaming ──
            const result = await executeGatewayChat({
                supabase: params.supabase,
                projectId: gatewayCtx.projectId,
                organizationId: gatewayCtx.organizationId,
                allowedModels: gatewayCtx.allowedModels,
                sponsoredModels: gatewayCtx.sponsoredModels,
                tensorModelPolicy: gatewayCtx.tensorModelPolicy,
                tier,
                request: chatRequest,
                resolved,
                requestId: gatewayCtx.requestId,
                performance: params.performance,
                singleProviderAttempt: params.singleProviderAttempt,
            });

            let content = result.content;
            if (effectiveTokenMap.size > 0) {
                content = deTokenize(content, effectiveTokenMap);
            }
            // Same placeholder treatment as visible text: the trace is
            // replayed to the provider, not shown, but stored markers must
            // not leak into it either.
            let reasoning = result.reasoning;
            if (reasoning && effectiveTokenMap.size > 0) {
                reasoning = deTokenize(reasoning, effectiveTokenMap);
            }

            // Server-side max_tokens enforcement: some providers/models
            // ignore the parameter.
            if (params.enforceMaxTokens && chatRequest.maxTokens && estimateTokenCount(content) > chatRequest.maxTokens) {
                content = content.slice(0, chatRequest.maxTokens * 4);
            }

            // Extract structured output from tool call if response_format was json_schema
            if (forceSchemaResult && schemaToolName && result.toolCalls?.length) {
                const schemaCall = result.toolCalls.find(tc => tc.function.name === schemaToolName);
                if (schemaCall?.function.arguments) {
                    content = schemaCall.function.arguments;
                }
            }

            /*
             * Some models write the tool-call syntax into the message instead of emitting a call.
             * Nothing downstream looks for that: the runtime records it as assistant text, the tool
             * never runs, and the user is shown the markup. Recovering it here puts the call back on
             * the ordinary path, where it meets the same approval and sandbox checks as any other.
             *
             * Only tools this request actually advertised are recovered, so a model quoting or
             * explaining the syntax stays text.
             */
            const recovered = recoverXmlToolCalls(content, toolNames);
            if (recovered.calls.length > 0) {
                console.warn('[Gateway] Recovered tool calls written as text', {
                    model: result.actualModel,
                    recovered: recovered.calls.length,
                    structured: result.toolCalls?.length ?? 0,
                });
            }
            content = recovered.text;
            const calls = [
                ...(result.toolCalls ?? []).map(tc => ({
                    id: tc.id,
                    type: tc.type || 'function',
                    name: tc.function.name,
                    arguments: tc.function.arguments,
                })),
                ...recovered.calls.map(call => ({
                    id: generateId('call'),
                    type: 'function',
                    name: call.name,
                    arguments: call.arguments,
                })),
            ];
            /**
             * A turn that called a tool did not stop. The provider reported `stop` because it
             * believed it had written prose, and a client following the OpenAI contract reads that
             * as a final answer and never runs the call — which would leave the recovery pointless.
             */
            const finishReason = recovered.calls.length > 0
                ? 'tool_calls'
                : result.finishReason || (calls.length > 0 ? 'tool_calls' : 'stop');

            // Guard both visible text and model-generated tool arguments.
            const outputTextForGuard = [
                content,
                ...calls.map(call => call.arguments || ''),
            ].filter(Boolean).join('\n');
            const outputCheck = await runOutputGuard(outputTextForGuard, result.actualModel);

            const providerLogName = resolved.customProviderTag || result.actualProvider;
            if (!outputCheck.ok) {
                params.logSuccess({
                    provider: providerLogName,
                    model: result.actualModel,
                    status: 'error',
                    promptTokens: result.usage.promptTokens,
                    completionTokens: result.usage.completionTokens,
                    totalTokens: result.usage.totalTokens,
                    cacheReadTokens: result.usage.cacheReadTokens,
                    cacheWriteTokens: result.usage.cacheWriteTokens,
                    uncachedPromptTokens: result.usage.uncachedPromptTokens,
                    providerCostUsd: result.cost.providerCostUsd,
                    cencoriChargeUsd: result.cost.cencoriChargeUsd,
                    markupPercentage: result.cost.markupPercentage,
                    errorMessage: outputCheck.message,
                    finishReason: result.finishReason,
                });
                params.incrementUsage(result.cost.cencoriChargeUsd);
                params.recordEndUserUsage({
                    promptTokens: result.usage.promptTokens,
                    completionTokens: result.usage.completionTokens,
                    totalTokens: result.usage.totalTokens,
                    providerCostUsd: result.cost.providerCostUsd,
                    cencoriChargeUsd: result.cost.cencoriChargeUsd,
                    markupPercentage: result.cost.markupPercentage,
                });
                return {
                    ok: false,
                    status: outputCheck.status,
                    body: {
                        error: {
                            message: outputCheck.message,
                            type: 'invalid_request_error',
                            code: outputCheck.code,
                        },
                        ...(!isResponsesWire && outputCheck.reasons ? { reasons: outputCheck.reasons } : {}),
                    },
                };
            }

            // Code Interpreter: if the model generated code, execute it
            const codeOutputs: ToolCallOutput[] = [...preProcessResult.toolOutputs];
            if (codeInterpreterEnabled && content) {
                const codeBlock = extractCodeBlock(content);
                if (codeBlock) {
                    const ciResult = await executeCodeInterpreter(codeBlock.code, codeBlock.language);
                    codeOutputs.push(ciResult);
                }
            }

            await recordActions(calls);

            params.logSuccess({
                provider: providerLogName,
                model: result.actualModel,
                status: result.usedFallback ? 'success_fallback' : 'success',
                promptTokens: result.usage.promptTokens,
                completionTokens: result.usage.completionTokens,
                totalTokens: result.usage.totalTokens,
                cacheReadTokens: result.usage.cacheReadTokens,
                cacheWriteTokens: result.usage.cacheWriteTokens,
                uncachedPromptTokens: result.usage.uncachedPromptTokens,
                providerCostUsd: result.cost.providerCostUsd,
                cencoriChargeUsd: result.cost.cencoriChargeUsd,
                markupPercentage: result.cost.markupPercentage,
                responseText: content,
                responseId,
                finishReason,
                toolCalls: calls.map(tc => ({
                    name: tc.name,
                    arguments: tc.arguments,
                })),
            });
            params.incrementUsage(result.cost.cencoriChargeUsd);
            params.recordEndUserUsage({
                promptTokens: result.usage.promptTokens,
                completionTokens: result.usage.completionTokens,
                totalTokens: result.usage.totalTokens,
                providerCostUsd: result.cost.providerCostUsd,
                cencoriChargeUsd: result.cost.cencoriChargeUsd,
                markupPercentage: result.cost.markupPercentage,
            });

            let json: Record<string, unknown>;
            if (isResponsesWire) {
                const annotations = buildAnnotations(content, preProcessResult.toolOutputs);

                // An empty stop settles rather than fails (policy: flag, don't
                // fail), but it must never be silent: the marker travels in the
                // stored response and the warning names the turn for log search.
                const isEmptyCompletion =
                    !content && calls.length === 0 && codeOutputs.length === 0;
                if (isEmptyCompletion) {
                    console.warn('[Gateway/Responses] Empty completion settled with no message', {
                        requestId: gatewayCtx.requestId,
                        responseId,
                        model: result.actualModel,
                        provider: result.actualProvider,
                        promptTokens: result.usage.promptTokens,
                    });
                }

                const responsesJson = buildResponsesJson({
                    id: responseId,
                    model: result.actualModel,
                    content,
                    toolOutputs: codeOutputs,
                    functionCalls: calls.map(tc => ({ id: tc.id, name: tc.name, arguments: tc.arguments, callId: tc.id })),
                    customToolNames,
                    namespacedNames,
                    usage: result.usage,
                    annotations,
                    metadata: isEmptyCompletion
                        ? { ...(body.metadata ?? {}), cencori_empty_completion: 'true' }
                        : body.metadata,
                    ...(reasoning ? { reasoning } : {}),
                });

                if (body.store !== false) {
                    await storeResponse(
                        params.supabase,
                        gatewayCtx.projectId,
                        gatewayCtx.organizationId,
                        responsesJson,
                    );
                }
                json = responsesJson as unknown as Record<string, unknown>;
            } else {
                // Undefined, not an empty array, when nothing was called: the Cencori wire contract
                // publishes `tool_calls: null` for a turn with no calls, and the SDKs read that field.
                const openAiToolCalls = calls.length > 0
                    ? calls.map(tc => ({ id: tc.id, type: tc.type, function: { name: tc.name, arguments: tc.arguments } }))
                    : undefined;
                json = isCencoriWire
                    ? buildCencoriChatResponse({
                          content,
                          actualModel: result.actualModel,
                          actualProvider: providerLogName,
                          usage: result.usage,
                          costUsd: result.cost.cencoriChargeUsd,
                          finishReason,
                          toolCalls: openAiToolCalls,
                          usedFallback: result.usedFallback,
                          originalModel: result.originalModel,
                          originalProvider: result.originalProvider,
                      })
                    : buildOpenAiCompletionJson({
                          model: result.actualModel,
                          content,
                          toolCalls: openAiToolCalls,
                          usage: result.usage,
                          finishReason,
                          fallbackMeta: result.usedFallback
                              ? {
                                    usedFallback: true,
                                    originalProvider: result.originalProvider,
                                    originalModel: result.originalModel,
                                }
                              : undefined,
                      });
            }

            params.onCompletion?.({ fullText: content });
            params.performance?.markClientFirstByte();
            params.performance?.markComplete(result.usage.completionTokens);
            if (params.performance) {
                params.onPerformance?.(params.performance.snapshot());
            }

            return { ok: true, response: NextResponse.json(json) };
        }

        // ── Streaming ──
        const streamAbort = new AbortController();
        let cancelled = false;
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        // Holdback and per-batch guard only matter when a policy can stop or
        // redact output. With none there is nothing to wait for: each chunk is
        // released as it arrives. The full-output check at completion still runs.
        const streamGuardActivePromise = params.skipOutputGuard
            ? Promise.resolve(false)
            : orgHasOutputPolicies(
                params.supabase,
                gatewayCtx.organizationId,
                gatewayCtx.projectId,
            );
        const stream = new ReadableStream({
            async start(controller) {
                const encoder = new TextEncoder();
                const streamGuardActive = await streamGuardActivePromise;
                const holdbackChars = streamGuardActive ? STREAM_GUARD_HOLDBACK_CHARS : 0;
                const emitBatchChars = streamGuardActive ? STREAM_GUARD_EMIT_BATCH_CHARS : 1;
                const send = (text: string) => controller.enqueue(encoder.encode(text));
                const sse = (payload: unknown) => send(`data: ${JSON.stringify(payload)}\n\n`);
                // One id for every chunk of a chat stream, as OpenAI sends it.
                const completionId = 'chatcmpl-' + crypto.randomUUID().replace(/-/g, '').slice(0, 24);
                const chatChunk = (chunkModel: string, delta: Record<string, unknown>, finishReason: string | null) =>
                    buildOpenAiStreamChunk(completionId, chunkModel, delta, finishReason);

                if (isResponsesWire) {
                    // The runtime's idle clock advances on parsed SSE events, not comments.
                    // This standard event keeps the connection alive without fake assistant text.
                    // Chat clients read only `data:` lines and would choke on it, so it is
                    // sent on this wire alone.
                    heartbeat = setInterval(() => {
                        if (cancelled) return;
                        const response = buildResponsesJson({
                            id: responseId,
                            model: body.model || model,
                            content: '',
                            toolOutputs: [],
                            usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
                            status: 'in_progress',
                            metadata: body.metadata,
                        });
                        send(buildResponsesStreamChunk({
                            type: 'response.in_progress',
                            data: { type: 'response.in_progress', response },
                        }));
                    }, 15_000);
                }
                let fullText = '';
                let completed = false;
                let tokenLimitReached = false;
                // Tracks whether an ai_requests row was already written for this
                // stream (success or output-block). The catch below must not
                // write a second error row when post-log steps (storeResponse,
                // enqueue) throw after a successful settlement.
                let successLogged = false;
                // Thinking trace, accumulated exactly like visible text and
                // persisted as a `reasoning` output item at completion.
                let fullReasoning = '';
                /**
                 * The thinking trace, streamed as the model produces it rather than held to the
                 * end. A thinking model spends most of each step here, and held back it was a
                 * silent stretch of seconds before the whole step landed at once. Sent as the
                 * Responses events a client streams reasoning from: the item opens, its text
                 * arrives in deltas, and it closes before the reply or any call begins.
                 *
                 * Held to the end, as before, while placeholders stand in for redacted values:
                 * swapping them back needs the whole text, and a raw placeholder must not reach
                 * the client. Chat wires have never carried the trace while streaming.
                 */
                const streamsReasoning = isResponsesWire && effectiveTokenMap.size === 0;
                let reasoningItemId: string | null = null;
                let reasoningClosed = false;
                const streamReasoning = (delta: string) => {
                    if (!streamsReasoning || reasoningClosed || !delta) return;
                    if (!reasoningItemId) {
                        reasoningItemId = generateId('rsn');
                        send(buildResponsesStreamChunk({
                            type: 'response.output_item.added',
                            data: {
                                output_index: 0,
                                item: { id: reasoningItemId, type: 'reasoning', summary: [], content: [] },
                            },
                        }));
                    }
                    params.performance?.markClientFirstByte();
                    send(buildResponsesStreamChunk({
                        type: 'response.reasoning_text.delta',
                        data: { item_id: reasoningItemId, output_index: 0, content_index: 0, delta },
                    }));
                };
                /** Closes the streamed trace with its whole text, before anything after it is sent. */
                const closeReasoning = () => {
                    if (!reasoningItemId || reasoningClosed) return;
                    reasoningClosed = true;
                    send(buildResponsesStreamChunk({
                        type: 'response.output_item.done',
                        data: {
                            output_index: 0,
                            item: {
                                id: reasoningItemId,
                                type: 'reasoning',
                                summary: [{ type: 'summary_text', text: fullReasoning }],
                                content: [{ type: 'reasoning_text', text: fullReasoning }],
                            },
                        },
                    }));
                };
                // Real usage from the provider when the adapter reports it.
                let reportedUsage: TokenUsage | undefined;
                const collectedToolCalls: Record<string, { id: string; type: string; name: string; arguments: string }> = {};
                const collectedBuiltinToolOutputs: ToolCallOutput[] = [...preProcessResult.toolOutputs];
                // What the stream has said about who answered, for fallback metadata and settlement.
                let lastMeta: {
                    actualModel: string;
                    actualProvider: string;
                    usedFallback: boolean;
                    originalProvider: string;
                    originalModel: string;
                    billingMode: GatewayBillingMode;
                } | null = null;
                let fallbackMetadataEmitted = false;

                /**
                 * How much of the raw `fullText` has been released, and the detokenized text that
                 * release produced. Hold back a short rolling boundary, run the cumulative guard
                 * before every release, and run the full-output guard at completion: no text
                 * reaches the client that the guard has not already seen.
                 */
                let releasedRawLength = 0;
                let emittedText = '';
                /**
                 * Structured output replaces `fullText` wholesale with the schema tool's arguments
                 * at completion, so there is no prefix that can be released early: whatever the
                 * model emits as text is discarded. That mode stays buffered.
                 */
                const releasesIncrementally = !(forceSchemaResult && schemaToolName);

                const detokenize = (text: string) =>
                    effectiveTokenMap.size > 0 ? deTokenize(text, effectiveTokenMap) : text;

                /** One piece of approved answer text, in this wire's shape. */
                const emitTextDelta = (text: string) => {
                    if (!text) return;
                    params.performance?.markClientFirstByte();
                    if (isResponsesWire) {
                        send(buildResponsesStreamChunk({
                            type: 'response.output_text.delta',
                            data: { delta: text, index: 0 },
                        }));
                    } else if (isCencoriWire) {
                        const payload: Record<string, unknown> = { delta: text };
                        if (lastMeta?.usedFallback && !fallbackMetadataEmitted) {
                            payload.fallback_used = true;
                            payload.original_provider = lastMeta.originalProvider;
                            payload.original_model = lastMeta.originalModel;
                            fallbackMetadataEmitted = true;
                        }
                        sse(payload);
                    } else {
                        sse(chatChunk(lastMeta?.actualModel ?? resolved.model, { content: text }, null));
                    }
                };

                /**
                 * Never split a tokenization placeholder (for example "[EMAIL_1]") at the release
                 * boundary. A partial placeholder cannot be detokenized and would leak the
                 * internal marker to the client.
                 */
                const safeReleaseEnd = (proposedEnd: number) => {
                    // Nothing from the first `<tool_call>` onward, and nothing that might be the
                    // start of one. A block written as text is recovered into a real call at
                    // completion, but only if it has not already been streamed to the client --
                    // released text cannot be taken back, and markup on screen is the bug.
                    let safeEnd = Math.min(proposedEnd, releasableLength(fullText));
                    if (effectiveTokenMap.size > 0 && proposedEnd < fullText.length) {
                        const prefix = fullText.slice(0, proposedEnd);
                        for (const placeholder of effectiveTokenMap.keys()) {
                            const maxPartialLength = Math.min(placeholder.length - 1, prefix.length);
                            for (let partialLength = maxPartialLength; partialLength > 0; partialLength--) {
                                if (prefix.endsWith(placeholder.slice(0, partialLength))) {
                                    safeEnd = Math.min(safeEnd, proposedEnd - partialLength);
                                    break;
                                }
                            }
                        }
                    }

                    // Avoid emitting half of a UTF-16 surrogate pair.
                    if (safeEnd > 0) {
                        const previousCodeUnit = fullText.charCodeAt(safeEnd - 1);
                        if (previousCodeUnit >= 0xd800 && previousCodeUnit <= 0xdbff) {
                            safeEnd -= 1;
                        }
                    }
                    return Math.max(releasedRawLength, safeEnd);
                };

                /** Emits everything approved so far that the client has not already received. */
                const releaseApprovedText = () => {
                    closeReasoning();
                    const releaseEnd = safeReleaseEnd(
                        Math.max(releasedRawLength, fullText.length - holdbackChars)
                    );
                    if (releaseEnd <= releasedRawLength) return;

                    const approvedText = detokenize(fullText.slice(0, releaseEnd));
                    // Detokenizing a longer prefix must not rewrite what the client already has.
                    if (!approvedText.startsWith(emittedText)) return;

                    const delta = approvedText.slice(emittedText.length);
                    releasedRawLength = releaseEnd;
                    if (!delta) return;
                    emittedText = approvedText;
                    emitTextDelta(delta);
                };

                /** Token counts, price and charge for what the stream produced, then the log row and usage. */
                const settle = async (meta: {
                    finishReason: string;
                    toolCalls: Array<{ name: string; arguments: string }>;
                    blocked?: boolean;
                    errorMessage?: string;
                }) => {
                    const settledMeta = lastMeta ?? {
                        actualModel: resolved.model,
                        actualProvider: resolved.providerName,
                        usedFallback: false,
                        originalProvider: resolved.providerName,
                        originalModel: resolved.model,
                        billingMode: 'standard' as GatewayBillingMode,
                    };
                    const streamProvider =
                        settledMeta.actualProvider !== resolved.providerName
                        && resolved.router.hasProvider(settledMeta.actualProvider)
                            ? resolved.router.getProvider(settledMeta.actualProvider)
                            : resolved.provider;
                    const pricing = await streamProvider.getPricing(settledMeta.actualModel);
                    const figures = await settleStreamUsage({
                        reported: reportedUsage,
                        pricing,
                        provider: settledMeta.actualProvider,
                        model: settledMeta.actualModel,
                        budgetUsd: controls.maxCostUsd,
                        estimate: async () => {
                            const promptText = messages.map(m => m.content).join(' ');
                            try {
                                return {
                                    promptTokens: await streamProvider.countTokens(promptText, settledMeta.actualModel),
                                    completionTokens: await streamProvider.countTokens(fullText, settledMeta.actualModel),
                                };
                            } catch {
                                return {
                                    promptTokens: Math.max(1, Math.ceil(promptText.length / 4)),
                                    completionTokens: Math.max(1, Math.ceil(fullText.length / 4)),
                                };
                            }
                        },
                    });
                    const { cencoriChargeUsd, markupPercentage } = calculateGatewayCharge(
                        figures.providerCostUsd,
                        pricing,
                        settledMeta.billingMode,
                    );

                    params.logSuccess({
                        provider: resolved.customProviderTag || settledMeta.actualProvider,
                        model: settledMeta.actualModel,
                        status: meta.blocked
                            ? 'error'
                            : settledMeta.usedFallback ? 'success_fallback' : 'success',
                        promptTokens: figures.promptTokens,
                        completionTokens: figures.completionTokens,
                        totalTokens: figures.totalTokens,
                        cacheReadTokens: figures.cacheReadTokens,
                        cacheWriteTokens: figures.cacheWriteTokens,
                        uncachedPromptTokens: figures.uncachedPromptTokens,
                        providerCostUsd: figures.providerCostUsd,
                        cencoriChargeUsd,
                        markupPercentage,
                        errorMessage: meta.errorMessage,
                        finishReason: meta.finishReason,
                        // A blocked answer was never delivered, so the Responses log keeps no text
                        // for it; the chat wires have always logged what the guard stopped.
                        ...(meta.blocked
                            ? (isResponsesWire ? {} : { responseText: fullText })
                            : {
                                responseText: fullText,
                                responseId,
                                toolCalls: meta.toolCalls,
                            }),
                    });
                    successLogged = true;
                    params.incrementUsage(cencoriChargeUsd);
                    params.recordEndUserUsage({
                        promptTokens: figures.promptTokens,
                        completionTokens: figures.completionTokens,
                        totalTokens: figures.totalTokens,
                        providerCostUsd: figures.providerCostUsd,
                        cencoriChargeUsd,
                        markupPercentage,
                    });
                    return { ...figures, cencoriChargeUsd, meta: settledMeta };
                };

                const finishPerformance = (completionTokens: number) => {
                    params.performance?.markComplete(completionTokens);
                    if (params.performance) {
                        params.onPerformance?.(params.performance.snapshot());
                    }
                };

                /** The output guard refused the answer: settle what was generated and say so, in this wire's shape. */
                const closeBlocked = async (outputCheck: { code: string; message: string }, finishReason: string) => {
                    closeReasoning();
                    const figures = await settle({
                        finishReason,
                        toolCalls: [],
                        blocked: true,
                        errorMessage: outputCheck.message,
                    });
                    if (isResponsesWire) {
                        const failedResponse = buildResponsesJson({
                            id: responseId,
                            model: figures.meta.actualModel,
                            content: '',
                            toolOutputs: collectedBuiltinToolOutputs,
                            usage: {
                                promptTokens: figures.promptTokens,
                                completionTokens: figures.completionTokens,
                                totalTokens: figures.totalTokens,
                                cacheReadTokens: figures.cacheReadTokens,
                            },
                            status: 'failed',
                            // Also on the response itself: the sibling `error` below is
                            // what the OpenAI SDK surfaces, but clients reading the
                            // Responses shape look inside `response`, and a block that
                            // cannot say why it blocked is indistinguishable from a crash.
                            error: { code: outputCheck.code, message: outputCheck.message },
                            metadata: body.metadata,
                        });
                        send(buildResponsesStreamChunk({
                            type: 'response.done',
                            data: {
                                response: failedResponse,
                                error: { code: outputCheck.code, message: outputCheck.message },
                            },
                        }));
                    } else {
                        sse({ error: outputCheck.message });
                        if (!isCencoriWire) {
                            send('data: [DONE]\n\n');
                        }
                    }
                    finishPerformance(figures.completionTokens);
                    completed = true;
                    controller.close();
                };

                /** The provider finished (or was cut off at max_tokens): guard, settle and close. */
                const complete = async (providerFinishReason: string) => {
                    closeReasoning();
                    if (effectiveTokenMap.size > 0) {
                        fullText = deTokenize(fullText, effectiveTokenMap);
                        if (fullReasoning) {
                            fullReasoning = deTokenize(fullReasoning, effectiveTokenMap);
                        }
                    }

                    // Extract structured output before scanning so the
                    // actual client-visible payload is protected.
                    if (forceSchemaResult && schemaToolName) {
                        const schemaCall = Object.values(collectedToolCalls).find(tc => tc.name === schemaToolName);
                        if (schemaCall?.arguments) {
                            fullText = schemaCall.arguments;
                        }
                    }

                    /**
                     * Same recovery as the non-streaming path: a model that writes a call as
                     * `<tool_call>` markup instead of emitting a structured one gets it turned
                     * back into an ordinary call, subject to the same approval and sandbox checks
                     * as any other. `safeReleaseEnd` held the markup back, so this runs before the
                     * client has seen any of it. Merged into `collectedToolCalls` so everything
                     * below sees one set of calls.
                     */
                    const recovered = recoverXmlToolCalls(fullText, toolNames);
                    if (recovered.calls.length > 0) {
                        console.warn('[Gateway] Recovered tool calls written as text', {
                            model: lastMeta?.actualModel ?? resolved.model,
                            recovered: recovered.calls.length,
                            streaming: true,
                            structured: Object.keys(collectedToolCalls).length,
                        });
                        fullText = recovered.text;
                        for (const call of recovered.calls) {
                            const id = generateId('call');
                            collectedToolCalls[id] = { ...call, id, type: 'function' };
                        }
                    }

                    const toolCallValues = Object.values(collectedToolCalls).filter(
                        tc => !(forceSchemaResult && schemaToolName && tc.name === schemaToolName)
                    );
                    // A turn that called a tool did not stop. The provider reported `stop` because it
                    // believed it had written prose; a client following the OpenAI contract reads that
                    // as a final answer and never runs the call.
                    const finishReason = recovered.calls.length > 0 ? 'tool_calls' : providerFinishReason;
                    // Diagnosis (Dec 2026): Tensor's plain chat saw no tool calls from a model
                    // that makes them; this says what the provider's stream actually carried.
                    if (toolNames.length > 0) {
                        console.info('[Gateway] Stream with tools finished', {
                            model: lastMeta?.actualModel ?? resolved.model,
                            provider: lastMeta?.actualProvider ?? resolved.providerName,
                            fallback: lastMeta?.usedFallback ?? false,
                            finishReason,
                            toolsOffered: toolNames.length,
                            structuredCalls: toolCallValues.length - recovered.calls.length,
                            recoveredCalls: recovered.calls.length,
                            textChars: fullText.length,
                            wire,
                        });
                    }

                    const outputTextForGuard = [
                        fullText,
                        ...toolCallValues.map(tc => tc.arguments),
                    ].filter(Boolean).join('\n');
                    const outputCheck = await runOutputGuard(
                        outputTextForGuard,
                        lastMeta?.actualModel ?? resolved.model,
                    );
                    if (!outputCheck.ok) {
                        await closeBlocked(outputCheck, finishReason);
                        return;
                    }

                    // Everything still held back: the rolling boundary, plus the whole answer
                    // when this stream never released incrementally. The full-output guard has
                    // just passed, so the remainder is approved. `fullText` is detokenized by
                    // this point, and `emittedText` is the detokenized prefix already sent, so
                    // the difference is what is owed. If the prefix ever disagreed, re-sending
                    // the whole answer would give the client the prefix twice.
                    const remainder = fullText.startsWith(emittedText)
                        ? fullText.slice(emittedText.length)
                        : '';
                    emitTextDelta(remainder);
                    emittedText = fullText;
                    if (isResponsesWire) {
                        send(buildResponsesStreamChunk({
                            type: 'response.output_text.done',
                            data: { index: 0, text: fullText },
                        }));
                    }

                    const figures = await settle({
                        finishReason,
                        toolCalls: toolCallValues.map(tc => ({ name: tc.name, arguments: tc.arguments })),
                    });
                    const actualModel = figures.meta.actualModel;

                    // Code interpreter on full text
                    let codeInterpreterOutput: ToolCallOutput | null = null;
                    if (codeInterpreterEnabled && fullText) {
                        const codeBlock = extractCodeBlock(fullText);
                        if (codeBlock) {
                            codeInterpreterOutput = await executeCodeInterpreter(codeBlock.code, codeBlock.language);
                        }
                    }

                    if (isResponsesWire) {
                        // Send built-in tool results
                        for (const toolOutput of collectedBuiltinToolOutputs) {
                            const eventType = toolOutput.type === 'web_search_call'
                                ? 'response.web_search_call.completed'
                                : toolOutput.type === 'file_search_call'
                                ? 'response.file_search_call.completed'
                                : 'response.code_interpreter_call.completed';
                            send(buildResponsesStreamChunk({
                                type: eventType as 'response.web_search_call.completed',
                                data: { id: toolOutput.id, output: toolOutput.output, status: toolOutput.status },
                            }));
                        }
                        if (codeInterpreterOutput) {
                            send(buildResponsesStreamChunk({
                                type: 'response.code_interpreter_call.completed',
                                data: { id: codeInterpreterOutput.id, output: codeInterpreterOutput.output, status: codeInterpreterOutput.status },
                            }));
                        }
                        // Send function call results (the schema tool used for response_format is not one)
                        for (const tc of toolCallValues) {
                            send(buildResponsesStreamChunk({
                                type: 'response.function_call_arguments.done',
                                data: { id: tc.id, name: tc.name, arguments: tc.arguments },
                            }));
                        }
                    } else if (isCencoriWire) {
                        const payload: Record<string, unknown> = {
                            delta: '',
                            finish_reason: finishReason,
                        };
                        if (figures.meta.usedFallback && !fallbackMetadataEmitted) {
                            payload.fallback_used = true;
                            payload.original_provider = figures.meta.originalProvider;
                            payload.original_model = figures.meta.originalModel;
                            fallbackMetadataEmitted = true;
                        }
                        if (toolCallValues.length > 0) {
                            const wireCalls = toolCallValues.map(tc => ({
                                id: tc.id,
                                type: tc.type,
                                function: { name: tc.name, arguments: tc.arguments },
                            }));
                            payload.tool_calls = wireCalls;
                            payload.toolCalls = wireCalls;
                            params.performance?.markClientFirstByte();
                        }
                        sse(payload);
                    } else if (toolCallValues.length > 0) {
                        params.performance?.markClientFirstByte();
                        sse(chatChunk(actualModel, {
                            tool_calls: toolCallValues.map((tc, index) => ({
                                index,
                                id: tc.id,
                                type: tc.type,
                                function: { name: tc.name, arguments: tc.arguments },
                            })),
                        }, null));
                    }

                    // Shadow mode: tool calls wait for approval; otherwise they are recorded as dispatched.
                    const pendingIds = await recordActions(toolCallValues);
                    if (pendingIds.length > 0 && !isResponsesWire) {
                        send(`event: shadow_mode\ndata: ${JSON.stringify({
                            type: 'shadow_approval_required',
                            agent_id: params.agentId,
                            pending_action_ids: pendingIds,
                            poll_url: `/api/v1/agent/actions/poll?ids=${pendingIds.join(',')}`,
                        })}\n\n`);
                    }

                    params.onCompletion?.({ fullText });

                    if (isResponsesWire) {
                        if (codeInterpreterOutput) collectedBuiltinToolOutputs.push(codeInterpreterOutput);
                        const annotations = buildAnnotations(fullText, collectedBuiltinToolOutputs);

                        const isEmptyCompletion =
                            !fullText
                            && toolCallValues.length === 0
                            && collectedBuiltinToolOutputs.length === 0;
                        if (isEmptyCompletion) {
                            console.warn('[Gateway/Responses] Empty completion settled with no message', {
                                requestId: gatewayCtx.requestId,
                                responseId,
                                model: actualModel,
                                provider: figures.meta.actualProvider,
                                promptTokens: figures.promptTokens,
                            });
                        }

                        const response = buildResponsesJson({
                            id: responseId,
                            model: actualModel,
                            content: fullText,
                            toolOutputs: collectedBuiltinToolOutputs,
                            functionCalls: toolCallValues.map(tc => ({
                                id: tc.id,
                                name: tc.name,
                                arguments: tc.arguments,
                                callId: tc.id,
                            })),
                            customToolNames,
                            namespacedNames,
                            usage: {
                                promptTokens: figures.promptTokens,
                                completionTokens: figures.completionTokens,
                                totalTokens: figures.totalTokens,
                                cacheReadTokens: figures.cacheReadTokens,
                            },
                            annotations,
                            metadata: isEmptyCompletion
                                ? { ...(body.metadata ?? {}), cencori_empty_completion: 'true' }
                                : body.metadata,
                            ...(fullReasoning ? { reasoning: fullReasoning } : {}),
                        });

                        if (body.store !== false) {
                            await storeResponse(
                                params.supabase,
                                gatewayCtx.projectId,
                                gatewayCtx.organizationId,
                                response,
                            );
                        }

                        // First-wins marks: a tool-only or empty turn never
                        // released text, so the terminal event is its first
                        // byte for TTFT purposes.
                        params.performance?.markClientFirstByte();
                        finishPerformance(figures.completionTokens);

                        // A trace already streamed and closed is not sent again: the client
                        // would store it twice. The stored response keeps it, for replays.
                        const streamedResponse = reasoningClosed
                            ? { ...response, output: response.output.filter((item) => item.type !== 'reasoning') }
                            : response;
                        send(buildResponsesStreamChunk({
                            type: 'response.done',
                            data: { response: streamedResponse },
                        }));
                    } else {
                        const usage = toOpenAiUsage(figures);
                        if (isCencoriWire) {
                            // Terminal metrics chunk (additive: legacy parsers tolerate delta-less chunks).
                            sse({ usage, cost_usd: figures.cencoriChargeUsd });
                        } else {
                            sse(chatChunk(actualModel, {}, finishReason));
                            if (params.includeUsage) {
                                sse({
                                    ...chatChunk(actualModel, {}, null),
                                    choices: [],
                                    usage,
                                    // Cencori extension: what this request was charged.
                                    // Extra fields are ignored by OpenAI clients.
                                    cost_usd: figures.cencoriChargeUsd,
                                });
                            }
                        }
                        send('data: [DONE]\n\n');
                        finishPerformance(figures.completionTokens);
                    }
                    completed = true;
                    controller.close();
                };

                try {
                    for await (const chunk of streamGatewayChat({
                        supabase: params.supabase,
                        projectId: gatewayCtx.projectId,
                        organizationId: gatewayCtx.organizationId,
                        allowedModels: gatewayCtx.allowedModels,
                        sponsoredModels: gatewayCtx.sponsoredModels,
                        tensorModelPolicy: gatewayCtx.tensorModelPolicy,
                        tier,
                        request: {
                            ...chatRequest,
                            signal: chatRequest.signal
                                ? AbortSignal.any([streamAbort.signal, chatRequest.signal])
                                : streamAbort.signal,
                        },
                        resolved,
                        requestId: gatewayCtx.requestId,
                        performance: params.performance,
                        hedgeDelayMs: params.hedgeDelayMs,
                        singleProviderAttempt: params.singleProviderAttempt,
                    })) {
                        // A fallback keeps the provider it fell back from for the whole stream.
                        const originalProvider: string = lastMeta?.usedFallback && chunk.usedFallback
                            ? lastMeta.originalProvider
                            : chunk.originalProvider;
                        const originalModel: string = lastMeta?.usedFallback && chunk.usedFallback
                            ? lastMeta.originalModel
                            : chunk.originalModel;
                        lastMeta = {
                            actualModel: chunk.actualModel,
                            actualProvider: chunk.actualProvider,
                            usedFallback: chunk.usedFallback,
                            originalProvider,
                            originalModel,
                            billingMode: chunk.billingMode,
                        };
                        if (chunk.usage) {
                            reportedUsage = chunk.usage;
                        }
                        if (chunk.delta || chunk.reasoning || (chunk.toolCalls && chunk.toolCalls.length > 0)) {
                            params.performance?.markProviderFirstToken();
                        }
                        if (chunk.delta) {
                            fullText += chunk.delta;
                        }
                        if (chunk.reasoning) {
                            fullReasoning += chunk.reasoning;
                            streamReasoning(chunk.reasoning);
                        }
                        // The model has moved on from thinking to its reply or its calls.
                        if (chunk.delta || (chunk.toolCalls && chunk.toolCalls.length > 0)) {
                            closeReasoning();
                        }

                        // Server-side max_tokens enforcement: some providers/models don't respect it.
                        if (
                            params.enforceMaxTokens
                            && chatRequest.maxTokens
                            && !tokenLimitReached
                            && estimateTokenCount(fullText) >= chatRequest.maxTokens
                        ) {
                            tokenLimitReached = true;
                            fullText = fullText.slice(0, chatRequest.maxTokens * 4);
                        }

                        if (chunk.toolCalls) {
                            for (const [index, tc] of chunk.toolCalls.entries()) {
                                const key = tc.id || `tool_${index}`;
                                if (!collectedToolCalls[key]) {
                                    collectedToolCalls[key] = { id: key, type: tc.type || 'function', name: '', arguments: '' };
                                }
                                if (tc.id) collectedToolCalls[key].id = tc.id;
                                if (tc.function?.name) collectedToolCalls[key].name = tc.function.name;
                                if (tc.function?.arguments) {
                                    collectedToolCalls[key].arguments += tc.function.arguments;
                                }
                            }
                        }

                        if (tokenLimitReached || chunk.finishReason) {
                            await complete(tokenLimitReached ? 'length' : chunk.finishReason || 'stop');
                            return;
                        }

                        // Release what the guard has approved, so the client sees the answer as it
                        // is produced rather than in one burst at the end. A failed check ends the
                        // stream there: nothing the guard rejected reaches the client, and the
                        // provider is not paid to keep writing an answer no one will see.
                        if (releasesIncrementally) {
                            const releasableCharacters =
                                fullText.length - releasedRawLength - holdbackChars;
                            if (releasableCharacters >= emitBatchChars) {
                                const incrementalCheck = !streamGuardActive
                                    ? { ok: true as const }
                                    : await runOutputGuard(detokenize(fullText), resolved.model);
                                if (!incrementalCheck.ok) {
                                    await closeBlocked(incrementalCheck, 'content_filter');
                                    return;
                                }
                                releaseApprovedText();
                            }
                        }
                    }
                    // A provider that closes without a terminal finish_reason chunk. The chat
                    // wires settle what it said as a normal stop, as they always have. The
                    // Responses wire reports it as a failure: an agent runtime retries a failed
                    // step, but would take a cut-off answer as the model's last word.
                    if (!completed && !cancelled) {
                        if (isResponsesWire) {
                            throw new Error('Provider stream ended before sending a completion signal');
                        }
                        if (lastMeta) {
                            await complete('stop');
                        } else {
                            throw new Error('Provider stream ended without output');
                        }
                    }
                } catch (error) {
                    if (cancelled) return;
                    // The message is carried to the client: without it every mid-stream provider
                    // failure read as a bare "upstream response failed", and the real cause (rate
                    // limits, an exhausted provider, a retired model) stayed in the gateway.
                    const message = mapProviderErrorToHttpResponse(error, resolved.providerName, resolved.model).message;
                    // Don't double-log when settlement already wrote a row and a
                    // post-log step (storeResponse, enqueue) threw afterwards.
                    if (!successLogged) {
                        try {
                            params.logSuccess({
                                provider: isResponsesWire ? 'cencori' : resolved.providerName,
                                model: isResponsesWire ? (body.model || model) : resolved.model,
                                status: 'error',
                                promptTokens: 0,
                                completionTokens: 0,
                                totalTokens: 0,
                                providerCostUsd: 0,
                                cencoriChargeUsd: 0,
                                markupPercentage: 0,
                                errorMessage: message,
                            });
                        } catch {
                            // Logging must never break the error response.
                        }
                    }
                    try {
                        if (isResponsesWire) {
                            const failedResponse = buildResponsesJson({
                                id: responseId,
                                model: body.model || model,
                                content: fullText || '',
                                toolOutputs: collectedBuiltinToolOutputs,
                                usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
                                status: 'failed',
                                error: { code: 'provider_error', message },
                                metadata: body.metadata,
                            });
                            send(buildResponsesStreamChunk({
                                type: 'response.done',
                                data: { response: failedResponse },
                            }));
                        } else {
                            sse({ error: message });
                        }
                        controller.close();
                    } catch {
                        // The stream was already closed after a settled answer; nothing more to say.
                    }
                } finally {
                    clearInterval(heartbeat);
                    streamAbort.abort();
                }
            },
            cancel(reason) {
                cancelled = true;
                clearInterval(heartbeat);
                streamAbort.abort(reason);
            },
        });

        return {
            ok: true,
            response: new NextResponse(stream, {
                // `no-transform` and `X-Accel-Buffering: no`: without them an intermediary is
                // free to re-buffer the body, which would undo the incremental release above
                // before it ever reached the client.
                headers: {
                    'Content-Type': 'text/event-stream',
                    'Cache-Control': 'no-cache, no-transform',
                    'Connection': 'keep-alive',
                    'X-Accel-Buffering': 'no',
                },
            }),
        };
    } catch (error) {
        // A zero-balance managed call throws before any provider runs. Without
        // this the request fails with no ai_requests row, so the console could
        // not show why it went nowhere.
        if (isCreditExhausted(error)) {
            const message = error instanceof Error ? error.message : 'Credit balance exhausted';
            try {
                params.logSuccess({
                    provider: 'cencori',
                    model: params.model,
                    status: 'error',
                    promptTokens: 0,
                    completionTokens: 0,
                    totalTokens: 0,
                    providerCostUsd: 0,
                    cencoriChargeUsd: 0,
                    markupPercentage: 0,
                    errorMessage: message,
                });
            } catch {
                // Logging must never break the error response.
            }
            return fail(403, {
                error: {
                    message: 'Credit balance exhausted. Top up to continue.',
                    type: 'invalid_request_error',
                    code: 'credit_balance_exhausted',
                },
            });
        }
        // Pre-provider failures (bad provider, pricing 503, access 403, BYOK
        // decrypt, router errors) must still write an error row so the
        // dashboard shows why requests failed. Never throws.
        try {
            const message = error instanceof Error ? error.message : 'Provider execution failed';
            params.logSuccess({
                provider: 'cencori',
                model: params.model,
                status: 'error',
                promptTokens: 0,
                completionTokens: 0,
                totalTokens: 0,
                providerCostUsd: 0,
                cencoriChargeUsd: 0,
                markupPercentage: 0,
                errorMessage: message,
            });
        } catch {
            // Logging must never break the error response.
        }
        return providerFailureResult(error, params.model, wire, providerHint);
    }
}

// ── Helpers ──

function extractCodeBlock(text: string): { code: string; language: string } | null {
    const match = text.match(/```(\w+)?\n([\s\S]*?)```/);
    if (match) {
        return {
            language: match[1] || 'text',
            code: match[2].trim(),
        };
    }
    return null;
}

function buildAnnotations(
    content: string,
    toolOutputs: ToolCallOutput[],
): Array<{ type: string; start_index: number; end_index: number; url: string; title?: string }> {
    const annotations: Array<{ type: string; start_index: number; end_index: number; url: string; title?: string }> = [];

    // Gather search results from tool outputs
    const searchResults: Array<{ title: string; url: string }> = [];
    const fileResults: Array<{ file_name: string }> = [];
    for (const to of toolOutputs) {
        if (to.type === 'web_search_call' && to.output?.results) {
            const results = to.output.results as Array<{ title: string; url: string; snippet: string }>;
            for (const r of results) {
                searchResults.push({ title: r.title, url: r.url });
            }
        }
        if (to.type === 'file_search_call' && to.output?.results) {
            const results = to.output.results as Array<{ file_name: string; content: string; score: number }>;
            for (const r of results) {
                fileResults.push({ file_name: r.file_name });
            }
        }
    }

    if (searchResults.length === 0 && fileResults.length === 0) return annotations;

    // Scan content for [N] patterns and map to web search results
    const citationRegex = /\[(\d+)\]/g;
    let match: RegExpExecArray | null;
    while ((match = citationRegex.exec(content)) !== null) {
        const idx = parseInt(match[1], 10) - 1;
        const result = searchResults[idx];
        if (result) {
            annotations.push({
                type: 'url_citation',
                start_index: match.index,
                end_index: match.index + match[0].length,
                url: result.url,
                title: result.title,
            });
        }
    }

    // Scan for [Source N] patterns and map to file search results
    const sourceRegex = /\[Source\s+(\d+)\]/gi;
    while ((match = sourceRegex.exec(content)) !== null) {
        const idx = parseInt(match[1], 10) - 1;
        const result = fileResults[idx];
        if (result) {
            annotations.push({
                type: 'url_citation',
                start_index: match.index,
                end_index: match.index + match[0].length,
                url: '',
                title: result.file_name,
            });
        }
    }

    return annotations;
}

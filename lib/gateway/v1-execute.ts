/**
 * `/v1/chat/completions` and `/api/ai/chat` onto the gateway engine (lib/gateway/engine.ts).
 * The parameters keep their chat-shaped names so callers did not change when the two
 * executors became one.
 */

import type { NextResponse } from 'next/server';
import type { createAdminClient } from '@/lib/supabaseAdmin';
import type { GatewayContext } from '@/lib/gateway-middleware';
import type { QuotaCheckResult } from '@/lib/end-user-billing';
import type { UnifiedMessage, Tool, UnifiedChatRequest } from '@/lib/providers/base';
import type { SecurityCheckResult } from '@/lib/safety/multi-layer-check';
import {
    STREAM_GUARD_EMIT_BATCH_CHARS,
    STREAM_GUARD_HOLDBACK_CHARS,
} from '@/lib/gateway/stream-guard';
import type { SubscriptionTier } from '@/lib/entitlements';
import type { ToolCallPayload } from '@/lib/gateway/v1-types';
import type {
    GatewayPerformanceMetrics,
    GatewayPerformanceTracker,
} from '@/lib/gateway/performance';
import { runGatewayEngine } from '@/lib/gateway/engine';
import type { ResponsesBuiltInTool } from '@/lib/gateway/v1-responses-tools';

type SupabaseAdmin = ReturnType<typeof createAdminClient>;

export type V1ExecuteParams = {
    supabase: SupabaseAdmin;
    gatewayCtx: GatewayContext;
    model: string;
    messages: UnifiedMessage[];
    inputText: string;
    inputSecurity: SecurityCheckResult;
    tokenMap?: Map<string, string>;
    temperature?: number;
    maxTokens?: number;
    stream: boolean;
    tools?: Tool[];
    /** An agent's own tools (web search, file search, code interpreter), run by the gateway. */
    builtInTools?: ResponsesBuiltInTool[];
    toolChoice?: UnifiedChatRequest['toolChoice'];
    reasoningEffort?: UnifiedChatRequest['reasoningEffort'];
    frequencyPenalty?: number;
    presencePenalty?: number;
    /**
     * Wire format of the HTTP response. 'openai' (default) emits strict
     * OpenAI chat.completion JSON / chunk SSE. 'cencori' emits the legacy
     * /api/ai/chat superset shape ({delta} string chunks, top-level
     * content/cost_usd/provider, both toolCalls spellings) that every
     * deployed SDK parses.
     */
    wireFormat?: 'openai' | 'cencori';
    /**
     * OpenAI `stream_options.include_usage`: on the 'openai' wire, end the
     * stream with one extra chunk carrying `usage` and empty `choices`, as
     * OpenAI does, plus Cencori's `cost_usd`. Off by default, so existing
     * clients see no change.
     */
    includeUsage?: boolean;
    /**
     * Server-side max_tokens enforcement: some providers ignore max_tokens,
     * so the stream is cut off with finish_reason "length" (and non-stream
     * content sliced) once the estimate crosses the limit.
     */
    enforceMaxTokens?: boolean;
    endUserId: string | null;
    endUserQuota: QuotaCheckResult | null;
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
        /** Full (detokenized) assistant text — for payload logging + eval hooks */
        responseText?: string;
        finishReason?: string;
    }) => void;
    incrementUsage: (chargeUsd: number) => void;
    /**
     * Fires once with the full (detokenized) assistant text when a
     * completion finishes — non-streaming after the response is built,
     * streaming at finishReason. Used for post-response hooks like memory
     * fact extraction. Must not throw.
     */
    onCompletion?: (result: { fullText: string }) => void;
    /** Agent shadow mode (optional) */
    agentId?: string | null;
    shadowMode?: boolean;
    createPendingAction?: (toolCall: ToolCallPayload) => Promise<string | null>;
    createDispatchedAction?: (toolCall: ToolCallPayload) => void;
    performance?: GatewayPerformanceTracker;
    onPerformance?: (metrics: GatewayPerformanceMetrics) => void;
    hedgeDelayMs?: number;
    /**
     * Fast-lane: skip the output guard (per-chunk + final) in the critical
     * path. Logging still runs async. Caller must run its own safety layers.
     */
    skipOutputGuard?: boolean;
    /** Fast-lane: single upstream attempt — no gateway retries or fallback. */
    singleProviderAttempt?: boolean;
    /**
     * Explicit dashboard opt-in for the legacy output scanner. Absent/false =
     * output passes with zero risk signals; governance policies still enforce.
     */
    securityEnabled?: boolean;
    /**
     * Per-request provider timeout override (ms). Bounds one provider
     * attempt; sanitized and capped gateway-side.
     */
    timeoutMs?: number;
    /**
     * Per-request cost budget (USD). Unary calls fail exact before
     * returning; streams throw at final tally as a stop signal for the
     * issuing loop. Unset = no budget.
     */
    maxCostUsd?: number;
};

export { STREAM_GUARD_EMIT_BATCH_CHARS, STREAM_GUARD_HOLDBACK_CHARS };

export type V1ExecuteResult =
    | { ok: true; response: NextResponse }
    | { ok: false; status: number; body: Record<string, unknown> };

/**
 * Chat Completions (and the legacy /api/ai/chat shape) onto the gateway engine. The request is
 * already in the engine's terms (messages translated, guards run); this names the wire it answers in.
 */
export async function runV1ProviderExecution(
    params: V1ExecuteParams
): Promise<V1ExecuteResult> {
    return runGatewayEngine({
        wire: params.wireFormat === 'cencori' ? 'cencori' : 'openai',
        supabase: params.supabase,
        gatewayCtx: params.gatewayCtx,
        model: params.model,
        body: {
            model: params.model,
            input: [],
            stream: params.stream,
            temperature: params.temperature,
            max_output_tokens: params.maxTokens,
            tools: params.builtInTools?.length
                ? [...(params.tools ?? []), ...params.builtInTools]
                : params.tools,
            ...(params.reasoningEffort ? { reasoning: { effort: params.reasoningEffort } } : {}),
            // Chat Completions has no stored responses.
            store: false,
            timeout_ms: params.timeoutMs,
            max_cost_usd: params.maxCostUsd,
        },
        messages: params.messages,
        inputText: params.inputText,
        inputSecurity: params.inputSecurity,
        tokenMap: params.tokenMap,
        endUserId: params.endUserId,
        endUserQuota: params.endUserQuota,
        tier: (params.gatewayCtx.tier || 'free') as SubscriptionTier,
        recordEndUserUsage: params.recordEndUserUsage,
        logSuccess: params.logSuccess,
        incrementUsage: params.incrementUsage,
        onCompletion: params.onCompletion,
        agentId: params.agentId,
        shadowMode: params.shadowMode,
        createPendingAction: params.createPendingAction,
        createDispatchedAction: params.createDispatchedAction,
        performance: params.performance,
        onPerformance: params.onPerformance,
        securityEnabled: params.securityEnabled,
        toolChoice: params.toolChoice,
        frequencyPenalty: params.frequencyPenalty,
        presencePenalty: params.presencePenalty,
        includeUsage: params.includeUsage,
        enforceMaxTokens: params.enforceMaxTokens,
        hedgeDelayMs: params.hedgeDelayMs,
        skipOutputGuard: params.skipOutputGuard,
        singleProviderAttempt: params.singleProviderAttempt,
    });
}

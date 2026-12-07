/**
 * The steps every model turn takes, whichever API asked for it. The gateway
 * engine (/v1/responses, /v1/chat/completions, /api/ai/chat) and the sessions
 * engine (/v1/sessions turns and resumes) both call these, so a turn is
 * resolved, given its tools, charged and failed the same way everywhere.
 * What differs is only how each API speaks: wire chunks for the engine,
 * stored session events for sessions.
 */
import type { createAdminClient } from '@/lib/supabaseAdmin';
import type { GatewayContext } from '@/lib/gateway-middleware';
import type { SubscriptionTier } from '@/lib/entitlements';
import type { NetworkPolicy } from '@/lib/embedded/net-policy';
import type { ModelPricing, TokenUsage, Tool, UnifiedMessage } from '@/lib/providers/base';
import type { ResolvedGatewayProvider } from '@/lib/gateway/providers-setup';
import { asNestedFunctionTool } from '@/lib/gateway/function-tools';
import {
    preProcessBuiltInTools,
    type ResponsesBuiltInTool,
    type ToolCallOutput,
} from '@/lib/gateway/v1-responses-tools';
import { runGatewayInputPipeline } from '@/lib/gateway/input-guard';
import { settleStreamUsage, type SettledStreamUsage } from '@/lib/gateway/stream-usage';
import { calculateGatewayCharge, type GatewayBillingMode } from '@/lib/gateway/model-access';
import { mapProviderErrorToHttpResponse } from '@/lib/gateway-reliability';
import { isCreditExhaustedError } from '@/lib/gateway/chat-executor';

type SupabaseAdmin = ReturnType<typeof createAdminClient>;

/** A request tool: a function the caller runs, or a built-in Cencori runs. */
export type TurnTool = ResponsesBuiltInTool | Tool;

/** Function tools go to the model; built-ins (web and file search) run before it. */
export function splitTurnTools(tools?: TurnTool[]): {
    functionTools: Tool[];
    builtInTools: ResponsesBuiltInTool[];
} {
    const functionTools: Tool[] = [];
    const builtInTools: ResponsesBuiltInTool[] = [];
    if (!tools) return { functionTools, builtInTools };
    for (const given of tools) {
        const tool = asNestedFunctionTool(given);
        if (tool.type === 'function') functionTools.push(tool as Tool);
        else builtInTools.push(tool as ResponsesBuiltInTool);
    }
    return { functionTools, builtInTools };
}

/**
 * Runs the built-in tools and turns what they found into the system message
 * the model reads. Search and file results are untrusted outside text, so
 * they pass the project's input pipeline first; when it blocks them the model
 * gets nothing and the tool outputs say why.
 */
export async function runBuiltInToolContext(params: {
    supabase: SupabaseAdmin;
    gatewayCtx: GatewayContext;
    tier: SubscriptionTier;
    endUserId: string | null | undefined;
    query: string;
    builtInTools: ResponsesBuiltInTool[];
    networkPolicy?: NetworkPolicy;
}): Promise<{ contextMessage: UnifiedMessage | null; toolOutputs: ToolCallOutput[] }> {
    const { supabase, gatewayCtx, builtInTools } = params;
    if (builtInTools.length === 0) return { contextMessage: null, toolOutputs: [] };

    const pre = await preProcessBuiltInTools(
        params.query,
        builtInTools,
        gatewayCtx.projectId,
        params.networkPolicy,
        {
            organizationId: gatewayCtx.organizationId,
            tier: gatewayCtx.tier,
            requestId: gatewayCtx.requestId,
            covered: gatewayCtx.businessPlanCovered === true,
        },
    );

    if (pre.systemContext) {
        const scanned = await runGatewayInputPipeline({
            supabase,
            projectId: gatewayCtx.projectId,
            apiKeyId: gatewayCtx.apiKeyId,
            environment: gatewayCtx.environment,
            tier: params.tier,
            messages: [{ role: 'user', content: pre.systemContext }],
            endUserId: params.endUserId ?? null,
        });
        if (!scanned.ok) {
            pre.systemContext = '';
            for (const output of pre.toolOutputs) {
                output.status = 'failed';
                output.error = 'Retrieved context was blocked by the project security policy';
                delete output.output;
            }
        } else {
            // The context's own token map is not merged: tokens from web or file
            // results stay redacted in the reply rather than being filled back in.
            pre.systemContext = scanned.messages[0]?.content ?? '';
        }
    }

    if (!pre.systemContext) return { contextMessage: null, toolOutputs: pre.toolOutputs };
    const citations = builtInTools.some((t) => t.type === 'web_search_preview')
        ? '\n\nWhen citing information from search results, reference them using [N] notation where N is the result number (e.g., [1], [2]).'
        : '';
    return {
        contextMessage: {
            role: 'system',
            content: `You have access to the following real-time information. Use it to answer the user's question naturally.${citations}\n\n${pre.systemContext}`,
        },
        toolOutputs: pre.toolOutputs,
    };
}

export type StructuredOutputFormat =
    | { type: 'text' }
    | { type: 'json_object' }
    | { type: 'json_schema'; json_schema: { name: string; description?: string; schema: Record<string, unknown>; strict?: boolean } };

/**
 * A json_schema response format becomes a hidden tool whose arguments are the
 * answer. Returns its name, or null when the format asks for none.
 */
export function addStructuredOutputTool(functionTools: Tool[], format?: StructuredOutputFormat): string | null {
    if (format?.type !== 'json_schema') return null;
    const name = format.json_schema.name || 'structured_output';
    functionTools.push({
        type: 'function',
        function: {
            name,
            description: format.json_schema.description || 'Generate structured output matching the provided schema',
            parameters: format.json_schema.schema,
        },
    });
    return name;
}

export type TurnFailure = { status: number; body: Record<string, unknown> };

type LogFailure = (meta: {
    provider: string; model: string; status: 'error';
    promptTokens: 0; completionTokens: 0; totalTokens: 0;
    providerCostUsd: 0; cencoriChargeUsd: 0; markupPercentage: 0;
    errorMessage: string;
}) => void;

function logFailure(log: LogFailure | undefined, provider: string, model: string, errorMessage: string) {
    try {
        log?.({
            provider, model, status: 'error',
            promptTokens: 0, completionTokens: 0, totalTokens: 0,
            providerCostUsd: 0, cencoriChargeUsd: 0, markupPercentage: 0,
            errorMessage,
        });
    } catch {
        // Logging must never break the error response.
    }
}

/** Tools asked of a provider that can't call them: refused before anything runs. */
export function toolsUnsupportedFailure(
    resolved: Pick<ResolvedGatewayProvider, 'provider' | 'providerName' | 'model'>,
    functionTools: Tool[],
    log?: LogFailure,
): TurnFailure | null {
    if (functionTools.length === 0 || resolved.provider.supportsTools !== false) return null;
    const message = `Tool calling is not implemented for provider '${resolved.providerName}'.`;
    logFailure(log, resolved.providerName, resolved.model, message);
    return {
        status: 400,
        body: { error: { message, type: 'invalid_request_error', code: 'tools_not_supported_by_provider' } },
    };
}

function isCreditExhausted(error: unknown): boolean {
    try {
        // Survives a mocked chat-executor in tests that doesn't re-export the helper.
        if (typeof isCreditExhaustedError === 'function' && isCreditExhaustedError(error)) return true;
    } catch {
        // Fall through to the structural check below.
    }
    return error instanceof Error
        && (error.message.includes('Credit balance exhausted')
            || (error as { code?: unknown }).code === 'credit_balance_exhausted');
}

/**
 * A turn that failed before its reply started: an empty balance, a model the
 * key can't use, a provider down or rate limited. Each answers with its own
 * status and code (403, 404, 429, 503...), never a blanket 500, and writes an
 * error row so the console shows why the request went nowhere.
 */
export function turnFailure(
    error: unknown,
    params: { model: string | undefined; providerHint?: string; log?: LogFailure },
): TurnFailure {
    const model = params.model ?? '';
    if (isCreditExhausted(error)) {
        logFailure(params.log, 'cencori', model, error instanceof Error ? error.message : 'Credit balance exhausted');
        return {
            status: 403,
            body: { error: { message: 'Credit balance exhausted. Top up to continue.', type: 'invalid_request_error', code: 'credit_balance_exhausted' } },
        };
    }
    logFailure(params.log, 'cencori', model, error instanceof Error ? error.message : 'Provider execution failed');
    // The provider that was tried lets a plain failover error ("All providers exhausted",
    // an open circuit) be classified and scrubbed of every provider name tried.
    const failure = mapProviderErrorToHttpResponse(error, params.providerHint, params.model);
    const body: Record<string, unknown> = {
        error: { message: failure.message, type: 'invalid_request_error', code: failure.error },
    };
    if (failure.retryAfter != null) body.retry_after = failure.retryAfter;
    return { status: failure.status, body };
}

/** The message a caller sees for a failure after the reply started streaming. */
export function streamFailureMessage(error: unknown, resolved: Pick<ResolvedGatewayProvider, 'providerName' | 'model'>): string {
    return mapProviderErrorToHttpResponse(error, resolved.providerName, resolved.model).message;
}

export type SettledTurnUsage = SettledStreamUsage & {
    cencoriChargeUsd: number;
    markupPercentage: number;
    pricing: ModelPricing;
    /** The provider to log: a custom provider's tag, else the one that answered. */
    loggedProvider: string;
};

/**
 * What a streamed model call cost. Priced on the provider that actually
 * answered (a fallback is priced as itself), from the usage it reported, or
 * counted from the text when it reported none.
 */
export async function settleTurnUsage(params: {
    resolved: ResolvedGatewayProvider;
    actualProvider: string;
    actualModel: string;
    billingMode: GatewayBillingMode;
    reported: TokenUsage | undefined;
    promptMessages: UnifiedMessage[];
    completionText: string;
    budgetUsd?: number | null;
}): Promise<SettledTurnUsage> {
    const { resolved, actualProvider, actualModel } = params;
    const provider = actualProvider !== resolved.providerName && resolved.router?.hasProvider(actualProvider)
        ? resolved.router.getProvider(actualProvider)
        : resolved.provider;
    const pricing = await provider.getPricing(actualModel);
    const figures = await settleStreamUsage({
        reported: params.reported,
        pricing,
        provider: actualProvider,
        model: actualModel,
        budgetUsd: params.budgetUsd,
        estimate: async () => {
            const promptText = params.promptMessages.map((m) => m.content || '').join(' ');
            try {
                return {
                    promptTokens: await provider.countTokens(promptText, actualModel),
                    completionTokens: await provider.countTokens(params.completionText, actualModel),
                };
            } catch {
                return {
                    promptTokens: Math.max(1, Math.ceil(promptText.length / 4)),
                    completionTokens: Math.max(1, Math.ceil(params.completionText.length / 4)),
                };
            }
        },
    });
    const { cencoriChargeUsd, markupPercentage } = calculateGatewayCharge(figures.providerCostUsd, pricing, params.billingMode);
    return {
        ...figures,
        cencoriChargeUsd,
        markupPercentage,
        pricing,
        loggedProvider: resolved.customProviderTag || actualProvider,
    };
}

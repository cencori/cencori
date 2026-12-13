/**
 * The gateway's request handler: everything between an HTTP request arriving and the engine
 * (lib/gateway/engine.ts) running it, shared by `/v1/responses` and `/v1/chat/completions`.
 *
 * Each endpoint is a door: it reads its own request shape into the same messages and settings,
 * and gets its answer back in its own shape. Everything in between (auth, agents, saved
 * prompts, end-user quotas, memory, knowledge bases, document reading, the input guard, the
 * response cache, logging and budget alerts) is this one path, so a feature added here reaches
 * both endpoints, and the two cannot drift apart again.
 */

import { getAuthUser } from "@/lib/auth/get-auth-user";
import { createClient } from "@/lib/data/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabaseAdmin";
import {
    extractGatewayCallerIdentity,
    logApiGatewayRequest,
    updateApiGatewayRequestPerformance,
} from "@/lib/api-gateway-logs";
import {
    validateGatewayRequest,
    addGatewayHeaders,
    logGatewayRequest,
    incrementUsage,
    type GatewayContext,
} from "@/lib/gateway-middleware";
import { extractCencoriApiKeyFromHeaders } from "@/lib/api-keys";
import { checkEndUserQuota, recordEndUserUsage, type QuotaCheckResult } from "@/lib/end-user-billing";
import type { Tool, UnifiedChatRequest, UnifiedMessage } from "@/lib/providers/base";
import {
    computeExactCacheKey,
    getProjectCacheConfig,
    lookupCache,
    storeInCache,
    recordCacheHit,
    logCacheEvent,
} from "@/lib/cache/prompt-cache";
import { getCachedCacheConfig, setCachedCacheConfig } from "@/lib/config-cache";
import type { CacheConfig, CacheLookupResult } from "@/lib/cache/types";
import { resolvePrompt, logPromptUsage } from "@/lib/prompts/registry";
import type { ResolvedPrompt } from "@/lib/prompts/types";
import { runGatewayInputPipeline } from "@/lib/gateway/input-guard";
import { toOpenAiErrorBody } from "@/lib/gateway/guard-types";
import { runV1ProviderExecution } from "@/lib/gateway/v1-execute";
import { runV1ResponsesExecution, type ResponsesRequest } from "@/lib/gateway/v1-responses-execute";
import { buildResponsesJson, buildResponsesStreamChunk, type GatewayEngineParams } from "@/lib/gateway/engine";
import type { ResponsesBuiltInTool } from "@/lib/gateway/v1-responses-tools";
import { parseRequestControls } from "@/lib/gateway/request-controls";
import {
    buildMaskedLogPayloads,
    describeToolCallTurn,
    runChatSuccessSideEffects,
} from "@/lib/gateway/chat-post-success";
import { recordResponseTurnEvents, toolResultsIn } from "@/lib/gateway/agentic-events";
import { upgradeModelForVision } from "@/lib/gateway/chat-vision-router";
import { buildCencoriChatResponse } from "@/lib/gateway/ai-chat-support";
import { getGatewayFeatureFlags, mapProviderErrorToHttpResponse } from "@/lib/gateway-reliability";
import { ChatContentError, chatToUnifiedMessages, type ChatMessage } from "@/lib/gateway/chat-content";
import { detectProviderFromModel } from "@/lib/providers/config";
import { waitUntil } from "@vercel/functions";
import { promptPayload } from "@/lib/gateway/log-payload";
import { buildInputSafetyBlock, safetyHeaders } from "@/lib/gateway/safety-response";
import {
    buildMemoryBlock,
    getProjectMemorySettings,
    normalizeDirectiveScope,
    parseMemoryDirective,
    retrieveMemories,
    runChatMemoryWriteback,
    type MemoryDirective,
    type MemoryDirectiveInput,
    type MemorySettings,
    type RetrievedMemory,
} from "@/lib/memory";
import type { ToolCallPayload } from "@/lib/gateway/v1-types";
import type { SubscriptionTier } from "@/lib/entitlements";
import { planIncludesMemory, memoryPlanRequiredBody } from "@/lib/entitlements";
import { resolveAgentContext } from "@/lib/gateway/agent-context";
import {
    EDGE_STARTED_AT_HEADER,
    GatewayPerformanceTracker,
    type GatewayPerformanceMetrics,
    buildServerTiming,
    parseProxyEdgeTimings,
    proxyHandoffMs,
} from "@/lib/gateway/performance";
import {
    applySpeedProfile,
    resolveGatewayRoutingProfile,
    type GatewayRoutingProfile,
} from "@/lib/gateway/speed-profile";
import { buildPassthroughInputPipeline, isFastLaneRequest } from "@/lib/gateway/fast-lane";
import { warmGatewayProjectConfig } from "@/lib/gateway/request-config";
import { isAutoRouterModel } from "@/lib/gateway/auto-router";
import {
    injectKnowledge,
    KNOWLEDGE_CITATIONS_HEADER,
    knowledgeCitations as toKnowledgeCitations,
    knowledgeResponseField,
    resolveRequestedKnowledgeBases,
    startKnowledgeRetrieval,
} from "@/lib/gateway/chat-knowledge";
import { translateResponsesInputItems, type TranslatableInputItem } from "@/lib/gateway/responses-translate";
import { MAX_TEXT_FIELD_BYTES, utf8Bytes, validateResponsesInput } from "@/lib/gateway/responses-input";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

type SupabaseAdminClient = ReturnType<typeof createAdminClient>;

/**
 * Which endpoint a request came in by, and so which shape it is read in and answered in:
 * `/v1/responses`, `/v1/chat/completions`, or `/api/ai/chat` (the legacy Cencori shape every
 * deployed SDK parses: flat errors, camelCase aliases, the superset response body).
 */
export type GatewayDoor = "responses" | "chat" | "cencori";

/** Cencori's additions, accepted on both endpoints. */
type CencoriExtensions = {
    /** A saved prompt to run, by name, with its variables. */
    prompt?: { name?: string; id?: string; variables?: Record<string, string> };
    memory?: MemoryDirectiveInput;
    /** Knowledge base ids (`kb_...`) to ground the answer in, with citations. */
    knowledge_bases?: unknown;
    routing_profile?: GatewayRoutingProfile;
    /** Fast-lane passthrough: skip gateway guards, cache and retries (the caller runs its own). */
    passthrough?: boolean;
    fast_lane?: boolean;
    /** Per-request provider timeout override (ms). */
    timeout_ms?: unknown;
    /** Per-request cost budget (USD). */
    max_cost_usd?: unknown;
};

type ChatRequestBody = CencoriExtensions & {
    model?: string;
    messages?: ChatMessage[];
    tools?: Tool[];
    tool_choice?: UnifiedChatRequest["toolChoice"];
    reasoning_effort?: unknown;
    stream?: boolean;
    stream_options?: { include_usage?: boolean };
    temperature?: number;
    max_tokens?: number;
    /** OpenAI's newer name for max_tokens; the OpenAI SDK sends this for current models. */
    max_completion_tokens?: number;
    frequency_penalty?: number;
    frequencyPenalty?: number;
    presence_penalty?: number;
    presencePenalty?: number;
    user?: string;
};

type ResponsesRequestBody = ResponsesRequest & CencoriExtensions & {
    frequency_penalty?: number;
    presence_penalty?: number;
};

const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

// Unknown values are dropped rather than forwarded, so a typo falls back to the
// model's default effort instead of a provider 400.
function parseReasoningEffort(value: unknown): UnifiedChatRequest["reasoningEffort"] {
    return REASONING_EFFORTS.find((effort) => effort === value);
}

const normalizeGatewayModelId = (modelId: string): string => {
    // OpenClaw custom provider aliases may send "cencori/<model>".
    // Normalize to the actual upstream model ID used in provider configs.
    const strippedModel = modelId.startsWith("cencori/")
        ? modelId.slice("cencori/".length)
        : modelId;

    const aliases: Record<string, string> = {
        "gpt-5.4-thinking": "gpt-5.4",
        "gpt-5.3": "gpt-5.3-chat-latest",
        "gpt-5.3-instant": "gpt-5.3-chat-latest",
    };

    return aliases[strippedModel] || strippedModel;
};

/** Pull the assistant text out of a cached completion, whatever shape it was stored in. */
function extractCachedResponseText(cached: unknown): string {
    if (!cached || typeof cached !== "object") return "";
    const record = cached as { choices?: Array<{ message?: { content?: unknown } }>; content?: unknown };
    const choice = Array.isArray(record.choices) ? record.choices[0] : null;
    if (typeof choice?.message?.content === "string") return choice.message.content;
    if (typeof record.content === "string") return record.content;
    return "";
}

/** A response body read back as JSON: the cache's and the engine's, whose fields are read loosely here. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type JsonBody = Record<string, any>;

const STREAM_HEADERS = {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
};

function buildCachedOpenAiStreamResponse(cached: JsonBody): NextResponse {
    const encoder = new TextEncoder();
    const model = typeof cached.model === "string" ? cached.model : "cached";
    const choice = Array.isArray(cached.choices) ? cached.choices[0] : null;
    const content = extractCachedResponseText(cached);
    const finishReason = typeof choice?.finish_reason === "string"
        ? choice.finish_reason
        : "stop";
    const completionId = typeof cached.id === "string"
        ? cached.id
        : `chatcmpl-cache-${crypto.randomUUID()}`;
    const created = typeof cached.created === "number"
        ? cached.created
        : Math.floor(Date.now() / 1000);
    const chunk = (delta: Record<string, unknown>, terminal: string | null) => ({
        id: completionId,
        object: "chat.completion.chunk",
        created,
        model,
        choices: [{ index: 0, delta, finish_reason: terminal }],
    });

    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk({ content }, null))}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({
                ...chunk({}, finishReason),
                ...(cached.usage ? { usage: cached.usage } : {}),
            })}\n\n`));
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
        },
    });

    return new NextResponse(stream, { headers: STREAM_HEADERS });
}

/**
 * The cache holds Chat Completions bodies, whichever endpoint wrote them, so one cache serves
 * both. A Responses request that hits it gets the same answer in its own shape.
 */
function cachedAsResponses(cached: JsonBody, stream: boolean, metadata?: Record<string, string>) {
    const usage = (cached.usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    const response = buildResponsesJson({
        model: typeof cached.model === "string" ? cached.model : "cached",
        content: extractCachedResponseText(cached),
        toolOutputs: [],
        usage: {
            promptTokens: usage.prompt_tokens ?? 0,
            completionTokens: usage.completion_tokens ?? 0,
            totalTokens: usage.total_tokens ?? 0,
        },
        metadata,
    });
    if (!stream) return { response, http: NextResponse.json(response) };

    const encoder = new TextEncoder();
    const text = extractCachedResponseText(cached);
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            const send = (chunk: string) => controller.enqueue(encoder.encode(chunk));
            if (text) {
                send(buildResponsesStreamChunk({ type: "response.output_text.delta", data: { delta: text, index: 0 } }));
            }
            send(buildResponsesStreamChunk({ type: "response.output_text.done", data: { index: 0, text } }));
            send(buildResponsesStreamChunk({ type: "response.done", data: { response } }));
            controller.close();
        },
    });
    return { response, http: new NextResponse(body, { headers: STREAM_HEADERS }) };
}

/** A Responses answer as a Chat Completions body, for the shared cache. Text-only: tool turns are never cached. */
function responsesAsCacheable(json: JsonBody): Record<string, unknown> {
    const output = Array.isArray(json.output) ? json.output : [];
    const message = output.find((item: { type?: string }) => item.type === "message");
    const content = Array.isArray(message?.content)
        ? message.content.map((part: { text?: string }) => part.text ?? "").join("")
        : "";
    const usage = (json.usage ?? {}) as { input_tokens?: number; output_tokens?: number; total_tokens?: number };
    return {
        id: typeof json.id === "string" ? json.id : `chatcmpl-${crypto.randomUUID()}`,
        object: "chat.completion",
        created: typeof json.created === "number" ? json.created : Math.floor(Date.now() / 1000),
        model: json.model,
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
        usage: {
            prompt_tokens: usage.input_tokens ?? 0,
            completion_tokens: usage.output_tokens ?? 0,
            total_tokens: usage.total_tokens ?? 0,
        },
    };
}

/**
 * Insert a tool call as a pending action for Shadow Mode approval.
 * Returns the action ID for polling.
 */
const createPendingAction = async (
    supabase: SupabaseAdminClient,
    agentId: string,
    toolCall: ToolCallPayload
): Promise<string | null> => {
    try {
        const { data, error } = await supabase.from("agent_actions").insert({
            agent_id: agentId,
            type: "tool_call",
            payload: toolCall,
            status: "pending",
        }).select("id").single();
        if (error) throw error;
        return data?.id || null;
    } catch (e) {
        console.error("Failed to create pending action", e);
        return null;
    }
};

/**
 * Record a tool call returned to the client (shadow mode OFF). Cencori does
 * not execute arbitrary customer functions, so the audit status is
 * "dispatched", not "executed".
 */
const createDispatchedAction = async (
    supabase: SupabaseAdminClient,
    agentId: string,
    toolCall: ToolCallPayload
) => {
    try {
        await supabase.from("agent_actions").insert({
            agent_id: agentId,
            type: "tool_call",
            payload: toolCall,
            status: "dispatched",
        });
    } catch (e) {
        console.error("Failed to log action", e);
    }
};

/** The engine's nested error body in the legacy door's flat shape, as the deployed SDKs read it. */
function legacyFailureBody(status: number, body: Record<string, unknown>): Record<string, unknown> {
    const nested = body.error as { message?: string; code?: string } | undefined;
    const reasons = body.reasons as string[] | undefined;
    if (nested?.code === "output_security_violation" || reasons) {
        return {
            error: "Security violation detected",
            message: "Response blocked as it contains sensitive data.",
            ...(reasons ? { reasons } : {}),
        };
    }
    return {
        error: nested?.code || "provider_error",
        // Never a bare "Provider request failed": without the status and code the caller
        // can't tell a bad request from an outage.
        message: nested?.message || `Provider request failed (HTTP ${status}, code ${nested?.code ?? "provider_error"})`,
        code: nested?.code || "provider_error",
        status,
        ...(body.retry_after != null ? { retry_after: body.retry_after } : {}),
    };
}

/** Replace every system turn with one, at the front. How an agent's or a saved prompt's instructions take over. */
function withSystemPrompt(messages: UnifiedMessage[], content: string): UnifiedMessage[] {
    return [{ role: "system", content }, ...messages.filter((m) => m.role !== "system")];
}

export async function handleGatewayRequest(req: NextRequest, door: GatewayDoor): Promise<NextResponse> {
    const isResponses = door === "responses";
    const isCencori = door === "cencori";
    const endpoint = isResponses ? "/v1/responses" : isCencori ? "/api/ai/chat" : "/v1/chat/completions";
    const startedAt = Date.now();
    const performance = new GatewayPerformanceTracker(startedAt);
    const callerIdentity = extractGatewayCallerIdentity(req.headers);
    // Edge timings measured by the Tensor proxy before this request existed
    // (auth + billing lease). Logged as attribution metadata and echoed in
    // Server-Timing so client-measured TTFT decomposes fully.
    const proxyTimings = parseProxyEdgeTimings(req.headers);
    const proxyHandoff = proxyHandoffMs(req.headers, startedAt);
    // Time from proxy.ts first seeing the request to this handler starting (middleware + routing).
    const edgeStartedAt = Number(req.headers.get(EDGE_STARTED_AT_HEADER));
    const edgeMs = Number.isFinite(edgeStartedAt) && edgeStartedAt > 0 && startedAt >= edgeStartedAt
        ? startedAt - edgeStartedAt
        : null;
    let gatewayCtx: GatewayContext | null = null;
    let routingProfile: GatewayRoutingProfile = "balanced";
    let fastLaneResponse = false;

    const respond = (response: NextResponse, errorCode?: string, errorMessage?: string) => {
        if (!gatewayCtx) {
            return response;
        }

        const logPromise = logApiGatewayRequest({
            projectId: gatewayCtx.projectId,
            apiKeyId: gatewayCtx.apiKeyId,
            requestId: gatewayCtx.requestId,
            endpoint,
            method: "POST",
            statusCode: response.status,
            startedAt,
            environment: gatewayCtx.environment,
            ipAddress: gatewayCtx.clientIp,
            countryCode: gatewayCtx.countryCode,
            userAgent: req.headers.get("user-agent"),
            callerOrigin: callerIdentity.callerOrigin,
            clientApp: callerIdentity.clientApp,
            errorCode: errorCode || null,
            errorMessage: errorMessage || null,
            metadata: {
                ...(proxyTimings.authMs !== null ? { tensor_proxy_auth_ms: proxyTimings.authMs } : {}),
                ...(proxyTimings.leaseMs !== null ? { tensor_proxy_lease_ms: proxyTimings.leaseMs } : {}),
                ...(proxyHandoff !== null ? { tensor_proxy_handoff_ms: proxyHandoff } : {}),
                gateway_preflight_steps: performance.preflightSteps(),
            },
        });
        const finalMetrics = performance.snapshot();
        if (finalMetrics.totalCompletionMs !== null) {
            void logPromise.then(() => updateApiGatewayRequestPerformance(
                gatewayCtx!.requestId,
                finalMetrics
            ));
        } else {
            void logPromise;
        }

        response.headers.set("X-Cencori-Routing-Profile", routingProfile);
        if (fastLaneResponse) {
            response.headers.set("X-Cencori-Fast-Lane", "true");
        }
        const preflight = performance.snapshot().gatewayPreflightMs;
        const breakdown = performance.breakdown();
        const serverTiming = buildServerTiming([
            { name: "tensor_auth", durMs: proxyTimings.authMs },
            { name: "tensor_lease", durMs: proxyTimings.leaseMs },
            { name: "edge", durMs: edgeMs },
            { name: "cencori_preflight", durMs: preflight },
            // Each preflight step (s_) and each timed call inside one (c_), so a slow request
            // shows where the time went without reading logs.
            ...Object.entries(breakdown.steps).map(([name, durMs]) => ({ name: `s_${name}`, durMs })),
            ...Object.entries(breakdown.spans).map(([name, durMs]) => ({ name: `c_${name}`, durMs })),
            {
                name: "routing",
                durMs: breakdown.providerStartAt !== null && breakdown.preflightDoneAt !== null
                    ? breakdown.providerStartAt - breakdown.preflightDoneAt
                    : null,
            },
        ]);
        if (serverTiming !== null) {
            response.headers.set("Server-Timing", serverTiming);
        }
        return addGatewayHeaders(response, { requestId: gatewayCtx.requestId });
    };

    const respondError = (
        status: number,
        message: string,
        code = "invalid_request_error",
        headers?: HeadersInit
    ) => {
        return respond(
            NextResponse.json(
                isCencori
                    // The legacy shape is flat: the SDKs read `error` and `message` at the top.
                    ? { error: code, message }
                    : {
                        error: { message, type: "invalid_request_error", code },
                        // The Responses shape says so in the body too; the chat shape never has.
                        ...(isResponses ? { status: "failed" } : {}),
                    },
                { status, headers }
            ),
            code,
            message
        );
    };

    try {
        // Body parsing is independent of authentication and project checks;
        // overlap it with remote validation instead of adding another serial
        // phase to preflight. Read a clone: validation reads the body too (the
        // empty-wallet check needs the model to tell whose key will run), and a
        // request whose body is already being read can't be read or cloned
        // again. Reading `req` itself here made that check fail closed, so every
        // call on a customer's own key with no credits got 403
        // credit_balance_exhausted (2026-11-15).
        const bodyPromise: Promise<unknown> = req.clone().json().catch(() => undefined);
        const authHeader = req.headers.get("Authorization");
        const providedApiKey = extractCencoriApiKeyFromHeaders(req.headers);

        // Determine auth mode: API key (production agents) vs user token (dashboard testing)
        const isApiKeyAuth = !!providedApiKey;

        let authenticatedProjectId: string | null = null;
        let authenticatedUserId: string | null = null;

        if (isApiKeyAuth) {
            // ── Production Path: Full gateway validation (rate limit, spend cap, auth) ──
            const validation = await validateGatewayRequest(req, performance);
            performance.step("auth");
            if (!validation.success) {
                return validation.response;
            }
            gatewayCtx = validation.context;
            authenticatedProjectId = gatewayCtx.projectId;
        } else if (authHeader) {
            // ── Dashboard Path: User token auth (for testing from UI) ──
            const userClient = createClient(supabaseUrl, supabaseAnonKey, {
                global: { headers: { Authorization: authHeader } },
            });
            const { data: { user }, error: authError } = await getAuthUser(userClient);
            if (authError || !user) {
                return respondError(401, "Unauthorized", "unauthorized");
            }
            authenticatedUserId = user.id;
        } else {
            return respondError(401, "Missing Authorization", "missing_authorization");
        }

        // ── Agent resolution ──
        const adminClient = createAdminClient();
        const agentResult = await resolveAgentContext({
            supabase: adminClient,
            req,
            gatewayCtx,
            authenticatedProjectId,
            authenticatedUserId,
            startedAt,
        });

        let agentId: string | null = null;
        let shadowMode = false;
        let agentConfig: { model?: string | null; system_prompt?: string | null; tools?: string[] | null } | null = null;

        if (agentResult.ok) {
            agentId = agentResult.agent.agentId;
            shadowMode = agentResult.agent.shadowMode;
            agentConfig = agentResult.agent.agentConfig;
            gatewayCtx = agentResult.agent.gatewayCtx;
        } else if (agentResult.errorCode === "agent_not_found") {
            // No agent — allowed for API key requests. Except on the legacy door, which has
            // always refused an agent key whose agent is gone rather than run it as a plain key.
            if (isCencori && (gatewayCtx?.keyType === "agent" || providedApiKey?.startsWith("cake_"))) {
                return respond(
                    NextResponse.json({ error: "Invalid Agent Key: No agent associated with this key" }, { status: 401 }),
                    "invalid_agent_key"
                );
            }
        } else if (agentResult.response) {
            return respond(agentResult.response, agentResult.errorCode, agentResult.errorMessage);
        }

        performance.step("agent");

        // ── Parse Request Body ──
        const rawBody = await bodyPromise;
        performance.step("body");
        if (rawBody === undefined) {
            return respondError(400, "Request body must be valid JSON.", "invalid_json");
        }
        if (!rawBody || typeof rawBody !== "object") {
            return respondError(400, "Request body must be a JSON object.", "invalid_request");
        }
        const extensions = (isCencori
            ? { ...(rawBody as Record<string, unknown>), knowledge_bases: (rawBody as Record<string, unknown>).knowledgeBases ?? (rawBody as Record<string, unknown>).knowledge_bases }
            : rawBody) as CencoriExtensions;
        const controls = parseRequestControls(extensions);
        if ("error" in controls) {
            return respondError(400, controls.error, "invalid_request_controls");
        }
        routingProfile = resolveGatewayRoutingProfile(
            extensions.routing_profile,
            req.headers.get("x-cencori-routing-profile")
        );

        // ── Read the door's own shape into the engine's terms ──
        let chatBody: ChatRequestBody | null = null;
        let responsesBody: ResponsesRequestBody | null = null;
        let messages: UnifiedMessage[];
        let shouldStream: boolean;
        let configuredModel: unknown;
        let temperature: number | undefined;
        let maxTokens: number | undefined;
        const usesAgentPrompt = Boolean(agentConfig?.system_prompt);

        if (isResponses) {
            const body = rawBody as ResponsesRequestBody;
            responsesBody = body;
            if (body.model !== undefined && typeof body.model !== "string") {
                return respondError(400, "Model must be a string.", "invalid_model");
            }
            if (body.instructions !== undefined
                && (typeof body.instructions !== "string" || utf8Bytes(body.instructions) > MAX_TEXT_FIELD_BYTES)) {
                return respondError(400, "Instructions must be a string no larger than 1 MiB.", "invalid_instructions");
            }
            if (!body.model && !agentConfig?.model && !gatewayCtx?.defaultModel) {
                return respondError(400, "Missing model. Provide model in request body or set a default model in project settings.", "missing_model");
            }
            const inputValidationError = validateResponsesInput(body.input);
            if (inputValidationError) {
                return respondError(400, inputValidationError, "invalid_input");
            }
            // Single shared translator (lib/gateway/responses-translate.ts): drift between two
            // translators is how balanced histories reached providers unbalanced.
            const translated = translateResponsesInputItems(
                (body.input ?? []) as TranslatableInputItem[] | string,
                agentConfig?.system_prompt || body.instructions,
            );
            if (translated.dropped.length > 0) {
                console.warn("[Gateway/Responses] Translator dropped input items before dispatch", {
                    dropped: translated.dropped,
                });
            }
            messages = translated.messages;
            shouldStream = body.stream || false;
            configuredModel = agentConfig?.model || body.model || gatewayCtx?.defaultModel || "";
            temperature = body.temperature;
            maxTokens = body.max_output_tokens;
        } else {
            const raw = rawBody as ChatRequestBody & Record<string, unknown>;
            // The legacy door takes camelCase spellings beside the OpenAI ones, and streams
            // only when asked to.
            const body: ChatRequestBody = isCencori
                ? {
                    ...raw,
                    max_tokens: typeof raw.maxTokens === "number" ? raw.maxTokens : raw.max_tokens,
                    user: (typeof raw.userId === "string" && raw.userId) || raw.user,
                    tool_choice: (raw.toolChoice ?? raw.tool_choice) as ChatRequestBody["tool_choice"],
                    frequency_penalty: typeof raw.frequencyPenalty === "number" ? raw.frequencyPenalty : raw.frequency_penalty,
                    presence_penalty: typeof raw.presencePenalty === "number" ? raw.presencePenalty : raw.presence_penalty,
                    stream: raw.stream === true,
                    knowledge_bases: raw.knowledgeBases ?? raw.knowledge_bases,
                }
                : raw;
            chatBody = body;
            const chatMessages = body.messages ?? [];
            if (!Array.isArray(chatMessages) || chatMessages.length === 0) {
                return isCencori
                    ? respond(NextResponse.json({ error: "Invalid request: messages array is required" }, { status: 400 }), "missing_messages")
                    : respondError(400, "Missing messages", "missing_messages");
            }
            try {
                messages = chatToUnifiedMessages(chatMessages);
            } catch (contentError) {
                if (contentError instanceof ChatContentError) {
                    return respondError(400, contentError.message, contentError.code);
                }
                throw contentError;
            }
            // An agent's own prompt replaces whatever system turns the caller sent.
            if (agentConfig?.system_prompt) {
                messages = withSystemPrompt(messages, agentConfig.system_prompt);
            }
            shouldStream = typeof body.stream === "boolean" ? body.stream : Boolean(agentConfig);
            configuredModel = agentConfig?.model || body.model || gatewayCtx?.defaultModel
                // The legacy door never refused a request for naming no model.
                || (isCencori ? "gemini-2.5-flash" : undefined);
            temperature = body.temperature;
            maxTokens = body.max_tokens ?? body.max_completion_tokens;
        }

        // Images and PDFs run through the same pipeline as text: roles, system prompts,
        // history, tools and streaming all apply.
        const isVisionRequest = messages.some((m) => (m.images?.length ?? 0) > 0);
        const hasFiles = messages.some((m) => (m.files?.length ?? 0) > 0);
        const hasMedia = isVisionRequest || hasFiles;

        // Resolve model: agent config overrides request model; non-agent mode uses request/default project model.
        if (typeof configuredModel !== "string" || configuredModel.trim().length === 0) {
            return respondError(
                400,
                agentConfig
                    ? "No model configured. Set a model in the agent dashboard."
                    : "Missing model. Provide model in request body or set a default model in project settings.",
                isResponses ? "missing_model" : "missing_model_configuration"
            );
        }
        let model = normalizeGatewayModelId(configuredModel.trim());
        // A model that can't see is switched to one that can; vision-capable models,
        // `auto` and unknown providers pass through untouched.
        if (isVisionRequest && !isAutoRouterModel(model)) {
            model = normalizeGatewayModelId(upgradeModelForVision(model).model);
        }

        // ── Prompt Registry resolution (when the agent has no prompt of its own) ──
        let resolvedPrompt: ResolvedPrompt | null = null;
        const promptRef = extensions.prompt?.name || extensions.prompt?.id || req.headers.get("X-Cencori-Prompt");
        if (promptRef && gatewayCtx && !usesAgentPrompt) {
            try {
                const varsHeader = req.headers.get("X-Cencori-Prompt-Vars");
                const variables = extensions.prompt?.variables
                    || (varsHeader ? JSON.parse(varsHeader) : undefined);

                resolvedPrompt = await resolvePrompt(gatewayCtx.projectId, promptRef, variables);
                if (!resolvedPrompt) {
                    return respondError(404, `Prompt "${promptRef}" not found or has no active version`, "prompt_not_found");
                }
                messages = withSystemPrompt(messages, resolvedPrompt.content);
            } catch (error) {
                const msg = error instanceof Error ? error.message : "Prompt resolution failed";
                return respondError(400, msg, "prompt_resolution_failed");
            }
        }

        let hedgeDelayMs: number | undefined;
        if (routingProfile === "speed" && !hasMedia && !isAutoRouterModel(model)) {
            const speed = applySpeedProfile({ model, maxTokens, messages });
            model = normalizeGatewayModelId(speed.model);
            maxTokens = speed.maxTokens;
            messages = speed.messages;
            hedgeDelayMs = speed.hedgeDelayMs;
        }

        // ── End-User Billing: Quota Check ──
        const endUserId = (chatBody?.user ?? responsesBody?.user)?.trim() || null;
        performance.step("prompt");
        let endUserQuota: QuotaCheckResult | null = null;

        if (gatewayCtx?.endUserBillingEnabled && endUserId) {
            endUserQuota = await checkEndUserQuota(
                gatewayCtx.projectId,
                endUserId,
                model,
                gatewayCtx.environment
            );

            const modelNotAllowed =
                endUserQuota.reason?.startsWith("model_not_allowed:")
                || Boolean(
                    endUserQuota.allowedModels
                    && endUserQuota.allowedModels.length > 0
                    && !isAutoRouterModel(model)
                    && !endUserQuota.allowedModels.includes(model)
                );

            if (modelNotAllowed) {
                return respondError(
                    403,
                    `Model "${model}" is not allowed for this end-user's rate plan`,
                    "end_user_model_not_allowed"
                );
            }

            if (!endUserQuota.allowed) {
                const retryHeaders = endUserQuota.retryAfterSeconds != null
                    ? { "Retry-After": String(endUserQuota.retryAfterSeconds) }
                    : undefined;
                return respondError(
                    429,
                    `End-user quota exceeded: ${endUserQuota.reason || "limit reached"}`,
                    "end_user_quota_exceeded",
                    retryHeaders
                );
            }
        }

        // Record end-user usage after a successful request (fire-and-forget)
        const maybeRecordEndUserUsage = (usageAndCost: {
            promptTokens: number;
            completionTokens: number;
            totalTokens: number;
            providerCostUsd: number;
            cencoriChargeUsd: number;
            markupPercentage: number;
        }) => {
            if (gatewayCtx?.endUserBillingEnabled && endUserId && endUserQuota) {
                recordEndUserUsage({
                    projectId: gatewayCtx.projectId,
                    externalUserId: endUserId,
                    environment: gatewayCtx.environment,
                    tokens: {
                        prompt: usageAndCost.promptTokens,
                        completion: usageAndCost.completionTokens,
                        total: usageAndCost.totalTokens,
                    },
                    cost: {
                        providerUsd: usageAndCost.providerCostUsd,
                        cencoriChargeUsd: usageAndCost.cencoriChargeUsd,
                    },
                    customerMarkupPercentage: endUserQuota.markupPercentage,
                    flatRatePerRequest: endUserQuota.flatRatePerRequest,
                    currency: endUserQuota.currency,
                    pricingModel: endUserQuota.pricingModel,
                    pricingTiers: endUserQuota.pricingTiers,
                    monthlyTokensUsed: endUserQuota.monthlyTokensUsed,
                    platformCommissionPercentage: endUserQuota.platformCommissionPercentage,
                });
            }
        };

        if (!gatewayCtx) {
            return respondError(500, "Request context missing", "gateway_context_missing");
        }

        const activeGatewayCtx = gatewayCtx;

        // ── Memory directive (API opt-in: presence of `memory` enables it) ──
        let memoryDirective: MemoryDirective | null = null;
        performance.step("end_user_quota");
        let memorySettings: MemorySettings | null = null;

        if (extensions.memory !== undefined) {
            // Memory comes with a paid plan.
            if (!planIncludesMemory(gatewayCtx.tier)) {
                return respondError(403, memoryPlanRequiredBody(gatewayCtx.projectId).message, "memory_requires_plan");
            }
            memorySettings = await getProjectMemorySettings(adminClient, gatewayCtx.projectId);
            if (!memorySettings.enabled) {
                return respondError(403, "Memory is disabled for this project.", "memory_disabled");
            }

            const parsedDirective = parseMemoryDirective(extensions.memory);
            if (!parsedDirective.ok) {
                return respondError(400, parsedDirective.error, "invalid_memory_directive");
            }
            memoryDirective = normalizeDirectiveScope(parsedDirective.directive, gatewayCtx.organizationId);
        }

        // ── Knowledge bases (RAG): opt-in by naming them ──
        let knowledgeBaseIds: string[] = [];
        if (extensions.knowledge_bases !== undefined) {
            const knowledgeRequest = await resolveRequestedKnowledgeBases(adminClient, gatewayCtx, extensions.knowledge_bases);
            if (!knowledgeRequest.ok) {
                return respondError(knowledgeRequest.status, knowledgeRequest.message, knowledgeRequest.code);
            }
            knowledgeBaseIds = knowledgeRequest.ids;
        }

        // OpenAI, Anthropic and Google read PDFs natively, scanned pages included. Any other
        // provider gets the PDF's text, read here, so the request still works.
        if (hasFiles && !isAutoRouterModel(model)) {
            const provider = detectProviderFromModel(model);
            if (!provider || !["openai", "anthropic", "google"].includes(provider)) {
                const { extractDocument } = await import("@/lib/documents/extract");
                for (const message of messages) {
                    if (!message.files?.length) continue;
                    const notes: string[] = [];
                    for (const file of message.files) {
                        try {
                            const extracted = await extractDocument(activeGatewayCtx, {
                                bytes: Buffer.from(file.data, "base64"),
                                mimeType: file.mimeType,
                                filename: file.filename,
                            });
                            notes.push(`[Attached file: ${file.filename}]\n${extracted.text.slice(0, 200_000)}`);
                        } catch (extractError) {
                            const reason = extractError instanceof Error ? extractError.message : "it could not be read";
                            notes.push(`[Attached file: ${file.filename} (not read: ${reason} Models from OpenAI, Anthropic and Google read scanned PDFs directly.)]`);
                        }
                    }
                    message.content = [message.content, ...notes].filter(Boolean).join("\n\n");
                    delete message.files;
                }
            }
        }

        // Data-plane split: warm network/security/rules/failover/BYOK/cache
        // config in one fetch so the input pipeline and provider resolution
        // below hit instance memory instead of fanning out serial DB reads.
        // Never throws — on failure the per-reader paths run as before.
        performance.step("memory_knowledge_settings");
        await warmGatewayProjectConfig(adminClient, gatewayCtx.projectId);
        performance.step("project_config");

        // Kick off memory retrieval in parallel with the input pipeline —
        // the embedding + RPC overlap the pipeline's own work. retrieveMemories
        // is fail-open: any failure yields [] and the request proceeds.
        const lastUserMessageText =
            [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
        const memoryPromise: Promise<RetrievedMemory[]> =
            memoryDirective?.retrieve
                ? retrieveMemories({
                    supabase: adminClient,
                    organizationId: activeGatewayCtx.organizationId,
                    projectId: activeGatewayCtx.projectId,
                    directive: memoryDirective,
                    queryText: lastUserMessageText,
                    tier: (activeGatewayCtx.tier || "free") as SubscriptionTier,
                    settings: memorySettings ?? undefined,
                    billing: { reference: activeGatewayCtx.requestId, endpoint: "/v1/chat/completions", apiKeyId: activeGatewayCtx.apiKeyId },
                    onEmbeddingUsage: usage => {
                        waitUntil(Promise.all([
                            logGatewayRequest(activeGatewayCtx, {
                                endpoint: "memory/search",
                                model: usage.model,
                                provider: usage.provider,
                                status: "success",
                                promptTokens: usage.totalTokens,
                                completionTokens: 0,
                                totalTokens: usage.totalTokens,
                                costUsd: usage.cencoriChargeUsd,
                                providerCostUsd: usage.providerCostUsd,
                                cencoriChargeUsd: usage.cencoriChargeUsd,
                                markupPercentage: usage.markupPercentage,
                                metadata: { source: "chat_memory_retrieval" },
                                requestPayload: promptPayload(lastUserMessageText, { model: usage.model }),
                            }),
                            incrementUsage(activeGatewayCtx, usage.cencoriChargeUsd),
                        ]).then(() => undefined));
                    },
                })
                : Promise.resolve([]);

        // Knowledge retrieval overlaps the input pipeline the same way, and
        // is fail-open too: no hits means the request runs ungrounded.
        const knowledgePromise = startKnowledgeRetrieval(adminClient, activeGatewayCtx, knowledgeBaseIds, lastUserMessageText);

        // Fast-lane (passthrough): caller runs its own safety layers, so skip
        // the input scan + custom rules + governance policies in the critical
        // path. Auth, rate limiting, credits, routing, and async logging run.
        const fastLane = isFastLaneRequest(rawBody, req.headers);
        fastLaneResponse = fastLane;
        const inputPipeline = fastLane
            ? buildPassthroughInputPipeline(messages)
            : await runGatewayInputPipeline({
                supabase: adminClient,
                projectId: gatewayCtx.projectId,
                apiKeyId: gatewayCtx.apiKeyId,
                environment: gatewayCtx.environment,
                tier: (gatewayCtx.tier || "free") as SubscriptionTier,
                messages,
                endUserId,
            });

        if (!inputPipeline.ok) {
            const errorBody = inputPipeline.assistantMessage
                ? {
                    ...toOpenAiErrorBody(inputPipeline),
                    message: inputPipeline.assistantMessage,
                    ...(inputPipeline.reasons ? { reasons: inputPipeline.reasons } : {}),
                    ...(inputPipeline.matched_rules ? { matched_rules: inputPipeline.matched_rules } : {}),
                }
                : toOpenAiErrorBody(inputPipeline);
            // Input blocks already write security_incidents, but without an
            // ai_requests row the dashboard metrics stay empty and failed
            // requests look "gone". Write an error row so failures are visible.
            try {
                void logGatewayRequest(activeGatewayCtx, {
                    endpoint,
                    model,
                    provider: "cencori",
                    status: inputPipeline.status === 429 ? "rate_limited" : inputPipeline.status === 403 ? "filtered" : "error",
                    promptTokens: 0,
                    completionTokens: 0,
                    totalTokens: 0,
                    costUsd: 0,
                    providerCostUsd: 0,
                    cencoriChargeUsd: 0,
                    markupPercentage: 0,
                    errorMessage: inputPipeline.message,
                    requestPayload: { messages, model, stream: shouldStream },
                });
            } catch {
                // Logging must never break the error response.
            }
            const blockBody = isCencori
                ? {
                    error: inputPipeline.message,
                    ...(inputPipeline.assistantMessage ? { message: inputPipeline.assistantMessage } : {}),
                    ...(inputPipeline.reasons ? { reasons: inputPipeline.reasons } : {}),
                    ...(inputPipeline.matched_rules ? { matched_rules: inputPipeline.matched_rules } : {}),
                }
                : errorBody;
            return respond(
                NextResponse.json(blockBody, { status: inputPipeline.status }),
                inputPipeline.code,
                inputPipeline.message
            );
        }

        const guardedMessages = inputPipeline.messages;

        // A governance policy may send this request to another model, or to the equivalent
        // model on another provider. /api/ai/chat always obeyed it; now every endpoint does.
        if (inputPipeline.route?.model) {
            model = normalizeGatewayModelId(inputPipeline.route.model);
        } else if (inputPipeline.route?.provider) {
            const { getFallbackModel } = await import("@/lib/providers/failover");
            model = normalizeGatewayModelId(await getFallbackModel(model, inputPipeline.route.provider));
        }

        // ── Memory injection ──
        // After the input pipeline: stored facts were already redacted at
        // write time and must not be re-tokenized. Insert the facts block
        // after any leading system messages, before the first non-system turn.
        performance.step("input_pipeline");
        const retrievedMemories = await memoryPromise;
        performance.step("memory");
        if (retrievedMemories.length > 0) {
            const memoryMessage: UnifiedMessage = {
                role: "system",
                content: buildMemoryBlock(retrievedMemories, memoryDirective?.mode ?? "inject"),
            };
            let insertAt = 0;
            while (insertAt < guardedMessages.length && guardedMessages[insertAt].role === "system") {
                insertAt++;
            }
            guardedMessages.splice(insertAt, 0, memoryMessage);
        }

        // ── Knowledge injection ──
        // Same placement as memory: after the leading system messages (which
        // now include the memory block), before the first non-system turn.
        const knowledge = await knowledgePromise;
        performance.step("knowledge");
        injectKnowledge(guardedMessages, knowledge);
        const knowledgeCitations = toKnowledgeCitations(knowledge);
        const knowledgeHeaderValue = JSON.stringify(knowledgeCitations);

        // ── The agent's own tools (web search, file search, code interpreter) ──
        const builtInAgentTools: ResponsesBuiltInTool[] = [];
        if (agentId && agentConfig?.tools && agentConfig.tools.length > 0) {
            const requested = (isResponses ? responsesBody?.tools : chatBody?.tools) ?? [];
            const existingTypes = new Set<string>(requested.map((t) => (t as { type: string }).type));
            for (const toolType of agentConfig.tools) {
                if (!existingTypes.has(toolType)) {
                    builtInAgentTools.push({ type: toolType } as ResponsesBuiltInTool);
                }
            }
        }
        const requestTools: Array<{ type?: string; function?: { name?: string }; name?: string }> = [
            ...((isResponses ? responsesBody?.tools : chatBody?.tools) ?? []),
            ...builtInAgentTools,
        ] as Array<{ type?: string; function?: { name?: string }; name?: string }>;
        // What the model was allowed to do, beside what it did. A turn that called nothing reads
        // very differently depending on whether it was offered twelve tools or none.
        const offeredToolNames = requestTools
            .map((tool) => tool.function?.name || tool.name || tool.type || "")
            .filter(Boolean);

        // ── Prompt Cache Intercept ──
        let cacheConfig: CacheConfig | null = null;
        let cacheResult: CacheLookupResult | null = null;
        let cacheKey: string | null = null;
        let promptTextForCache: string | null = null;

        // Check if user wants to skip cache for this request
        const skipCache = req.headers.get("x-skip-cache")?.toLowerCase() === "true";

        // Memory interlock: responses assembled with user-specific injected
        // facts must never be cached (semantic cache matches project-wide —
        // user A's facts could serve user B), and lookups against such
        // prompts are useless. Skip the cache in both directions.
        // Auto-router responses are never cached: the concrete model depends
        // on the project's BYOK set at request time, so an `auto` cache key
        // could serve a model the current key set can no longer reach.
        // Knowledge-grounded answers skip it too: the bases change under the
        // same prompt as sources are added or re-synced.
        // Requests carrying images or PDFs skip it too: the key is built from text, so two
        // different scans under the same prompt would otherwise share an answer.
        // On /v1/responses, a turn chained to an earlier response carries history the key never
        // sees, and a structured-output turn answers in a shape the cache does not hold.
        const cacheable = requestTools.length === 0
            && !hasMedia
            && !skipCache
            && !memoryDirective?.retrieve
            && knowledgeBaseIds.length === 0
            && !fastLane
            && !isAutoRouterModel(model)
            && !responsesBody?.previous_response_id
            && !responsesBody?.response_format
            // The legacy stream shape has no cached form.
            && !(isCencori && shouldStream);
        if (cacheable) {
            try {
                // Try cache first - use cached config if available
                const cachedConfig = await performance.timed("cache_config", getCachedCacheConfig(gatewayCtx.projectId));
                if (cachedConfig) {
                    cacheConfig = cachedConfig.data;
                } else {
                    cacheConfig = await performance.timed("cache_config_db", getProjectCacheConfig(gatewayCtx.projectId));
                    // Cache the config for next time
                    await performance.timed("cache_config_set", setCachedCacheConfig(gatewayCtx.projectId, cacheConfig));
                }

                if (cacheConfig && cacheConfig.cacheEnabled && !cacheConfig.excludedModels.includes(model)) {
                    const requestTemp = temperature ?? 0;

                    if (requestTemp <= cacheConfig.maxCacheableTemperature) {
                        // Tool fields are part of the key: two conversations that
                        // differ only in which tool ran (or its result id) must
                        // not share a cached answer. Plain turns hash as before.
                        const normalizedMsgs = guardedMessages.map(m => ({
                            role: String(m.role),
                            content: typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""),
                            ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
                            ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}),
                        }));

                        cacheKey = computeExactCacheKey({
                            projectId: gatewayCtx.projectId,
                            environment: gatewayCtx.environment,
                            model,
                            temperature: requestTemp,
                            maxTokens,
                            messages: normalizedMsgs,
                        });

                        promptTextForCache = normalizedMsgs.map(m => `${m.role}: ${m.content}`).join("\n");

                                // The reliability kill switch can turn semantic matching off everywhere.
                        const semanticAllowed = cacheConfig.semanticMatchEnabled && getGatewayFeatureFlags().semanticCacheEnabled;
                        cacheResult = await performance.timed("cache_lookup", lookupCache({
                            projectId: gatewayCtx.projectId,
                            environment: gatewayCtx.environment,
                            cacheKey,
                            promptText: promptTextForCache,
                            model,
                            maxTokens,
                            // Streaming stays on the exact Redis path. A
                            // semantic miss would add an embedding request to
                            // the most latency-sensitive request mode.
                            config: { ...cacheConfig, semanticMatchEnabled: semanticAllowed && !shouldStream },
                        }));

                        if (cacheResult.hit && cacheResult.response) {
                            // Track hit
                            const estimatedTokens = cacheResult.estimatedTokens || cacheResult.response?.usage?.total_tokens || 0;
                            const estimatedCost = cacheResult.estimatedCostUsd || Number(cacheResult.response?.cost_usd) || 0;
                            if (cacheResult.entryId) {
                                void recordCacheHit(cacheResult.entryId, estimatedTokens, estimatedCost);
                            }
                            void logCacheEvent({
                                projectId: gatewayCtx.projectId,
                                entryId: cacheResult.entryId,
                                eventType: cacheResult.hitType === "exact" ? "hit_exact" : "hit_semantic",
                                model,
                                similarityScore: cacheResult.similarityScore ?? undefined,
                                latencySavedMs: Date.now() - startedAt,
                                tokensSaved: estimatedTokens,
                                costSavedUsd: estimatedCost,
                                requestId: gatewayCtx.requestId,
                                environment: gatewayCtx.environment,
                            });

                            // Log as cached request (zero cost). The payloads come
                            // from the cache hit itself so a served-from-cache row
                            // is still inspectable in the console.
                            void logGatewayRequest(activeGatewayCtx, {
                                endpoint,
                                model,
                                provider: "cache",
                                status: "success",
                                promptTokens: 0,
                                completionTokens: 0,
                                totalTokens: 0,
                                costUsd: 0,
                                providerCostUsd: 0,
                                cencoriChargeUsd: 0,
                                markupPercentage: 0,
                                endUserId: endUserId || undefined,
                                requestPayload: {
                                    messages: normalizedMsgs,
                                    model,
                                    stream: shouldStream,
                                },
                                responsePayload: {
                                    content: extractCachedResponseText(cacheResult.response),
                                    finishReason: "cached",
                                },
                            });
                            void incrementUsage(gatewayCtx, 0);

                            performance.markPreflightComplete();
                            performance.markClientFirstByte();
                            performance.markComplete(Number(
                                cacheResult.response?.usage?.completion_tokens ?? 0
                            ));
                            let cachedResponse: NextResponse;
                            if (isResponses) {
                                const cached = cachedAsResponses(
                                    cacheResult.response as JsonBody,
                                    shouldStream,
                                    responsesBody?.metadata,
                                );
                                // A cached answer can still start a chain.
                                if (responsesBody?.store !== false) {
                                    const { storeResponse } = await import("@/lib/gateway/v1-responses-store");
                                    await storeResponse(adminClient, gatewayCtx.projectId, gatewayCtx.organizationId, cached.response);
                                }
                                cachedResponse = cached.http;
                            } else if (isCencori) {
                                const cached = cacheResult.response as JsonBody;
                                cachedResponse = NextResponse.json(buildCencoriChatResponse({
                                    content: extractCachedResponseText(cached),
                                    actualModel: typeof cached.model === "string" ? cached.model : model,
                                    actualProvider: typeof cached.provider === "string" ? cached.provider : "cache",
                                    usage: {
                                        promptTokens: cached.usage?.prompt_tokens ?? 0,
                                        completionTokens: cached.usage?.completion_tokens ?? 0,
                                        totalTokens: cached.usage?.total_tokens ?? 0,
                                    },
                                    costUsd: 0,
                                    finishReason: cached.choices?.[0]?.finish_reason ?? cached.finish_reason ?? "stop",
                                    cacheHit: { type: cacheResult.hitType === "semantic" ? "semantic" : "exact" },
                                }));
                            } else {
                                cachedResponse = shouldStream
                                    ? buildCachedOpenAiStreamResponse(cacheResult.response as JsonBody)
                                    : NextResponse.json(cacheResult.response);
                            }
                            cachedResponse.headers.set("X-Cache", cacheResult.hitType === "exact" ? "HIT-EXACT" : "HIT-SEMANTIC");
                            cachedResponse.headers.set("X-Cencori-Cache", cacheResult.hitType === "exact" ? "HIT" : "SEMANTIC-HIT");
                            if (cacheResult.similarityScore) {
                                cachedResponse.headers.set("X-Cache-Similarity", String(cacheResult.similarityScore.toFixed(4)));
                            }
                            return respond(cachedResponse);
                        } else {
                            void logCacheEvent({
                                projectId: gatewayCtx.projectId,
                                entryId: null,
                                eventType: "miss",
                                model,
                                requestId: gatewayCtx.requestId,
                                environment: gatewayCtx.environment,
                            });
                        }
                    }
                }
            } catch (error) {
                // Cache failures should never block requests
                console.error("[Cache] Intercept failed:", error);
            }
        }

        // Store a non-streaming answer in the cache, as a Chat Completions body whichever door it came by.
        const maybeCacheResponse = (responseJson: JsonBody) => {
            if (cacheConfig?.cacheEnabled && cacheKey && !shouldStream && promptTextForCache) {
                const cacheable = isResponses ? responsesAsCacheable(responseJson) : responseJson;
                const tokens = Number((cacheable as { usage?: { total_tokens?: number } }).usage?.total_tokens ?? 0);
                void Promise.resolve(storeInCache({
                    projectId: activeGatewayCtx.projectId,
                    cacheKey,
                    promptText: promptTextForCache,
                    model,
                    environment: activeGatewayCtx.environment,
                    temperature,
                    maxTokens,
                    response: cacheable,
                    embedding: cacheResult?.embedding ?? null,
                    ttlSeconds: cacheConfig.ttlSeconds,
                    estimatedTokens: tokens,
                    estimatedCostUsd: 0,
                })).then(() => {
                    void logCacheEvent({
                        projectId: activeGatewayCtx.projectId,
                        entryId: null,
                        eventType: "store",
                        model,
                        tokensSaved: tokens,
                        costSavedUsd: 0,
                        requestId: activeGatewayCtx.requestId,
                        environment: activeGatewayCtx.environment,
                    });
                });
            }
        };

        // Log prompt usage after successful completion
        const maybeLogPromptUsage = () => {
            if (resolvedPrompt) {
                void logPromptUsage({
                    projectId: activeGatewayCtx.projectId,
                    promptId: resolvedPrompt.promptId,
                    versionId: resolvedPrompt.versionId,
                    model,
                    apiKeyId: activeGatewayCtx.apiKeyId ?? undefined,
                    requestId: activeGatewayCtx.requestId,
                    variablesUsed: extensions.prompt?.variables || null,
                    latencyMs: Date.now() - startedAt,
                });
            }
        };

        // ── Memory writeback (async — runs after the response flushes) ──
        const scheduleMemoryWriteback = (assistantText: string) => {
            if (memoryDirective?.write && memorySettings && assistantText) {
                const directive = memoryDirective;
                const settings = memorySettings;
                waitUntil(
                    runChatMemoryWriteback({
                        supabase: adminClient,
                        gatewayCtx: activeGatewayCtx,
                        directive,
                        settings,
                        userText: inputPipeline.inputText,
                        assistantText,
                    })
                );
            }
        };

        /**
         * The request log row: the prompt and answer masked by the project's custom data rules,
         * the tools offered and called, and what ties the row to its run. Then budget alerts on
         * success, and on /v1/responses the turn's timeline (lib/gateway/agentic-events.ts).
         * In waitUntil, so a closing stream can't drop the billing row.
         */
        const logSuccess: GatewayEngineParams["logSuccess"] = (meta) => {
            waitUntil(
                (async () => {
                    const { loggedMessages, loggedResponse, loggedToolCalls } = await buildMaskedLogPayloads({
                        messages: guardedMessages.map((m) => ({
                            role: m.role,
                            content: describeToolCallTurn(m),
                        })),
                        responseText: meta.responseText ?? "",
                        toolCalls: meta.toolCalls,
                        customRules: inputPipeline.customRules,
                    });

                    await logGatewayRequest(activeGatewayCtx, {
                        endpoint,
                        model: meta.model,
                        provider: meta.provider,
                        status: meta.status,
                        promptTokens: meta.promptTokens,
                        completionTokens: meta.completionTokens,
                        totalTokens: meta.totalTokens,
                        cacheReadTokens: meta.cacheReadTokens,
                        cacheWriteTokens: meta.cacheWriteTokens,
                        uncachedPromptTokens: meta.uncachedPromptTokens,
                        costUsd: meta.cencoriChargeUsd,
                        providerCostUsd: meta.providerCostUsd,
                        cencoriChargeUsd: meta.cencoriChargeUsd,
                        markupPercentage: meta.markupPercentage,
                        endUserId: endUserId || undefined,
                        errorMessage: meta.errorMessage,
                        // What ties this row to the run it belongs to. Without it an agent task
                        // spanning twelve requests is twelve unrelated rows.
                        metadata: {
                            ...(isResponses && meta.responseId ? { response_id: meta.responseId } : {}),
                            ...(responsesBody?.previous_response_id
                                ? { previous_response_id: responsesBody.previous_response_id }
                                : {}),
                            ...(agentId ? { agent_id: agentId } : {}),
                        },
                        requestPayload: {
                            messages: loggedMessages,
                            model,
                            stream: shouldStream,
                            ...(offeredToolNames.length > 0 ? { tools: offeredToolNames } : {}),
                        },
                        responsePayload: meta.responseText !== undefined
                            ? {
                                content: loggedResponse,
                                ...(meta.finishReason ? { finishReason: meta.finishReason } : {}),
                                ...(loggedToolCalls.length > 0 ? { tool_calls: loggedToolCalls } : {}),
                            }
                            : undefined,
                    });

                    if (meta.status !== "error") {
                        await runChatSuccessSideEffects({ gatewayCtx: activeGatewayCtx });
                    }

                    if (isResponses && meta.status !== "error") {
                        await recordResponseTurnEvents({
                            supabase: adminClient,
                            projectId: activeGatewayCtx.projectId,
                            organizationId: activeGatewayCtx.organizationId,
                            responseId: meta.responseId ?? "",
                            previousResponseId: responsesBody?.previous_response_id,
                            model: meta.model,
                            toolsOffered: offeredToolNames,
                            toolCalls: meta.toolCalls ?? [],
                            toolResults: toolResultsIn(responsesBody?.input),
                            usage: {
                                promptTokens: meta.promptTokens,
                                completionTokens: meta.completionTokens,
                                totalTokens: meta.totalTokens,
                            },
                        });
                    }
                })().catch((err) => console.error("[Gateway] request logging failed:", err))
            );
        };

        const shared = {
            supabase: adminClient,
            gatewayCtx: activeGatewayCtx,
            model,
            messages: guardedMessages,
            inputText: inputPipeline.inputText,
            inputSecurity: inputPipeline.inputSecurity,
            tokenMap: inputPipeline.tokenMap,
            endUserId,
            endUserQuota,
            recordEndUserUsage: maybeRecordEndUserUsage,
            onCompletion: ({ fullText }: { fullText: string }) => {
                scheduleMemoryWriteback(fullText);
            },
            logSuccess,
            incrementUsage: (chargeUsd: number) => {
                // waitUntil, not bare void: the wallet debit + Tensor usage
                // record must survive serverless freeze after streaming ends.
                waitUntil(incrementUsage(activeGatewayCtx, chargeUsd));
            },
            agentId,
            shadowMode,
            createPendingAction: agentId
                ? (toolCall: ToolCallPayload) => createPendingAction(adminClient, agentId, toolCall)
                : undefined,
            createDispatchedAction: agentId
                ? (toolCall: ToolCallPayload) => {
                    void createDispatchedAction(adminClient, agentId, toolCall);
                }
                : undefined,
            performance,
            onPerformance: (metrics: GatewayPerformanceMetrics) => {
                waitUntil(updateApiGatewayRequestPerformance(
                    activeGatewayCtx.requestId,
                    metrics
                ));
                // One line per request with the whole timeline (ms from the handler starting).
                console.info("[GatewayTiming]", JSON.stringify({
                    requestId: activeGatewayCtx.requestId,
                    endpoint,
                    model,
                    stream: shouldStream,
                    edgeMs,
                    ...performance.breakdown(),
                    providerTtftMs: metrics.providerTtftMs,
                    totalMs: metrics.totalCompletionMs,
                }));
            },
            hedgeDelayMs,
            skipOutputGuard: fastLane,
            singleProviderAttempt: fastLane,
            securityEnabled: inputPipeline.securityEnabled,
        };

        performance.step("cache_and_routing");
        const execResult = isResponses
            ? await runV1ResponsesExecution({
                ...shared,
                tier: (activeGatewayCtx.tier || "free") as SubscriptionTier,
                body: {
                    ...responsesBody!,
                    tools: requestTools.length > 0 ? requestTools as ResponsesRequest["tools"] : undefined,
                    max_output_tokens: maxTokens,
                    // Instructions have already passed through the shared input
                    // pipeline and are present in `messages` above.
                    instructions: undefined,
                },
                frequencyPenalty: responsesBody!.frequency_penalty,
                presencePenalty: responsesBody!.presence_penalty,
            })
            : await runV1ProviderExecution({
                ...shared,
                temperature,
                maxTokens,
                frequencyPenalty: chatBody!.frequency_penalty ?? chatBody!.frequencyPenalty,
                presencePenalty: chatBody!.presence_penalty ?? chatBody!.presencePenalty,
                stream: shouldStream,
                includeUsage: chatBody!.stream_options?.include_usage === true,
                tools: chatBody!.tools,
                builtInTools: builtInAgentTools.length > 0 ? builtInAgentTools : undefined,
                toolChoice: chatBody!.tool_choice,
                reasoningEffort: parseReasoningEffort(chatBody!.reasoning_effort),
                ...(isCencori ? { wireFormat: "cencori" as const, enforceMaxTokens: true } : {}),
                timeoutMs: controls.timeoutMs,
                maxCostUsd: controls.maxCostUsd,
            });

        if (!execResult.ok) {
            if (isCencori) {
                const flat = legacyFailureBody(execResult.status, execResult.body);
                return respond(
                    NextResponse.json(flat, { status: execResult.status }),
                    String(flat.code ?? flat.error),
                    String(flat.message ?? "")
                );
            }
            return respond(
                NextResponse.json(execResult.body, { status: execResult.status }),
                "provider_execution_failed",
                (execResult.body as { error?: { message?: string } }).error?.message || "Provider execution failed"
            );
        }

        const safety = buildInputSafetyBlock(inputPipeline);
        const memoryField = memoryDirective
            ? {
                retrieved: retrievedMemories.map((m) => ({
                    id: m.id,
                    score: m.similarity,
                    content: m.content,
                })),
                // Extraction runs after the response flushes; confirm it with
                // GET /v1/memory/writes/:requestId using write_request_id.
                written: [],
                write_status: memoryDirective.write ? "pending" : "disabled",
                write_request_id: memoryDirective.write ? activeGatewayCtx.requestId : null,
            }
            : null;

        if (!shouldStream) {
            const responseJson = await execResult.response.json() as JsonBody;
            maybeCacheResponse(responseJson);
            maybeLogPromptUsage();

            if (memoryField) responseJson.memory = memoryField;
            if (knowledgeBaseIds.length > 0) {
                responseJson.knowledge = knowledgeResponseField(knowledgeBaseIds, knowledgeCitations);
            }
            // Safety classification: what the input guards verdicts, so a 200 whose model
            // "resisted on its own" is distinguishable from a request that was never scanned.
            // The Responses body keeps its published shape, so there the verdict rides in headers.
            if (!isResponses) responseJson.safety = safety;
            const response = NextResponse.json(responseJson);
            if (isCencori && cacheKey) {
                response.headers.set("X-Cencori-Cache", "MISS");
                response.headers.set("X-Cache", "MISS");
            }
            if (isResponses) {
                for (const [header, value] of Object.entries(safetyHeaders(safety))) {
                    response.headers.set(header, value);
                }
            }
            return respond(response);
        }

        maybeLogPromptUsage();
        for (const [header, value] of Object.entries(safetyHeaders(safety))) {
            execResult.response.headers.set(header, value);
        }
        if (knowledgeBaseIds.length > 0) {
            execResult.response.headers.set(KNOWLEDGE_CITATIONS_HEADER, knowledgeHeaderValue);
        }
        if (memoryDirective) {
            execResult.response.headers.set("X-Cencori-Memory-Retrieved", String(retrievedMemories.length));
            execResult.response.headers.set("X-Cencori-Memory-Write", memoryDirective.write ? "async" : "disabled");
            if (memoryDirective.write) {
                execResult.response.headers.set("X-Cencori-Memory-Write-Request", activeGatewayCtx.requestId);
            }
        }
        return respond(execResult.response);

    } catch (error: unknown) {
        console.error(`[Gateway] ${endpoint} error:`, error);
        const message = error instanceof Error ? error.message : "Internal server error";
        if (isCencori) {
            // The legacy door has always answered an unexpected failure as the provider error it maps to.
            const failure = mapProviderErrorToHttpResponse(error, undefined, undefined);
            return NextResponse.json({ error: failure.error, message: failure.message }, { status: failure.status });
        }
        // Outer failures (agent resolution, unexpected throws) must still write an
        // ai_requests row when there is a context to write it under.
        try {
            if (gatewayCtx) {
                void logGatewayRequest(gatewayCtx, {
                    endpoint,
                    model: "unknown",
                    provider: "cencori",
                    status: "error",
                    promptTokens: 0,
                    completionTokens: 0,
                    totalTokens: 0,
                    costUsd: 0,
                    providerCostUsd: 0,
                    cencoriChargeUsd: 0,
                    markupPercentage: 0,
                    errorMessage: message,
                    requestPayload: {},
                });
            }
        } catch {
            // Logging must never break the error response.
        }
        return respondError(500, message, "internal_error");
    }
}

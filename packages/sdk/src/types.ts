/**
 * Shared types for Cencori SDK
 */

export interface CencoriConfig {
    /**
     * Cencori API key (starts with 'csk_')
     */
    apiKey?: string;

    /**
     * Base URL for Cencori API
     * @default 'https://cencori.com'
     */
    baseUrl?: string;

    /**
     * Custom headers to include in requests
     */
    headers?: Record<string, string>;
}

export interface ChatMessage {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string | MessageContent[];
    /** Tool call ID when role is 'tool' */
    tool_call_id?: string;
    /** Tool calls made by the assistant */
    tool_calls?: ToolCall[];
}

/**
 * Multimodal message content part
 */
export type MessageContent =
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } }
    | { type: 'image'; image: string }; // base64 encoded image

/**
 * Tool/function definition for AI models
 */
export interface ToolDefinition {
    type: 'function';
    function: {
        name: string;
        description?: string;
        parameters?: Record<string, unknown>;
    };
}

/**
 * Tool call made by the model
 */
export interface ToolCall {
    id: string;
    type: 'function';
    function: {
        name: string;
        arguments: string;
    };
}

/**
 * Tool choice configuration
 */
export type ToolChoice =
    | 'auto'
    | 'none'
    | 'required'
    | { type: 'function'; function: { name: string } };

export interface ChatRequest {
    model: string;
    messages: ChatMessage[];
    temperature?: number;
    maxTokens?: number;
    stream?: boolean;
    /** Tool definitions for function calling */
    tools?: ToolDefinition[];
    /** How the model chooses to call tools */
    toolChoice?: ToolChoice;
    /**
     * Reference a named prompt from the Cencori Prompt Registry.
     * When provided, the gateway resolves the active version and
     * injects it as the system message — no need to hardcode prompts.
     * 
     * @example
     * prompt: { name: 'support-agent', variables: { tier: 'pro' } }
     */
    prompt?: {
        /** Prompt name or slug as shown in the dashboard */
        name: string;
        /** Template variables to interpolate (e.g. {{tier}} → 'pro') */
        variables?: Record<string, string>;
    };
    /**
     * Knowledge base ids (`kb_...`, up to 3) to ground the answer in. The
     * gateway searches them with the latest user message, adds the best
     * passages to the prompt, and the model cites them as `[1]`, `[2]`...
     * Requires a secret key; tenant-scoped bases are queried via Sessions.
     *
     * @example
     * knowledgeBases: ['kb_8f2c...']
     */
    knowledgeBases?: string[];
}

/** A passage the answer was grounded in. `n` matches the model's `[n]` marker. */
export interface KnowledgeCitation {
    n: number;
    chunkId: string;
    sourceId: string;
    /** Chunk position within its source. */
    ord: number | null;
    /** Page number, for paged sources like PDFs. */
    page: number | null;
    /** Similarity to the query, 0–1. */
    score: number;
}

export interface ChatResponse {
    id: string;
    model: string;
    content: string;
    /** Tool calls made by the model */
    toolCalls?: ToolCall[];
    /** Finish reason */
    finishReason?: 'stop' | 'length' | 'tool_calls' | 'content_filter';
    usage: {
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
    };
    /** Billed cost in USD, when the server reports it. */
    costUsd?: number;
    /** Actual serving provider, when the server reports it. */
    provider?: string;
    /** Request id for support correlation (X-Request-Id). */
    requestId?: string | null;
    /** Input-guard classification the gateway verdicts (absent when unscanned). */
    safety?: {
        scanned: boolean;
        input?: { safe: boolean; layer: string; riskScore: number; reasons: string[] };
    };
    /** Present when `knowledgeBases` was set: which passages were used. */
    knowledge?: {
        knowledgeBases: string[];
        citations: KnowledgeCitation[];
    };
}

/**
 * Structured output request with JSON schema
 */
export interface GenerateObjectRequest {
    model: string;
    /** Text prompt for the model */
    prompt?: string;
    /** Messages for chat-style input */
    messages?: ChatMessage[];
    /** JSON Schema for the expected output */
    schema: Record<string, unknown>;
    /** Schema name for the model */
    schemaName?: string;
    /** Schema description */
    schemaDescription?: string;
    temperature?: number;
    maxTokens?: number;
    /** Abort the HTTP request (not a server-side hosted run). */
    signal?: AbortSignal;
}

/**
 * Structured output response
 */
export interface GenerateObjectResponse<T = unknown> {
    object: T;
    usage: {
        promptTokens: number | null;
        completionTokens: number | null;
        totalTokens: number | null;
    };
    /** USD charged by Cencori, or null when the gateway did not report it. */
    costUsd: number | null;
    requestId: string | null;
}

export interface CompletionRequest {
    model: string;
    prompt: string;
    temperature?: number;
    maxTokens?: number;
}

export interface EmbeddingRequest {
    model: string;
    input: string | string[];
}

export interface EmbeddingResponse {
    model: string;
    embeddings: number[][];
    usage: {
        totalTokens: number;
    };
}

export type ModerationInputPart =
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string } };

export interface ModerationRequest {
    /** A string, up to 100 strings (one result each), or text/image parts (one result). */
    input: string | string[] | ModerationInputPart[];
    /** OpenAI model for the standard categories. Defaults to 'omni-moderation-latest'. */
    model?: string;
    /** Which layers to run. Default all three. ['rules'] alone is fastest and free. */
    layers?: Array<'rules' | 'openai' | 'llm'>;
    /** Flag thresholds per category (0–1); '*' sets the default. Default 0.5. */
    thresholds?: Record<string, number>;
    /** Score at which the recommended action becomes 'block'. Default 0.8. */
    blockThreshold?: number;
    /** When the paid model layer runs: 'auto' (unclear items and custom categories), 'always' or 'never'. */
    escalate?: 'auto' | 'always' | 'never';
    /** Model for the llm layer. Default 'deepseek-v4.1-flash'. */
    llmModel?: string;
    /** Your own categories, judged by the model and returned as 'custom/<name>'. */
    customCategories?: Array<{ name: string; description: string; threshold?: number }>;
    /** Terms that always block (category 'custom/blocklist'). */
    blocklist?: string[];
    /** Your own terms that look like scam words, removed before the rules run. */
    allowlist?: string[];
    /** Your brand and product names, to catch people posing as your staff. */
    brandNames?: string[];
    /** One or two sentences about your platform, given to the model layer. */
    context?: string;
    /**
     * Earlier messages in the same conversation, oldest first, so the model can
     * tell banter from a real ask. One array (or null) per input string, or a
     * flat array when the input is a single string.
     */
    previousMessages?: (string[] | null)[] | string[];
    /**
     * Strongest action a category may lead to. By default fraud/romance,
     * fraud/off_platform_contact, harassment, hate and custom categories only
     * go to review, because banter is common there.
     */
    categoryActions?: Record<string, 'review' | 'block'>;
}

export interface ModerationMatch {
    layer: 'rules' | 'openai' | 'llm';
    category: string;
    score: number;
    rule?: string;
    text?: string;
    /** The model's one-line reason, for llm matches. */
    reason?: string;
}

export interface ModerationResult {
    flagged: boolean;
    /** Recommended handling: allow, send to human review, or block. */
    action: 'allow' | 'review' | 'block';
    categories: Record<string, boolean>;
    categoryScores: Record<string, number>;
    flaggedCategories: string[];
    matches: ModerationMatch[];
    layersApplied: Array<'rules' | 'openai' | 'llm'>;
}

export interface ModerationResponse {
    id: string;
    model: string;
    /** True when any result is flagged. */
    flagged: boolean;
    results: ModerationResult[];
    layers: Partial<Record<'rules' | 'openai' | 'llm', 'ok' | 'skipped' | 'error'>>;
    usage: {
        llmItems: number;
        llmCachedItems: number;
        llmCalls: number;
        llmModel: string | null;
        /** What this request cost. Only the llm layer is billed. */
        costUsd: number;
    };
    errors?: string[];
}

/**
 * Image generation request
 */
export interface ImageGenerationRequest {
    /** Text prompt describing the image to generate */
    prompt: string;
    /** 
     * Model to use. Supported models:
     * - OpenAI: 'gpt-image-2', 'gpt-image-1.5', 'gpt-image-1', 'gpt-image-1-mini'
     * - Google: 'gemini-3-pro-image', 'imagen-3'
     * Default: 'gpt-image-1'
     */
    model?: string;
    /** Number of images to generate (default: 1) */
    n?: number;
    /** Image size (availability varies by model) */
    size?: '256x256' | '512x512' | '1024x1024' | '1024x1792' | '1792x1024' | '1536x1024' | '1024x1536';
    /** Image quality. 'standard' and 'hd' are read as 'medium' and 'high'. */
    quality?: 'low' | 'medium' | 'high' | 'standard' | 'hd';
    /** Not used by the current OpenAI image models. */
    style?: 'vivid' | 'natural';
    /** Response format */
    responseFormat?: 'url' | 'b64_json';
}

/**
 * Generated image
 */
export interface GeneratedImage {
    /** URL to the generated image (if responseFormat is 'url') */
    url?: string;
    /** Base64 encoded image (if responseFormat is 'b64_json') */
    b64Json?: string;
    /** Revised prompt used by the model */
    revisedPrompt?: string;
}

/**
 * Image generation response
 */
export interface ImageGenerationResponse {
    images: GeneratedImage[];
    model: string;
    provider: string;
}

// ── Responses API (OpenAI-compatible) ──

/**
 * A content part on a message or a tool result. Text and images both travel this way; a tool that
 * returns an image — an agent's `view_image`, say — answers with parts rather than a string.
 */
export type ResponseContentPart =
    | { type: 'input_text' | 'output_text' | 'text'; text: string }
    | {
        type: 'input_image' | 'image_url';
        /** An https URL or a `data:` URL carrying the image bytes. */
        image_url: string | { url: string; detail?: 'auto' | 'low' | 'high' };
    };

/**
 * A response input item for the Responses API.
 * Can be a message, function call, or function call output.
 */
export type ResponseInputItem =
    | { type: 'message'; role: 'user' | 'assistant' | 'system'; content: string | ResponseContentPart[] }
    | { type: 'function_call'; id: string; call_id: string; name: string; arguments: string; status?: string }
    | { type: 'function_call_output'; call_id: string; output: string | ResponseContentPart[] }
    | { type: 'file'; filename: string; content: string; mime_type?: string }
    | { type: 'reasoning'; summary?: Array<{ type: string; text?: string }> | string; content?: string; text?: string };

/**
 * Built-in tool types for the Responses API
 */
export type WebSearchTool = {
    type: 'web_search_preview';
    search_context_size?: 'low' | 'medium' | 'high';
    user_location?: { type: 'approximate'; country?: string; city?: string; region?: string };
};

export type FileSearchTool = {
    type: 'file_search';
    max_num_results?: number;
    filters?: Record<string, unknown>;
};

export type CodeInterpreterTool = {
    type: 'code_interpreter';
};

/**
 * A tool in the Responses API
 */
export type ResponsesTool =
    | WebSearchTool
    | FileSearchTool
    | CodeInterpreterTool
    | ToolDefinition;

/**
 * Request for the Responses API
 */
export interface ResponsesRequest {
    model: string;
    input: string | ResponseInputItem[];
    instructions?: string;
    tools?: ResponsesTool[];
    tool_choice?: 'auto' | 'none' | 'required' | { type: 'function'; name: string };
    temperature?: number;
    max_output_tokens?: number;
    top_p?: number;
    /** How long a reasoning model thinks before answering. Ignored by models that don't reason. */
    reasoning?: { effort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' };
    store?: boolean;
    metadata?: Record<string, string>;
    previous_response_id?: string;
    parallel_tool_calls?: boolean;
    truncation?: 'auto' | 'disabled';
    response_format?: {
        type: 'text' | 'json_object' | 'json_schema';
        json_schema?: { name: string; description?: string; schema: Record<string, unknown>; strict?: boolean };
    };
    include?: string[];
    stream?: boolean;
    user?: string;
    /** Per-request provider timeout in milliseconds (positive, capped server-side at 300000). */
    timeout_ms?: number;
    /** Per-request cost budget in USD (non-negative). Overruns surface as HTTP 402 `budget_exceeded`. */
    max_cost_usd?: number;
}

/**
 * A single output item from a Responses API response
 */
export type UrlCitation = {
    type: 'url_citation';
    start_index: number;
    end_index: number;
    url: string;
    title?: string;
};

export interface ResponsesOutputItem {
    id: string;
    type: 'message' | 'function_call' | 'web_search_call' | 'file_search_call' | 'code_interpreter_call' | 'reasoning';
    status?: 'completed' | 'failed' | 'in_progress';
    role?: 'assistant';
    content?: Array<{ type: 'output_text' | 'refusal'; text?: string; annotations?: UrlCitation[] }> | string;
    call_id?: string;
    name?: string;
    arguments?: string;
    /** Thinking trace: full text in both shapes so content- and summary-readers each hold it. */
    summary?: Array<{ type: string; text?: string }>;
    output?: Record<string, unknown>;
    error?: string;
}

/**
 * Response from the Responses API
 */
export interface ResponsesResponse {
    id: string;
    object: 'response';
    created: number;
    model: string;
    output: ResponsesOutputItem[];
    usage: {
        input_tokens: number;
        output_tokens: number;
        total_tokens: number;
    };
    status: 'completed' | 'failed' | 'in_progress';
    metadata?: Record<string, string>;
}

/**
 * Options for generic API requests
 */
export interface RequestOptions {
    method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: string;
    headers?: Record<string, string>;
}

// Placeholder types for future products
export interface ComputeRunOptions {
    input?: Record<string, unknown>;
    timeout?: number;
}

export interface WorkflowTriggerOptions {
    data?: Record<string, unknown>;
    async?: boolean;
}

export interface VectorSearchOptions {
    limit?: number;
    filter?: Record<string, unknown>;
}

/**
 * Options for generic API requests
 */
export interface RequestOptions {
    method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: string;
    headers?: Record<string, string>;
}

/**
 * AI Gateway - Chat, Completions, Embeddings, and Streaming
 * 
 * @example
 * const response = await cencori.ai.chat({
 *   model: 'gpt-4o',
 *   messages: [{ role: 'user', content: 'Hello!' }]
 * });
 */

import type {
    CencoriConfig,
    ChatRequest,
    ChatResponse,
    CompletionRequest,
    KnowledgeCitation,
    EmbeddingRequest,
    EmbeddingResponse,
    ModerationRequest,
    ModerationResponse,
    GenerateObjectRequest,
    GenerateObjectResponse,
    ImageGenerationRequest,
    ImageGenerationResponse,
    ResponsesRequest,
    ResponsesResponse,
    ToolCall,
} from '../types';
import { fetchWithRetry } from '../utils';
import { throwCencoriError } from '../errors';

// API Response types
interface WireKnowledgeCitation {
    n: number;
    chunk_id: string;
    source_id: string;
    ord?: number | null;
    page?: number | null;
    score: number;
}

function toKnowledgeCitations(raw: WireKnowledgeCitation[] | undefined): KnowledgeCitation[] {
    return (raw ?? []).map((c) => ({
        n: c.n,
        chunkId: c.chunk_id,
        sourceId: c.source_id,
        ord: c.ord ?? null,
        page: c.page ?? null,
        score: c.score,
    }));
}

/** Streaming responses carry citations in a header, before the first token. */
function citationsFromHeader(response: Response): KnowledgeCitation[] | undefined {
    const raw = response.headers.get('X-Cencori-Knowledge-Citations');
    if (!raw) return undefined;
    try {
        return toKnowledgeCitations(JSON.parse(raw) as WireKnowledgeCitation[]);
    } catch {
        return undefined;
    }
}

interface OpenAIChatResponse {
    knowledge?: { knowledge_bases: string[]; citations: WireKnowledgeCitation[] };
    id?: string;
    model?: string;
    cost_usd?: number;
    provider?: string;
    safety?: ChatResponse['safety'];
    content?: string;
    finish_reason?: string;
    toolCalls?: Array<{
        id: string;
        type: 'function';
        function: {
            name: string;
            arguments: string;
        };
    }>;
    tool_calls?: Array<{
        id: string;
        type: 'function';
        function: {
            name: string;
            arguments: string;
        };
    }>;
    choices?: Array<{
        message?: {
            content?: string;
            tool_calls?: Array<{
                id: string;
                type: 'function';
                function: {
                    name: string;
                    arguments: string;
                };
            }>;
        };
        finish_reason?: string;
    }>;
    usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
    };
}

interface OpenAIEmbeddingResponse {
    model: string;
    data?: Array<{
        embedding: number[];
    }>;
    usage?: {
        total_tokens?: number;
    };
}

/**
 * Stream chunk from chat stream
 */
export interface StreamChunk {
    delta: string;
    finish_reason?: 'stop' | 'length' | 'content_filter' | 'tool_calls' | 'error';
    /** Tool calls in progress during streaming */
    toolCalls?: ToolCall[];
    /** Error message if the stream encountered an error */
    error?: string;
    /**
     * On the first chunk only, when `knowledgeBases` was set: the passages
     * the answer is grounded in, so citations can render before the text.
     */
    citations?: KnowledgeCitation[];
}

export class AINamespace {
    private config: Required<CencoriConfig>;

    constructor(config: Required<CencoriConfig>) {
        this.config = config;
    }

    /**
     * Create a chat completion
     * 
     * @example
     * const response = await cencori.ai.chat({
     *   model: 'gpt-4o',
     *   messages: [{ role: 'user', content: 'Hello!' }]
     * });
     */
    async chat(request: ChatRequest): Promise<ChatResponse> {
        const response = await fetchWithRetry(`${this.config.baseUrl}/api/ai/chat`, {
            method: 'POST',
            headers: {
                'Cencori-Api-Key': this.config.apiKey,
                'Content-Type': 'application/json',
                ...this.config.headers,
            },
            body: JSON.stringify({
                model: request.model,
                messages: request.messages,
                temperature: request.temperature,
                maxTokens: request.maxTokens,
                stream: false,
                tools: request.tools,
                toolChoice: request.toolChoice,
                prompt: request.prompt,
                knowledgeBases: request.knowledgeBases,
            }),
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
            throwCencoriError(response, errorData as Parameters<typeof throwCencoriError>[1]);
        }

        const data = await response.json() as OpenAIChatResponse;

        const choice = data.choices?.[0];
        const rawToolCalls = data.toolCalls ?? data.tool_calls ?? choice?.message?.tool_calls;
        const toolCalls = rawToolCalls?.map(tc => ({
            id: tc.id,
            type: tc.type as 'function',
            function: {
                name: tc.function.name,
                arguments: tc.function.arguments,
            },
        }));

        return {
            id: data.id ?? `chatcmpl-${Date.now()}`,
            model: data.model ?? request.model,
            content: data.content ?? choice?.message?.content ?? '',
            toolCalls,
            finishReason: (data.finish_reason ?? choice?.finish_reason) as ChatResponse['finishReason'],
            usage: {
                promptTokens: data.usage?.prompt_tokens ?? 0,
                completionTokens: data.usage?.completion_tokens ?? 0,
                totalTokens: data.usage?.total_tokens ?? 0,
            },
            costUsd: data.cost_usd,
            provider: data.provider,
            requestId: response.headers.get('X-Request-Id'),
            safety: data.safety,
            ...(data.knowledge ? {
                knowledge: {
                    knowledgeBases: data.knowledge.knowledge_bases,
                    citations: toKnowledgeCitations(data.knowledge.citations),
                },
            } : {}),
        };
    }

    /**
     * Stream chat completions
     * Returns an async generator that yields chunks as they arrive
     * 
     * @example
     * for await (const chunk of cencori.ai.chatStream({ model: 'gpt-4o', messages })) {
     *   process.stdout.write(chunk.delta);
     * }
     */
    async *chatStream(request: ChatRequest): AsyncGenerator<StreamChunk, void, unknown> {
        const response = await fetchWithRetry(`${this.config.baseUrl}/api/ai/chat`, {
            method: 'POST',
            headers: {
                'Cencori-Api-Key': this.config.apiKey,
                'Content-Type': 'application/json',
                ...this.config.headers,
            },
            body: JSON.stringify({
                model: request.model,
                messages: request.messages,
                temperature: request.temperature,
                maxTokens: request.maxTokens,
                stream: true,
                tools: request.tools,
                toolChoice: request.toolChoice,
                prompt: request.prompt,
                knowledgeBases: request.knowledgeBases,
            }),
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
            throwCencoriError(response, errorData as Parameters<typeof throwCencoriError>[1]);
        }

        if (!response.body) {
            throw new Error('Response body is null');
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let citations = citationsFromHeader(response);

        try {
            while (true) {
                const { done, value } = await reader.read();

                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');

                // Keep the last incomplete line in the buffer
                buffer = lines.pop() || '';

                for (const line of lines) {
                    if (line.trim() === '') continue;
                    if (!line.startsWith('data: ')) continue;

                    const data = line.slice(6); // Remove 'data: ' prefix

                    if (data === '[DONE]') {
                        return;
                    }

                    try {
                        const chunk = JSON.parse(data) as StreamChunk;
                        if (citations) {
                            chunk.citations = citations;
                            citations = undefined;
                        }
                        yield chunk;
                    } catch {
                        // Skip malformed JSON
                    }
                }
            }
        } finally {
            reader.releaseLock();
        }
    }

    /**
     * Create a text completion
     * 
     * @example
     * const response = await cencori.ai.completions({
     *   model: 'gpt-4o',
     *   prompt: 'Write a haiku about coding'
     * });
     */
    async completions(request: CompletionRequest): Promise<ChatResponse> {
        // Convert to chat format internally
        return this.chat({
            model: request.model,
            messages: [{ role: 'user', content: request.prompt }],
            temperature: request.temperature,
            maxTokens: request.maxTokens,
        });
    }

    /**
     * Create embeddings
     * 
     * @example
     * const response = await cencori.ai.embeddings({
     *   model: 'text-embedding-3-small',
     *   input: 'Hello world'
     * });
     */
    async embeddings(request: EmbeddingRequest): Promise<EmbeddingResponse> {
        const response = await fetchWithRetry(`${this.config.baseUrl}/api/ai/embeddings`, {
            method: 'POST',
            headers: {
                'Cencori-Api-Key': this.config.apiKey,
                'Content-Type': 'application/json',
                ...this.config.headers,
            },
            body: JSON.stringify({
                model: request.model,
                input: request.input,
            }),
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
            throwCencoriError(response, errorData as Parameters<typeof throwCencoriError>[1]);
        }

        const data = await response.json() as OpenAIEmbeddingResponse;

        return {
            model: data.model,
            embeddings: data.data?.map((d) => d.embedding) ?? [],
            usage: {
                totalTokens: data.usage?.total_tokens ?? 0,
            },
        };
    }

    /**
     * Check text or images for safety, fraud and scam signals.
     * Covers OpenAI's moderation categories plus fraud/* (phishing, advance-fee,
     * investment, giveaway, impersonation, real-money trading, off-platform
     * payment and contact), cheating/exploit, hate/ethnic and child_safety/grooming,
     * and any custom categories you describe. Only unclear items reach the paid
     * model layer.
     *
     * @example
     * const { results } = await cencori.ai.moderation({ input: 'Send 5k to my opay and get 50k back' });
     * if (results[0].action === 'block') rejectMessage();
     */
    async moderation(request: ModerationRequest): Promise<ModerationResponse> {
        const response = await fetchWithRetry(`${this.config.baseUrl}/api/ai/moderation`, {
            method: 'POST',
            headers: {
                'Cencori-Api-Key': this.config.apiKey,
                'Content-Type': 'application/json',
                ...this.config.headers,
            },
            body: JSON.stringify({
                input: request.input,
                model: request.model,
                layers: request.layers,
                thresholds: request.thresholds,
                block_threshold: request.blockThreshold,
                escalate: request.escalate,
                llm_model: request.llmModel,
                custom_categories: request.customCategories,
                blocklist: request.blocklist,
                allowlist: request.allowlist,
                brand_names: request.brandNames,
                context: request.context,
                previous_messages: request.previousMessages,
                category_actions: request.categoryActions,
            }),
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
            throwCencoriError(response, errorData as Parameters<typeof throwCencoriError>[1]);
        }

        const data = await response.json() as {
            id: string;
            model: string;
            layers: ModerationResponse['layers'];
            usage?: { llm_items: number; llm_cached_items: number; llm_calls: number; llm_model: string | null; cost_usd: number };
            errors?: string[];
            results: Array<{
                flagged: boolean;
                action: 'allow' | 'review' | 'block';
                categories: Record<string, boolean>;
                category_scores: Record<string, number>;
                flagged_categories: string[];
                matches: ModerationResponse['results'][number]['matches'];
                layers_applied?: ModerationResponse['results'][number]['layersApplied'];
            }>;
        };

        const results = data.results.map((r) => ({
            flagged: r.flagged,
            action: r.action,
            categories: r.categories,
            categoryScores: r.category_scores,
            flaggedCategories: r.flagged_categories,
            matches: r.matches,
            layersApplied: r.layers_applied ?? [],
        }));
        return {
            id: data.id,
            model: data.model,
            flagged: results.some((r) => r.flagged),
            results,
            layers: data.layers,
            usage: {
                llmItems: data.usage?.llm_items ?? 0,
                llmCachedItems: data.usage?.llm_cached_items ?? 0,
                llmCalls: data.usage?.llm_calls ?? 0,
                llmModel: data.usage?.llm_model ?? null,
                costUsd: data.usage?.cost_usd ?? 0,
            },
            ...(data.errors ? { errors: data.errors } : {}),
        };
    }

    /**
     * Generate structured output with JSON schema
     * 
     * @example
     * const response = await cencori.ai.generateObject({
     *   model: 'gpt-4o',
     *   prompt: 'Generate a user profile',
     *   schema: {
     *     type: 'object',
     *     properties: {
     *       name: { type: 'string' },
     *       age: { type: 'number' }
     *     },
     *     required: ['name', 'age']
     *   }
     * });
     * console.log(response.object); // { name: 'John', age: 30 }
     */
    async generateObject<T = unknown>(request: GenerateObjectRequest): Promise<GenerateObjectResponse<T>> {
        // Build messages from prompt or use provided messages
        const messages = request.messages ?? [
            { role: 'user' as const, content: request.prompt ?? '' }
        ];

        // Use function calling to enforce JSON schema
        const response = await fetchWithRetry(`${this.config.baseUrl}/api/ai/chat`, {
            method: 'POST',
            signal: request.signal,
            headers: {
                'Cencori-Api-Key': this.config.apiKey,
                'Content-Type': 'application/json',
                ...this.config.headers,
            },
            body: JSON.stringify({
                model: request.model,
                messages,
                temperature: request.temperature,
                maxTokens: request.maxTokens,
                stream: false,
                tools: [{
                    type: 'function',
                    function: {
                        name: request.schemaName ?? 'generate_object',
                        description: request.schemaDescription ?? 'Generate a structured object matching the schema',
                        parameters: request.schema,
                    },
                }],
                toolChoice: {
                    type: 'function',
                    function: { name: request.schemaName ?? 'generate_object' },
                },
            }),
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
            throwCencoriError(response, errorData as Parameters<typeof throwCencoriError>[1]);
        }

        const data = await response.json() as OpenAIChatResponse;
        const toolCall = data.toolCalls?.[0] ?? data.tool_calls?.[0] ?? data.choices?.[0]?.message?.tool_calls?.[0];

        if (!toolCall) {
            throw new Error('Model did not return structured output');
        }

        let parsedObject: T;
        try {
            parsedObject = JSON.parse(toolCall.function.arguments) as T;
        } catch {
            throw new Error('Failed to parse structured output as JSON');
        }

        return {
            object: parsedObject,
            usage: {
                promptTokens: data.usage?.prompt_tokens ?? null,
                completionTokens: data.usage?.completion_tokens ?? null,
                totalTokens: data.usage?.total_tokens ?? null,
            },
            costUsd: data.cost_usd ?? null,
            requestId: response.headers.get('X-Request-Id'),
        };
    }

    /**
     * Generate images from a text prompt
     * 
     * @example
     * const response = await cencori.ai.generateImage({
     *   prompt: 'A futuristic city at sunset',
     *   model: 'gpt-image-2',
     *   size: '1024x1024'
     * });
     * console.log(response.images[0].b64Json);
     */
    async generateImage(request: ImageGenerationRequest): Promise<ImageGenerationResponse> {
        const response = await fetchWithRetry(`${this.config.baseUrl}/api/ai/images/generate`, {
            method: 'POST',
            headers: {
                'Cencori-Api-Key': this.config.apiKey,
                'Content-Type': 'application/json',
                ...this.config.headers,
            },
            body: JSON.stringify({
                prompt: request.prompt,
                model: request.model ?? 'gpt-image-2',
                n: request.n,
                size: request.size,
                quality: request.quality,
                style: request.style,
                responseFormat: request.responseFormat,
            }),
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
            throwCencoriError(response, errorData as Parameters<typeof throwCencoriError>[1]);
        }

        const data = await response.json() as {
            images: Array<{ url?: string; b64_json?: string; revisedPrompt?: string }>;
            model: string;
            provider: string;
        };

        return {
            images: data.images.map(img => ({
                url: img.url,
                b64Json: img.b64_json,
                revisedPrompt: img.revisedPrompt,
            })),
            model: data.model,
            provider: data.provider,
        };
    }

    /**
     * @deprecated `/api/ai/rag` is not available on the hosted gateway. Use
     * knowledge bases instead: `cencori.ai.chat({ model, messages,
     * knowledgeBases: ['kb_...'] })` returns the answer with citations.
     *
     * RAG (Retrieval-Augmented Generation) - Chat with automatic memory context
     * 
     * Searches your memory namespace for relevant context and includes it
     * in the prompt automatically. Returns the AI response along with sources.
     * 
     * @example
     * const response = await cencori.ai.rag({
     *   model: 'gpt-4o',
     *   messages: [{ role: 'user', content: 'What are our company policies?' }],
     *   namespace: 'company-docs',
     *   limit: 5, // number of memories to retrieve
     * });
     * console.log(response.message.content);
     * console.log(response.sources); // retrieved context
     */
    async rag(request: RagRequest): Promise<RagResponse> {
        const response = await fetchWithRetry(`${this.config.baseUrl}/api/ai/rag`, {
            method: 'POST',
            headers: {
                'Cencori-Api-Key': this.config.apiKey,
                'Content-Type': 'application/json',
                ...this.config.headers,
            },
            body: JSON.stringify({
                model: request.model,
                messages: request.messages,
                namespace: request.namespace,
                temperature: request.temperature,
                maxTokens: request.maxTokens,
                limit: request.limit ?? 5,
                threshold: request.threshold ?? 0.5,
                include_sources: request.includeSources ?? true,
                stream: false,
            }),
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
            throwCencoriError(response, errorData as Parameters<typeof throwCencoriError>[1]);
        }

        const data = await response.json() as RagApiResponse;

        return {
            message: {
                role: 'assistant',
                content: data.message.content,
            },
            model: data.model,
            provider: data.provider,
            usage: {
                promptTokens: data.usage.prompt_tokens,
                completionTokens: data.usage.completion_tokens,
                totalTokens: data.usage.total_tokens,
            },
            sources: data.sources?.map(s => ({
                content: s.content,
                metadata: s.metadata,
                similarity: s.similarity,
            })),
            latencyMs: data.latency_ms,
        };
    }

    /**
     * Send a request to the OpenAI-compatible Responses API.
     * Supports built-in tools: web_search_preview, file_search, code_interpreter.
     *
     * @example
     * const response = await cencori.ai.responses({
     *   model: 'gpt-4o',
     *   input: 'What is the weather in San Francisco?',
     *   tools: [{ type: 'web_search_preview' }]
     * });
     * console.log(response.output[0].content?.[0]?.text);
     */
    async responses(request: ResponsesRequest): Promise<ResponsesResponse> {
        const response = await fetchWithRetry(`${this.config.baseUrl}/v1/responses`, {
            method: 'POST',
            headers: {
                'Cencori-Api-Key': this.config.apiKey,
                'Content-Type': 'application/json',
                ...this.config.headers,
            },
            body: JSON.stringify({
                model: request.model,
                input: request.input,
                instructions: request.instructions,
                tools: request.tools,
                tool_choice: request.tool_choice,
                temperature: request.temperature,
                max_output_tokens: request.max_output_tokens,
                top_p: request.top_p,
                store: request.store,
                metadata: request.metadata,
                previous_response_id: request.previous_response_id,
                parallel_tool_calls: request.parallel_tool_calls,
                truncation: request.truncation,
                response_format: request.response_format,
                include: request.include,
                stream: false,
                user: request.user,
                timeout_ms: request.timeout_ms,
                max_cost_usd: request.max_cost_usd,
            }),
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
            throwCencoriError(response, errorData as Parameters<typeof throwCencoriError>[1]);
        }

        return response.json() as Promise<ResponsesResponse>;
    }

    /**
     * Stream responses from the Responses API via SSE.
     * Yields parsed events as they arrive.
     *
     * @example
     * for await (const event of cencori.ai.responsesStream({
     *   model: 'gpt-4o',
     *   input: 'Tell me about AI',
     * })) {
     *   if (event.type === 'response.output_text.delta') {
     *     process.stdout.write(event.data.delta);
     *   }
     * }
     */
    async *responsesStream(request: ResponsesRequest): AsyncGenerator<{ type: string; data: Record<string, unknown> }, void, unknown> {
        const response = await fetchWithRetry(`${this.config.baseUrl}/v1/responses`, {
            method: 'POST',
            headers: {
                'Cencori-Api-Key': this.config.apiKey,
                'Content-Type': 'application/json',
                ...this.config.headers,
            },
            body: JSON.stringify({
                model: request.model,
                input: request.input,
                instructions: request.instructions,
                tools: request.tools,
                tool_choice: request.tool_choice,
                temperature: request.temperature,
                max_output_tokens: request.max_output_tokens,
                top_p: request.top_p,
                store: request.store,
                metadata: request.metadata,
                previous_response_id: request.previous_response_id,
                parallel_tool_calls: request.parallel_tool_calls,
                truncation: request.truncation,
                response_format: request.response_format,
                include: request.include,
                stream: true,
                user: request.user,
                timeout_ms: request.timeout_ms,
                max_cost_usd: request.max_cost_usd,
            }),
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
            throwCencoriError(response, errorData as Parameters<typeof throwCencoriError>[1]);
        }

        if (!response.body) {
            throw new Error('Response body is null');
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let eventType = '';

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';

                for (const line of lines) {
                    if (line.trim() === '') {
                        eventType = '';
                        continue;
                    }
                    if (line.startsWith('event: ')) {
                        eventType = line.slice(7).trim();
                        continue;
                    }
                    if (line.startsWith('data: ')) {
                        const data = line.slice(6).trim();
                        if (!data) continue;
                        try {
                            const parsed = JSON.parse(data) as Record<string, unknown>;
                            yield { type: eventType || 'message', data: parsed };
                        } catch {
                            // skip malformed JSON
                        }
                        eventType = '';
                    }
                }
            }
        } finally {
            reader.releaseLock();
        }
    }

    /**
     * @deprecated `/api/ai/rag` is not available on the hosted gateway. Use
     * `cencori.ai.chatStream({ ..., knowledgeBases: ['kb_...'] })`; the first
     * chunk carries `citations`.
     *
     * Stream RAG responses with automatic memory context
     * 
     * @example
     * for await (const chunk of cencori.ai.ragStream({ model: 'gpt-4o', messages, namespace: 'docs' })) {
     *   if (chunk.type === 'sources') console.log('Sources:', chunk.sources);
     *   if (chunk.type === 'content') process.stdout.write(chunk.delta);
     * }
     */
    async *ragStream(request: RagRequest): AsyncGenerator<RagStreamChunk, void, unknown> {
        const response = await fetchWithRetry(`${this.config.baseUrl}/api/ai/rag`, {
            method: 'POST',
            headers: {
                'Cencori-Api-Key': this.config.apiKey,
                'Content-Type': 'application/json',
                ...this.config.headers,
            },
            body: JSON.stringify({
                model: request.model,
                messages: request.messages,
                namespace: request.namespace,
                temperature: request.temperature,
                maxTokens: request.maxTokens,
                limit: request.limit ?? 5,
                threshold: request.threshold ?? 0.5,
                include_sources: request.includeSources ?? true,
                stream: true,
            }),
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
            throwCencoriError(response, errorData as Parameters<typeof throwCencoriError>[1]);
        }

        if (!response.body) {
            throw new Error('Response body is null');
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        try {
            while (true) {
                const { done, value } = await reader.read();

                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';

                for (const line of lines) {
                    if (line.trim() === '') continue;
                    if (!line.startsWith('data: ')) continue;

                    const data = line.slice(6);

                    if (data === '[DONE]') {
                        return;
                    }

                    try {
                        const chunk = JSON.parse(data) as RagStreamChunk;
                        yield chunk;
                    } catch {
                        // Skip malformed JSON
                    }
                }
            }
        } finally {
            reader.releaseLock();
        }
    }
}

// RAG Types
export interface RagRequest {
    model: string;
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    namespace: string;
    temperature?: number;
    maxTokens?: number;
    limit?: number;
    threshold?: number;
    includeSources?: boolean;
}

export interface RagResponse {
    message: { role: string; content: string };
    model: string;
    provider: string;
    usage: {
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
    };
    sources?: Array<{
        content: string;
        metadata: Record<string, unknown>;
        similarity: number;
    }>;
    latencyMs: number;
}

export interface RagStreamChunk {
    type: 'sources' | 'content';
    delta?: string;
    finish_reason?: string;
    sources?: Array<{
        content: string;
        metadata: Record<string, unknown>;
        similarity: number;
    }>;
}

interface RagApiResponse {
    message: { role: string; content: string };
    model: string;
    provider: string;
    usage: {
        prompt_tokens: number;
        completion_tokens: number;
        total_tokens: number;
    };
    sources?: Array<{
        content: string;
        metadata: Record<string, unknown>;
        similarity: number;
    }>;
    latency_ms: number;
}

import type { AttrValue, Attributes, OtlpSpan } from '@/lib/traces/otlp';

/**
 * What a span says about AI: what kind of step it is, which model and provider, the tokens, who
 * it was for, and what went in and came out.
 *
 * Each instrumentation library spells these differently, so this reads all the ones in use:
 *   OpenTelemetry GenAI   gen_ai.*                       (the standard; Pydantic AI, OpenAI Agents, ...)
 *   OpenLLMetry           gen_ai.prompt.N.*, traceloop.* (Traceloop's instrumentations)
 *   OpenInference         openinference.*, llm.*, input.value / output.value (Arize; LangChain, LlamaIndex)
 *   Vercel AI SDK         ai.*                           (experimental_telemetry)
 * The first that is present wins, in the order the standard ones come first.
 */

export type SpanType = 'llm' | 'embedding' | 'tool' | 'agent' | 'chain' | 'retriever' | 'reranker' | 'guardrail' | 'other';

export interface GenAiFields {
    spanType: SpanType;
    model: string | null;
    /** As Cencori's price list names it (openai, anthropic, google, ...), when we know it. */
    provider: string | null;
    inputTokens: number | null;
    outputTokens: number | null;
    endUserId: string | null;
    sessionId: string | null;
    agentName: string | null;
    toolName: string | null;
    /** Text, or JSON text of messages. */
    input: string | null;
    output: string | null;
}

const MAX_CONTENT = 64 * 1024;

const OPENINFERENCE_KINDS: Record<string, SpanType> = {
    LLM: 'llm', EMBEDDING: 'embedding', TOOL: 'tool', AGENT: 'agent', CHAIN: 'chain',
    RETRIEVER: 'retriever', RERANKER: 'reranker', GUARDRAIL: 'guardrail', EVALUATOR: 'other',
};
const TRACELOOP_KINDS: Record<string, SpanType> = { workflow: 'chain', task: 'chain', agent: 'agent', tool: 'tool' };
const GENAI_OPERATIONS: Record<string, SpanType> = {
    chat: 'llm', text_completion: 'llm', generate_content: 'llm', completion: 'llm',
    embeddings: 'embedding', execute_tool: 'tool', invoke_agent: 'agent', create_agent: 'agent',
};

/** Provider names as instrumentations send them, onto the ones in model_pricing. */
const PROVIDERS: Record<string, string> = {
    openai: 'openai', 'azure.ai.openai': 'openai', 'az.ai.openai': 'openai', azure_openai: 'openai',
    anthropic: 'anthropic',
    google: 'google', gemini: 'google', 'gcp.gemini': 'google', 'gcp.vertex_ai': 'google', 'gcp.gen_ai': 'google',
    vertex_ai: 'google', vertexai: 'google', google_genai: 'google', 'google.generative-ai': 'google', 'google.vertex': 'google',
    mistral: 'mistral', mistral_ai: 'mistral', mistralai: 'mistral',
    groq: 'groq', xai: 'xai', x_ai: 'xai', deepseek: 'deepseek', cohere: 'cohere',
    openrouter: 'openrouter', together: 'together', together_ai: 'together', perplexity: 'perplexity',
};

function str(attrs: Attributes, ...keys: string[]): string | null {
    for (const key of keys) {
        const v = attrs[key];
        if (typeof v === 'string' && v.trim()) return v.trim();
        if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    }
    return null;
}

function num(attrs: Attributes, ...keys: string[]): number | null {
    for (const key of keys) {
        const v = attrs[key];
        const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
        if (Number.isFinite(n) && n >= 0) return Math.round(n);
    }
    return null;
}

function clip(text: string | null): string | null {
    if (text === null) return null;
    return text.length > MAX_CONTENT ? `${text.slice(0, MAX_CONTENT)}…` : text;
}

function asText(value: AttrValue | undefined): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value === 'string') return value;
    return JSON.stringify(value);
}

/**
 * Indexed message attributes (gen_ai.prompt.0.role, llm.input_messages.0.message.content, ...)
 * gathered into a JSON array of { role, content }, in index order.
 */
function indexedMessages(attrs: Attributes, prefix: string, roleKey: string, contentKey: string): string | null {
    type Entry = { role?: string; content?: string; parts: Map<number, string>; tools: Map<number, { name?: string; arguments?: string }> };
    const messages = new Map<number, Entry>();
    const pattern = new RegExp(`^${prefix.replace(/\./g, '\\.')}\\.(\\d+)\\.(.+)$`);
    for (const [key, value] of Object.entries(attrs)) {
        const m = pattern.exec(key);
        if (!m) continue;
        const i = Number(m[1]);
        const entry: Entry = messages.get(i) ?? { parts: new Map(), tools: new Map() };
        const rest = m[2];
        if (rest === roleKey && typeof value === 'string') entry.role = value;
        else if (rest === contentKey) entry.content = asText(value) ?? undefined;
        else {
            // OpenInference splits content into parts: message.contents.N.message_content.text
            const part = /^(?:message\.)?contents\.(\d+)\.message_content\.text$/.exec(rest);
            // Tool calls: message.tool_calls.N.tool_call.function.name (OpenInference), tool_calls.N.name (OpenLLMetry)
            const tool = /^(?:message\.)?tool_calls\.(\d+)\.(?:tool_call\.function\.)?(name|arguments)$/.exec(rest);
            if (part && typeof value === 'string') entry.parts.set(Number(part[1]), value);
            else if (tool) {
                const call = entry.tools.get(Number(tool[1])) ?? {};
                call[tool[2] as 'name' | 'arguments'] = asText(value) ?? undefined;
                entry.tools.set(Number(tool[1]), call);
            }
        }
        messages.set(i, entry);
    }
    const sorted = <T,>(map: Map<number, T>) => [...map.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
    const list = sorted(messages)
        .map((e) => ({
            ...(e.role ? { role: e.role } : {}),
            ...(e.content !== undefined ? { content: e.content } : e.parts.size ? { content: sorted(e.parts).join('') } : {}),
            ...(e.tools.size ? { tool_calls: sorted(e.tools) } : {}),
        }))
        .filter((m) => 'content' in m || 'tool_calls' in m);
    return list.length ? JSON.stringify(list) : null;
}

/** Older GenAI semconv put content in events (gen_ai.user.message, gen_ai.choice, ...). */
function eventMessages(span: OtlpSpan, output: boolean): string | null {
    const list = span.events
        .filter((e) => output ? e.name === 'gen_ai.choice' : /^gen_ai\.(system|user|assistant|tool)\.message$/.test(e.name))
        .map((e) => {
            const role = output ? 'assistant' : e.name.split('.')[1];
            const raw = e.attributes['gen_ai.event.content'] ?? e.attributes.content ?? e.attributes.message;
            let content: unknown = raw;
            if (typeof raw === 'string') {
                try { content = JSON.parse(raw); } catch { /* plain text */ }
            }
            return { role, content };
        });
    return list.length ? JSON.stringify(list) : null;
}

function spanType(span: OtlpSpan): SpanType {
    const a = span.attributes;
    const oi = str(a, 'openinference.span.kind');
    if (oi && OPENINFERENCE_KINDS[oi.toUpperCase()]) return OPENINFERENCE_KINDS[oi.toUpperCase()];
    const op = str(a, 'gen_ai.operation.name');
    if (op && GENAI_OPERATIONS[op]) return GENAI_OPERATIONS[op];
    const aiOp = str(a, 'ai.operationId');
    if (aiOp) {
        if (/\.do(Generate|Stream)$/.test(aiOp)) return 'llm';
        if (/\.doEmbed$/.test(aiOp)) return 'embedding';
        if (aiOp === 'ai.toolCall') return 'tool';
        return 'chain';
    }
    const tl = str(a, 'traceloop.span.kind');
    if (tl && TRACELOOP_KINDS[tl]) return TRACELOOP_KINDS[tl];
    if (str(a, 'gen_ai.request.model', 'gen_ai.response.model', 'llm.model_name', 'llm.request.model')) return 'llm';
    return 'other';
}

export function normalizeProvider(raw: string | null): string | null {
    if (!raw) return null;
    const value = raw.trim().toLowerCase();
    return PROVIDERS[value] ?? PROVIDERS[value.split('.')[0]] ?? value.split('.')[0] ?? null;
}

export function extractGenAi(span: OtlpSpan): GenAiFields {
    const a = span.attributes;
    const type = spanType(span);
    const counts = type === 'llm' || type === 'embedding';

    const model = str(a, 'gen_ai.response.model', 'gen_ai.request.model', 'llm.model_name', 'llm.response.model', 'llm.request.model', 'ai.response.model', 'ai.model.id');
    const provider = normalizeProvider(str(a, 'gen_ai.provider.name', 'gen_ai.system', 'llm.provider', 'llm.system', 'ai.model.provider'));

    const input = str(a, 'gen_ai.input.messages')
        ?? indexedMessages(a, 'gen_ai.prompt', 'role', 'content')
        ?? indexedMessages(a, 'llm.input_messages', 'message.role', 'message.content')
        ?? str(a, 'ai.prompt.messages', 'ai.prompt', 'ai.toolCall.args', 'ai.toolCall.input', 'gen_ai.tool.call.arguments', 'input.value', 'traceloop.entity.input')
        ?? eventMessages(span, false);
    const output = str(a, 'gen_ai.output.messages')
        ?? indexedMessages(a, 'gen_ai.completion', 'role', 'content')
        ?? indexedMessages(a, 'llm.output_messages', 'message.role', 'message.content')
        ?? str(a, 'ai.response.text', 'ai.response.object', 'ai.toolCall.result', 'ai.toolCall.output', 'ai.response.toolCalls', 'gen_ai.tool.call.result', 'output.value', 'traceloop.entity.output')
        ?? eventMessages(span, true);

    const entity = str(a, 'traceloop.entity.name');
    return {
        spanType: type,
        model,
        provider,
        inputTokens: counts ? num(a, 'gen_ai.usage.input_tokens', 'gen_ai.usage.prompt_tokens', 'llm.token_count.prompt', 'llm.usage.prompt_tokens', 'ai.usage.inputTokens', 'ai.usage.promptTokens') : null,
        outputTokens: counts ? num(a, 'gen_ai.usage.output_tokens', 'gen_ai.usage.completion_tokens', 'llm.token_count.completion', 'llm.usage.completion_tokens', 'ai.usage.outputTokens', 'ai.usage.completionTokens') : null,
        endUserId: str(a, 'user.id', 'enduser.id', 'traceloop.association.properties.user_id', 'ai.telemetry.metadata.userId', 'ai.telemetry.metadata.user_id', 'langfuse.user.id', 'cencori.user_id'),
        sessionId: str(a, 'session.id', 'gen_ai.conversation.id', 'traceloop.association.properties.session_id', 'ai.telemetry.metadata.sessionId', 'ai.telemetry.metadata.session_id', 'langfuse.session.id', 'cencori.session_id'),
        agentName: str(a, 'gen_ai.agent.name', 'agent.name') ?? (type === 'agent' ? entity ?? span.name : null),
        toolName: str(a, 'gen_ai.tool.name', 'tool.name', 'ai.toolCall.name') ?? (type === 'tool' ? entity ?? span.name : null),
        input: clip(input),
        output: clip(output),
    };
}

/** Attributes that hold message content: kept in input/output, not again in attributes. */
const CONTENT_KEY = /^(gen_ai\.(prompt|completion)\.\d+\.|gen_ai\.(input|output)\.messages$|llm\.(input|output)_messages\.|input\.value$|output\.value$|ai\.prompt|ai\.response\.(text|object|toolCalls)$|traceloop\.entity\.(input|output)$|ai\.toolCall\.(args|input|result|output)$)/;
const MAX_ATTRIBUTE_STRING = 4096;
const MAX_ATTRIBUTES = 200;

/** A span's attributes for storage: content keys out, long strings cut, bounded in count. */
export function storedAttributes(attrs: Attributes): Attributes {
    const out: Attributes = {};
    let count = 0;
    for (const [key, value] of Object.entries(attrs)) {
        if (CONTENT_KEY.test(key)) continue;
        if (++count > MAX_ATTRIBUTES) break;
        if (typeof value === 'string') {
            out[key] = value.length > MAX_ATTRIBUTE_STRING ? `${value.slice(0, MAX_ATTRIBUTE_STRING)}…` : value;
        } else if (value !== null && typeof value === 'object') {
            const json = JSON.stringify(value);
            out[key] = json.length > MAX_ATTRIBUTE_STRING ? `${json.slice(0, MAX_ATTRIBUTE_STRING)}…` : value;
        } else {
            out[key] = value;
        }
    }
    return out;
}

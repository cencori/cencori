import type { ToolCall, UnifiedFilePart, UnifiedImagePart, UnifiedMessage } from '@/lib/providers/base';

/**
 * Reads a chat message's `content` the way OpenAI does, so a request that works against OpenAI
 * works through Cencori unchanged.
 *
 * `content` is a string or a list of parts. Text parts join into the message's text; images and
 * PDFs are kept beside it and sent to the provider in its own native shape (lib/providers/utils.ts),
 * through the same pipeline as any other turn: roles, system prompts, history, tools and streaming
 * all behave as they do for text.
 *
 * Accepted parts, OpenAI's shapes first, then the Responses API's and Anthropic's:
 *   { type: 'text', text }                                  { type: 'input_text', text }
 *   { type: 'image_url', image_url: { url, detail? } }      { type: 'input_image', image_url, detail? }
 *   { type: 'file', file: { filename, file_data } }         { type: 'input_file', filename, file_data }
 *   { type: 'image', source: { type: 'base64' | 'url', ... } }
 *   { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
 *
 * A text file sent as a file part is inlined as text; an image sent as one is an image.
 */

export interface ParsedChatContent {
    text: string;
    images: UnifiedImagePart[];
    files: UnifiedFilePart[];
}

export class ChatContentError extends Error {
    constructor(readonly code: string, message: string) {
        super(message);
        this.name = 'ChatContentError';
    }
}

/** OpenAI's own per-file ceiling for PDFs in chat. */
export const MAX_CHAT_FILE_BYTES = 50 * 1024 * 1024;

const TEXT_MIME = /^(text\/|application\/(json|xml|csv|x-yaml|yaml|x-ndjson|javascript|typescript))/;
const TEXT_EXTENSION = /\.(txt|md|markdown|csv|tsv|json|ndjson|xml|ya?ml|log|html?)$/i;

type Part = Record<string, unknown>;

function detailOf(value: unknown): UnifiedImagePart['detail'] | undefined {
    return value === 'auto' || value === 'low' || value === 'high' ? value : undefined;
}

function image(url: string, detail?: unknown): UnifiedImagePart {
    const level = detailOf(detail);
    return level ? { url, detail: level } : { url };
}

/** `data:<mime>;base64,<data>` or bare base64 (OpenAI accepts both for file_data; bare is a PDF). */
function decodeFileData(value: string, filename: string): { mimeType: string; data: string } {
    const match = /^data:([^;,]*)(;base64)?,([\s\S]*)$/.exec(value);
    if (match) {
        const mimeType = (match[1] || '').toLowerCase()
            || (/\.pdf$/i.test(filename) ? 'application/pdf' : 'application/octet-stream');
        const data = match[2] ? match[3] : Buffer.from(decodeURIComponent(match[3]), 'utf8').toString('base64');
        return { mimeType, data };
    }
    return { mimeType: /\.(txt|md|csv|json)$/i.test(filename) ? 'text/plain' : 'application/pdf', data: value };
}

function base64Bytes(data: string): number {
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    return Math.floor((data.length * 3) / 4) - padding;
}

function readFile(
    out: ParsedChatContent,
    texts: string[],
    fields: { filename?: unknown; file_data?: unknown; file_id?: unknown },
): void {
    const filename = typeof fields.filename === 'string' && fields.filename.trim()
        ? fields.filename.slice(0, 200)
        : 'file.pdf';
    if (typeof fields.file_data !== 'string' || !fields.file_data) {
        if (typeof fields.file_id === 'string') {
            throw new ChatContentError(
                'file_id_unsupported',
                `File IDs from OpenAI's Files API can't be used through Cencori. Send the file inline as file_data, a base64 data URL such as "data:application/pdf;base64,...".`,
            );
        }
        throw new ChatContentError('invalid_file', `File "${filename}" has no file_data. Send it as a base64 data URL.`);
    }

    const { mimeType, data } = decodeFileData(fields.file_data, filename);
    if (base64Bytes(data) > MAX_CHAT_FILE_BYTES) {
        throw new ChatContentError(
            'file_too_large',
            `File "${filename}" is larger than ${MAX_CHAT_FILE_BYTES / 1024 / 1024} MB. Split it into smaller files.`,
        );
    }

    if (mimeType.startsWith('image/')) {
        out.images.push({ url: `data:${mimeType};base64,${data}` });
    } else if (mimeType === 'application/pdf') {
        out.files.push({ filename, mimeType, data });
    } else if (TEXT_MIME.test(mimeType) || TEXT_EXTENSION.test(filename)) {
        texts.push(`[Attached file: ${filename}]\n${Buffer.from(data, 'base64').toString('utf8')}`);
    } else {
        throw new ChatContentError(
            'unsupported_file_type',
            `File "${filename}" is ${mimeType}. Chat accepts PDFs, images and text files.`,
        );
    }
}

/** Parse one message's content. Throws ChatContentError for a part that can't be sent. */
export function parseChatContent(content: unknown): ParsedChatContent {
    const out: ParsedChatContent = { text: '', images: [], files: [] };
    if (content == null) return out;
    if (typeof content === 'string') return { ...out, text: content };
    if (!Array.isArray(content)) return { ...out, text: JSON.stringify(content) };

    const texts: string[] = [];
    for (const raw of content) {
        if (typeof raw === 'string') {
            texts.push(raw);
            continue;
        }
        if (!raw || typeof raw !== 'object') continue;
        const part = raw as Part;
        switch (part.type) {
            case 'text':
            case 'input_text':
            case 'output_text':
            case 'refusal': {
                const value = part.type === 'refusal' ? part.refusal : part.text;
                if (typeof value === 'string') texts.push(value);
                break;
            }
            case 'image_url': {
                const ref = part.image_url;
                if (typeof ref === 'string') out.images.push(image(ref));
                else if (ref && typeof ref === 'object' && typeof (ref as Part).url === 'string') {
                    out.images.push(image((ref as Part).url as string, (ref as Part).detail));
                } else throw new ChatContentError('invalid_image', 'An image_url part needs image_url.url.');
                break;
            }
            case 'input_image': {
                const url = typeof part.image_url === 'string' ? part.image_url : typeof part.image === 'string' ? part.image : null;
                if (!url) throw new ChatContentError('invalid_image', 'An input_image part needs image_url.');
                out.images.push(image(url, part.detail));
                break;
            }
            case 'image': {
                const source = part.source as Part | undefined;
                if (source?.type === 'base64' && typeof source.data === 'string') {
                    const mime = typeof source.media_type === 'string' ? source.media_type : 'image/jpeg';
                    out.images.push({ url: `data:${mime};base64,${source.data}` });
                } else if (source?.type === 'url' && typeof source.url === 'string') {
                    out.images.push({ url: source.url });
                } else throw new ChatContentError('invalid_image', 'An image part needs a base64 or url source.');
                break;
            }
            case 'file': {
                const file = (part.file && typeof part.file === 'object' ? part.file : part) as Part;
                readFile(out, texts, file);
                break;
            }
            case 'input_file':
                readFile(out, texts, part);
                break;
            case 'document': {
                const source = part.source as Part | undefined;
                if (source?.type !== 'base64' || typeof source.data !== 'string') {
                    throw new ChatContentError('invalid_file', 'A document part needs a base64 source.');
                }
                const mime = typeof source.media_type === 'string' ? source.media_type : 'application/pdf';
                readFile(out, texts, {
                    filename: typeof part.title === 'string' ? part.title : 'document.pdf',
                    file_data: `data:${mime};base64,${source.data}`,
                });
                break;
            }
            default:
                // Unknown part types (audio and the like) were passed as JSON before; keep that.
                texts.push(JSON.stringify(part));
        }
    }
    out.text = texts.join('\n');
    return out;
}

/** A Chat Completions message, as /v1/chat/completions and /api/ai/chat receive it. */
export type ChatMessage = {
    role: "system" | "user" | "assistant" | "tool" | string;
    content: unknown;
    // Tool-use turns (OpenAI wire format). Must survive to the provider: a
    // `tool` result without its `tool_call_id`, or one whose preceding
    // assistant turn lost `tool_calls`, is rejected upstream with a 400.
    tool_call_id?: string;
    tool_calls?: ToolCall[];
    // DeepSeek thinking mode needs its own trace echoed back on later turns.
    reasoning_content?: string;
};

/** Chat Completions messages in the engine's terms. Part lists join their text; images and PDFs ride beside it. */
export function chatToUnifiedMessages(items: ChatMessage[]): UnifiedMessage[] {
    return items.map((m) => {
        const role = (m.role === "system" || m.role === "assistant" || m.role === "tool") ? m.role : "user";
        // An assistant turn that only calls tools has `content: null`.
        const parsed = parseChatContent(m.content);
        return {
            role,
            content: parsed.text,
            ...(role === "user" && parsed.images.length > 0 ? { images: parsed.images } : {}),
            ...(role === "user" && parsed.files.length > 0 ? { files: parsed.files } : {}),
            ...(m.role === "tool" && typeof m.tool_call_id === "string" ? { toolCallId: m.tool_call_id } : {}),
            ...(m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length > 0
                ? { tool_calls: m.tool_calls }
                : {}),
            ...(m.role === "assistant" && typeof m.reasoning_content === "string" && m.reasoning_content
                ? { reasoningContent: m.reasoning_content }
                : {}),
        } as UnifiedMessage;
    });
}

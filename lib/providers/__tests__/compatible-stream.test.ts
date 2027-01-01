/** @vitest-environment node */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UnifiedChatRequest } from '../base';

const { safeFetch } = vi.hoisted(() => ({ safeFetch: vi.fn() }));
vi.mock('@/lib/security/outbound-url', () => ({ safeProviderFetch: safeFetch }));
import { OpenAICompatibleProvider } from '../openai-compatible';
import { streamWithTimeout } from '@/lib/gateway/stream-timeout';

const request: UnifiedChatRequest = { model: 'maximo-atlas-1.3', messages: [{ role: 'user', content: 'Draft synthetic notes.' }] };
const encoder = new TextEncoder();
const frame = (delta: unknown, finishReason: string | null = null) => encoder.encode(`data: ${JSON.stringify({
    id: 'test', object: 'chat.completion.chunk', model: request.model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
})}\n\n`);

const usageFrame = (usage: object) => encoder.encode(`data: ${JSON.stringify({
    id: 'test', object: 'chat.completion.chunk', model: request.model, choices: [], usage,
})}\n\n`);

beforeEach(() => safeFetch.mockReset());
afterEach(() => vi.useRealTimers());

describe('compatible provider SSE transport', () => {
    // The gateway settles on the finishing chunk, so counts sent after it were never read: every
    // streamed Maximo answer was estimated from its text and charged as if nothing was cached.
    it('gives the finishing chunk the token counts that follow it', async () => {
        safeFetch.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(frame({ content: 'Done' }));
                controller.enqueue(frame({}, 'stop'));
                controller.enqueue(usageFrame({
                    prompt_tokens: 1000, completion_tokens: 20, total_tokens: 1020,
                    prompt_tokens_details: { cached_tokens: 900 },
                }));
                controller.close();
            },
        }), { headers: { 'Content-Type': 'text/event-stream' } }));
        const chunks = [];
        for await (const chunk of new OpenAICompatibleProvider('maximo', 'synthetic-key').stream(request)) chunks.push(chunk);
        expect(chunks.at(-1)).toMatchObject({
            finishReason: 'stop',
            usage: { promptTokens: 100, completionTokens: 20, totalTokens: 1020, cacheReadTokens: 900 },
        });
    });

    it('does not append Maximo’s replay of completed arguments a second time', async () => {
        const args = '{"text":"synthetic draft"}';
        safeFetch.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(frame({ tool_calls: [{ index: 0, id: 'draft-1', type: 'function', function: { name: 'write_draft', arguments: '' } }] }));
                controller.enqueue(frame({ tool_calls: [{ index: 0, function: { arguments: '{"text":' } }] }));
                controller.enqueue(frame({ tool_calls: [{ index: 0, function: { arguments: '"synthetic draft"}' } }] }));
                // Observed on the real wire: id/name/full arguments repeat with finish_reason null.
                controller.enqueue(frame({ tool_calls: [{ index: 0, id: 'draft-1', type: 'function', function: { name: 'write_draft', arguments: args } }] }));
                controller.enqueue(frame({}, 'tool_calls'));
                controller.close();
            },
        }), { headers: { 'Content-Type': 'text/event-stream' } }));
        const chunks = [];
        for await (const chunk of new OpenAICompatibleProvider('maximo', 'synthetic-key').stream(request)) chunks.push(chunk);
        const tool = chunks.at(-1)?.toolCalls?.[0];
        expect(tool?.function.arguments).toBe(args);
        expect(JSON.parse(tool!.function.arguments)).toEqual({ text: 'synthetic draft' });
    });

    it('lets Maximo’s replay replace fragments that differ from it in escaping', async () => {
        safeFetch.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(frame({ tool_calls: [{ index: 0, id: 'research-1', type: 'function', function: { name: 'deep_research', arguments: '' } }] }));
                controller.enqueue(frame({ tool_calls: [{ index: 0, function: { arguments: '{"brief": "a — b"}' } }] }));
                // The replay escapes the dash; it is not byte-identical to the fragments.
                controller.enqueue(frame({ tool_calls: [{ index: 0, id: 'research-1', type: 'function', function: { name: 'deep_research', arguments: '{"brief": "a \\u2014 b"}' } }] }));
                controller.enqueue(frame({}, 'tool_calls'));
                controller.close();
            },
        }), { headers: { 'Content-Type': 'text/event-stream' } }));
        const chunks = [];
        for await (const chunk of new OpenAICompatibleProvider('maximo', 'synthetic-key').stream(request)) chunks.push(chunk);
        const tool = chunks.at(-1)?.toolCalls?.[0];
        expect(JSON.parse(tool!.function.arguments)).toEqual({ brief: 'a — b' });
    });

    it('preserves repeated argument fragments and distinct calls with identical payloads', async () => {
        safeFetch.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({
            start(controller) {
                for (const index of [0, 1]) {
                    controller.enqueue(frame({ tool_calls: [{ index, id: `draft-${index}`, type: 'function', function: { name: 'write_draft', arguments: '{"text":"' } }] }));
                    controller.enqueue(frame({ tool_calls: [{ index, function: { arguments: 'ha' } }] }));
                    controller.enqueue(frame({ tool_calls: [{ index, function: { arguments: 'ha' } }] }));
                    controller.enqueue(frame({ tool_calls: [{ index, function: { arguments: '"}' } }] }));
                }
                controller.enqueue(frame({}, 'tool_calls'));
                controller.close();
            },
        }), { headers: { 'Content-Type': 'text/event-stream' } }));
        const chunks = [];
        for await (const chunk of new OpenAICompatibleProvider('maximo', 'synthetic-key').stream(request)) chunks.push(chunk);
        const tools = chunks.at(-1)?.toolCalls;
        expect(tools?.map(tool => tool.id)).toEqual(['draft-0', 'draft-1']);
        expect(tools?.map(tool => JSON.parse(tool.function.arguments))).toEqual([{ text: 'haha' }, { text: 'haha' }]);
    });
    it('settles a finished tool call without waiting for a missing DONE marker or EOF', async () => {
        const cancel = vi.fn();
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(frame({ tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'write_draft', arguments: '{"text":' } }] }));
                controller.enqueue(frame({ tool_calls: [{ index: 0, function: { arguments: '"report"}' } }] }, 'tool_calls'));
                // Deliberately leave the connection open after the terminal choice.
            },
            cancel,
        });
        safeFetch.mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
        const provider = new OpenAICompatibleProvider('maximo', 'synthetic-key');
        const chunks = [];
        for await (const chunk of provider.stream({ ...request, onStreamActivity: vi.fn() })) chunks.push(chunk);
        expect(chunks.at(-1)?.toolCalls).toEqual([{ id: 'call-1', type: 'function', function: { name: 'write_draft', arguments: '{"text":"report"}' } }]);
        expect(chunks.at(-1)?.finishReason).toBe('tool_calls');
        await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    });

    /**
     * The transport timeout bounds the wait for headers, not the response. Streams used to run
     * under an `AbortSignal.timeout` of the whole call, so a reply still producing tokens was cut
     * at 55s (120s on Maximo), and a long tool call never finished: the client retried and was cut
     * at the same point again. Silence between chunks is bounded by `streamWithTimeout` instead.
     */
    it('keeps a steadily producing stream open past the transport timeout', async () => {
        const words = Array.from({ length: 8 }, (_, index) => `w${index} `);
        // Like a real fetch, an abort errors the body mid-stream.
        safeFetch.mockImplementation(async (_url: unknown, init?: RequestInit) => new Response(new ReadableStream<Uint8Array>({
            async start(controller) {
                init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), { once: true });
                for (const word of words) {
                    if (init?.signal?.aborted) return;
                    await new Promise(resolve => setTimeout(resolve, 25));
                    controller.enqueue(frame({ content: word }));
                }
                controller.enqueue(frame({}, 'stop'));
                controller.close();
            },
        }), { headers: { 'Content-Type': 'text/event-stream' } }));
        const provider = new OpenAICompatibleProvider('maximo', 'synthetic-key');
        const chunks = [];
        // 8 chunks 25ms apart is 200ms of output against an 80ms transport timeout.
        for await (const chunk of provider.stream({ ...request, timeoutMs: 80 })) chunks.push(chunk);
        expect(chunks.map(chunk => chunk.delta).join('')).toBe(words.join(''));
        expect(chunks.at(-1)?.finishReason).toBe('stop');
    });

    it('feeds comment-only SSE heartbeats into the gateway idle deadline', async () => {
        vi.useFakeTimers();
        let controller!: ReadableStreamDefaultController<Uint8Array>;
        safeFetch.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({
            start(value) { controller = value; },
        }), { headers: { 'Content-Type': 'text/event-stream' } }));
        const provider = new OpenAICompatibleProvider('maximo', 'synthetic-key');
        const stream = streamWithTimeout((signal, onStreamActivity) => provider.stream({ ...request, signal, onStreamActivity }), 'maximo', { timeoutMs: 50, maxPendingMs: 200 });
        const next = stream.next();
        await vi.advanceTimersByTimeAsync(0);
        for (let i = 0; i < 4; i++) {
            await vi.advanceTimersByTimeAsync(40);
            controller.enqueue(encoder.encode(': keepalive\n\n'));
            await vi.advanceTimersByTimeAsync(0);
        }
        controller.enqueue(frame({ content: 'Draft ready' }, 'stop'));
        controller.enqueue(usageFrame({ prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 }));
        expect((await next).value).toMatchObject({ delta: 'Draft ready', finishReason: 'stop' });
        expect((await stream.next()).done).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
    });
});

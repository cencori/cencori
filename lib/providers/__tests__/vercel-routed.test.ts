// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AIProvider, type StreamChunk, type UnifiedChatRequest, type UnifiedChatResponse } from '@/lib/providers/base';
import { SUPPORTED_PROVIDERS } from '@/lib/providers/config';
import { InvalidRequestError, ServiceUnavailableError } from '@/lib/providers/errors';
import { AnthropicProvider } from '@/lib/providers/anthropic';
import { VercelRoutedProvider, routeLegs, vercelFetch, worthAnotherRoute } from '@/lib/providers/vercel-routed';
import { curatedVercelRoutes, vercelRoute } from '@/lib/providers/vercel-routes';
import { hasZeroRetention } from '@/lib/providers/zero-retention';

const answer = (from: string, model: string): UnifiedChatResponse => ({
    content: from, model, provider: 'openai', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    cost: { providerCostUsd: 0, cencoriChargeUsd: 0, markupPercentage: 0 }, latencyMs: 1,
});

class Fake extends AIProvider {
    readonly providerName = 'openai';
    readonly supportsTools = true;
    calls: UnifiedChatRequest[] = [];
    constructor(private name: string, private error?: Error, private failAfter = 0) { super(); }
    async chat(request: UnifiedChatRequest) {
        this.calls.push(request);
        if (this.error) throw this.error;
        return answer(this.name, `upstream/${request.model}`);
    }
    async *stream(request: UnifiedChatRequest): AsyncGenerator<StreamChunk> {
        this.calls.push(request);
        for (let i = 0; i < this.failAfter; i++) yield { delta: 'part ' };
        if (this.error) throw this.error;
        yield { delta: this.name, finishReason: 'stop' };
    }
    async countTokens() { return 1; }
    async getPricing() { return { inputPer1KTokens: 0, outputPer1KTokens: 0, cencoriMarkupPercentage: 0 }; }
    async testConnection() { return true; }
}

const request = (model: string): UnifiedChatRequest => ({ model, messages: [{ role: 'user', content: 'hi' }] });
const down = () => new ServiceUnavailableError('openai');
async function read(stream: AsyncGenerator<StreamChunk>) {
    let text = '';
    for await (const chunk of stream) text += chunk.delta;
    return text;
}

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });

describe('the route list', () => {
    it('names only models in the catalog, or the retired DeepSeek id', () => {
        const catalog = new Set(SUPPORTED_PROVIDERS.flatMap((p) => p.models.map((m) => `${p.id}/${m.id}`)));
        for (const { provider, model } of curatedVercelRoutes()) {
            if (model === 'deepseek-v4-flash') continue;
            expect(catalog.has(`${provider}/${model}`), `${provider}/${model}`).toBe(true);
        }
    });

    it('leaves out models Vercel charges more for than Cencori bills', () => {
        for (const [provider, model] of [['openai', 'gpt-5.6-sol'], ['deepseek', 'deepseek-v4-pro'], ['perplexity', 'sonar'], ['bai', 'qwen3.8-27b']]) {
            expect(vercelRoute(provider!, model!)).toBeNull();
        }
    });

    it('does not mistake an object property for a route', () => {
        expect(vercelRoute('constructor', 'name')).toBeNull();
        expect(vercelRoute('openai', 'toString')).toBeNull();
    });
});

describe('the order of routes', () => {
    const both = { hasDirect: true, hasVercel: true, zeroRetention: false };
    it('uses Vercel first for shared models, the direct key first for B.AI, and only the direct key for the rest', () => {
        expect(routeLegs({ provider: 'openai', model: 'gpt-5.5', ...both })).toEqual(['vercel', 'direct']);
        expect(routeLegs({ provider: 'bai', model: 'glm-5.4', ...both })).toEqual(['direct', 'vercel']);
        expect(routeLegs({ provider: 'openai', model: 'gpt-5-pro', ...both })).toEqual(['direct']);
        expect(routeLegs({ provider: 'openai', model: 'gpt-5.5', ...both, hasDirect: false })).toEqual(['vercel']);
    });

    it('never sends a zero-retention request a way that keeps it, even when that leaves nowhere', () => {
        const zero = { ...both, zeroRetention: true };
        expect(routeLegs({ provider: 'openai', model: 'gpt-5.5', ...zero })).toEqual(['vercel']);
        expect(routeLegs({ provider: 'bai', model: 'glm-5.4', ...zero })).toEqual(['vercel']);
        expect(routeLegs({ provider: 'cerebras', model: 'gpt-oss-120b', ...zero })).toEqual(['direct']);
        expect(routeLegs({ provider: 'openai', model: 'gpt-5.5', ...zero, hasVercel: false })).toEqual([]);
        expect(hasZeroRetention('openai', 'gpt-5.5')).toBe(true);
    });

    it('still lets a model with no zero retention through', () => {
        expect(hasZeroRetention('anthropic', 'claude-fable-5')).toBe(false);
        expect(routeLegs({ provider: 'anthropic', model: 'claude-fable-5', ...both, zeroRetention: true })).toEqual(['vercel', 'direct']);
    });
});

describe('a provider with two routes', () => {
    it('answers with the catalog id, whatever Vercel calls it', async () => {
        const direct = new Fake('direct');
        const result = await new VercelRoutedProvider('openai', new Fake('vercel'), direct, false).chat(request('gpt-5.5'));
        expect(result).toMatchObject({ content: 'vercel', model: 'gpt-5.5' });
        expect(direct.calls).toHaveLength(0);
    });

    it('moves to the direct key when Vercel is down, streamed or not', async () => {
        const make = () => new VercelRoutedProvider('openai', new Fake('vercel', down()), new Fake('direct'), false);
        expect((await make().chat(request('gpt-5.5'))).content).toBe('direct');
        expect(await read(make().stream(request('gpt-5.5')))).toBe('direct');
    });

    it('does not repeat a request that is itself wrong', async () => {
        const direct = new Fake('direct');
        const provider = new VercelRoutedProvider('openai', new Fake('vercel', new InvalidRequestError('openai', 'bad')), direct, false);
        await expect(provider.chat(request('gpt-5.5'))).rejects.toBeInstanceOf(InvalidRequestError);
        expect(direct.calls).toHaveLength(0);
    });

    it('does not start an answer again once some of it was sent', async () => {
        const direct = new Fake('direct');
        const provider = new VercelRoutedProvider('openai', new Fake('vercel', down(), 1), direct, false);
        await expect(read(provider.stream(request('gpt-5.5')))).rejects.toBeInstanceOf(ServiceUnavailableError);
        expect(direct.calls).toHaveLength(0);
    });

    it('stops at Vercel for a zero-retention project', async () => {
        const direct = new Fake('direct');
        const provider = new VercelRoutedProvider('openai', new Fake('vercel', down()), direct, true);
        await expect(provider.chat(request('gpt-5.5'))).rejects.toBeInstanceOf(ServiceUnavailableError);
        expect(direct.calls).toHaveLength(0);
    });

    it('reports the first failure, not the spare key\'s', async () => {
        const first = down();
        const provider = new VercelRoutedProvider('openai', new Fake('vercel', first), new Fake('direct', new Error('401 no key')), false);
        await expect(provider.chat(request('gpt-5.5'))).rejects.toBe(first);
    });

    it('refuses a model neither route serves before anything is sent', async () => {
        await expect(new VercelRoutedProvider('openai', new Fake('vercel'), null, false).getPricing('gpt-5-pro')).rejects.toThrow('not configured');
    });
});

describe('what Vercel is sent', () => {
    const sent = async (model: string, provider: string, zero: boolean, extra: object = {}, url = 'https://x/v1/chat/completions') => {
        const base = vi.fn(async (..._args: unknown[]) => new Response('{}'));
        await vercelFetch(vercelRoute(provider, model)!, zero, base as never)(url, {
            method: 'POST', body: JSON.stringify({ model, messages: [], user: 'u1', ...extra }),
        });
        return JSON.parse((base.mock.calls[0]![1] as RequestInit).body as string);
    };

    it('uses Vercel\'s id, asks for zero retention only when told to, and drops the user id', async () => {
        expect(await sent('claude-opus-4-8', 'anthropic', true)).toEqual({
            model: 'anthropic/claude-opus-4.8', messages: [], providerOptions: { gateway: { zeroDataRetention: true } },
        });
        expect((await sent('claude-opus-4-8', 'anthropic', false)).providerOptions.gateway).toEqual({});
    });

    it('keeps DeepSeek on the hosts that charge what Cencori bills', async () => {
        const hosts = ['deepseek', 'alibaba', 'novita', 'tencent'];
        expect((await sent('deepseek-v4.1-flash', 'deepseek', false)).providerOptions.gateway).toEqual({ only: hosts, order: hosts });
    });

    it('asks a chat stream for its usage, and leaves Anthropic\'s format alone', async () => {
        expect((await sent('gemini-2.5-pro', 'google', false, { stream: true })).stream_options).toEqual({ include_usage: true });
        expect((await sent('claude-opus-4-8', 'anthropic', false, { stream: true }, 'https://x/v1/messages')).stream_options).toBeUndefined();
    });
});

describe('errors from Vercel', () => {
    const failing = (status: number, body: object) => {
        const fetch = async () => new Response(JSON.stringify(body), { status });
        return new VercelRoutedProvider('anthropic', new AnthropicProvider('k', { baseURL: 'https://x' }), null, true, { fetch }).chat(request('claude-sonnet-5'));
    };

    it('calls a bad request a bad request, whatever numbers its routing details hold', async () => {
        const error = await failing(400, {
            error: { message: 'messages: text content blocks must be non-empty', type: 'invalid_request_error' },
            providerMetadata: { gateway: { startTime: 1503429500, reason: 'timeout' } },
        }).catch((e) => e);
        expect(error.name).not.toBe('ServiceUnavailableError');
        expect(error.name).not.toBe('RateLimitError');
        expect(error.message).toContain('must be non-empty');
        expect(worthAnotherRoute(error)).toBe(false);
    });

    it('says a zero-retention refusal in our own words', async () => {
        const error = await failing(400, { error: { message: 'see https://ai-gateway.vercel.sh', type: 'no_zdr_providers_available' } }).catch((e) => e);
        expect(error.message).toContain('Try another model marked ZDR');
        expect(error.message).not.toContain('vercel');
    });
});

describe('Claude streams', () => {
    const run = async (start: object, delta: object) => {
        const events = [
            { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', content: [], model: 'x', stop_reason: null, stop_sequence: null, usage: start } },
            { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
            { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
            { type: 'content_block_stop', index: 0 },
            { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: delta },
            { type: 'message_stop' },
        ];
        const fetch = async () => new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
        let usage;
        for await (const chunk of new AnthropicProvider('k', { transport: { fetch } }).stream(request('claude-sonnet-5'))) usage = chunk.usage ?? usage;
        return usage;
    };

    it('counts the prompt when it only arrives at the end, as Vercel sends it', async () => {
        expect(await run({ input_tokens: 0, output_tokens: 0 }, { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 100, cache_creation_input_tokens: 7 }))
            .toEqual({ promptTokens: 10, completionTokens: 4, totalTokens: 121, cacheReadTokens: 100, cacheWriteTokens: 7 });
    });

    it('counts Anthropic\'s own streams from the start, as before', async () => {
        expect(await run({ input_tokens: 9, output_tokens: 1 }, { input_tokens: 999, output_tokens: 4 }))
            .toEqual({ promptTokens: 9, completionTokens: 4, totalTokens: 13 });
    });
});

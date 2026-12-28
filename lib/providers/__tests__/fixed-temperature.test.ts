import { beforeEach, describe, expect, it, vi } from 'vitest';

const { create } = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('openai', () => ({
    default: class {
        chat = { completions: { create } };
        withOptions() { return this; }
    },
}));
vi.mock('../pricing', () => ({
    getPricingFromDB: async () => ({ inputPer1KTokens: 0, outputPer1KTokens: 0, cencoriMarkupPercentage: 0 }),
}));
import { OpenAICompatibleProvider } from '../openai-compatible';

const messages = [{ role: 'user' as const, content: 'hi' }];
beforeEach(() => { create.mockReset(); });

describe('Kimi models with one fixed temperature', () => {
    it.each([
        ['kimi-k3', undefined, undefined], ['kimi-k3', 0.2, undefined],
        ['kimi-k3.1-pro-highspeed', 0.2, undefined], ['kimi-k2.8-preview', 0.2, undefined],
        ['kimi-k3.1-pro', 0.2, 0.2], ['kimi-k3.1-pro', undefined, 0.7], ['glm-5.4', 0.2, 0.2],
    ])('%s asked for %s is sent %s', async (model, asked, sent) => {
        create.mockResolvedValueOnce({
            model, choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        });
        await new OpenAICompatibleProvider('bai', 'test-key').chat({ model, messages, temperature: asked });
        create.mockImplementationOnce(async () => (async function* () {
            yield { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] };
        })());
        for await (const chunk of new OpenAICompatibleProvider('bai', 'test-key').stream({ model, messages, temperature: asked })) void chunk;
        expect(create.mock.calls.map(([body]) => body.temperature)).toEqual([sent, sent]);
    });
});

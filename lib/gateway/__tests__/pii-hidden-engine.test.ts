/**
 * @vitest-environment node
 *
 * PII protection end to end through the engine: the model never sees the values, and what it
 * says and calls comes out with them back in place.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockExecuteGatewayChat = vi.fn();
const mockStreamGatewayChat = vi.fn();
const mockResolveGatewayProvider = vi.fn();

vi.mock('@/lib/gateway/chat-executor', () => ({
    executeGatewayChat: (...args: unknown[]) => mockExecuteGatewayChat(...args),
    streamGatewayChat: (...args: unknown[]) => mockStreamGatewayChat(...args),
}));

vi.mock('@/lib/gateway/providers-setup', () => ({
    resolveGatewayProvider: (...args: unknown[]) => mockResolveGatewayProvider(...args),
}));

vi.mock('@/lib/gateway/output-guard', () => ({
    runGatewayOutputGuard: vi.fn().mockResolvedValue({ ok: true }),
}));

import { runV1ProviderExecution } from '@/lib/gateway/v1-execute';
import { createMockGatewayContext, toUnifiedMessages } from '@/lib/gateway/__tests__/fixtures';
import type { SecurityCheckResult } from '@/lib/safety/multi-layer-check';

const inputSecurity: SecurityCheckResult = {
    safe: true,
    reasons: [],
    layer: 'input',
    riskScore: 0,
    confidence: 1,
};

const sendEmail = {
    type: 'function' as const,
    function: { name: 'send_email', description: 'send', parameters: {} },
};

function baseParams(overrides: Record<string, unknown> = {}) {
    return {
        supabase: {} as never,
        gatewayCtx: createMockGatewayContext(),
        model: 'gpt-4o',
        messages: toUnifiedMessages([{ role: 'user', content: 'Hello' }]),
        inputText: 'Hello',
        inputSecurity,
        stream: false,
        tools: [sendEmail],
        endUserId: null,
        endUserQuota: null,
        recordEndUserUsage: vi.fn(),
        logSuccess: vi.fn(),
        incrementUsage: vi.fn(),
        ...overrides,
    } as never;
}

beforeEach(() => {
    vi.clearAllMocks();
    mockResolveGatewayProvider.mockResolvedValue({
        providerName: 'openai',
        model: 'gpt-4o',
        provider: {
            countTokens: vi.fn(async () => 4),
            getPricing: vi.fn(async () => ({
                inputPer1KTokens: 0.001,
                outputPer1KTokens: 0.002,
                cencoriMarkupPercentage: 10,
            })),
        },
        router: { hasProvider: () => true, getProvider: () => ({}) },
    });
});

function completion(content: string) {
    return {
        content,
        toolCalls: undefined,
        actualModel: 'gpt-4o',
        actualProvider: 'openai',
        usedFallback: false,
        finishReason: 'stop',
        usage: { promptTokens: 5, completionTokens: 5, totalTokens: 10 },
        cost: { providerCostUsd: 0.001, cencoriChargeUsd: 0.0011, markupPercentage: 10 },
    };
}


const EMAIL = 'jane.doe@example.com';
const seen = (mock: typeof mockExecuteGatewayChat) => (mock.mock.calls[0][0] as { request: { messages: Array<{ role: string; content: string }> } }).request.messages;
const protectedParams = (overrides: Record<string, unknown> = {}) => baseParams({
    securityEnabled: true,
    messages: [
        { role: 'system', content: 'You help.' },
        { role: 'system', content: `Remembered: their sister is ${EMAIL}` },
        { role: 'user', content: 'Email my sister' },
    ],
    ...overrides,
});
const placeholderIn = (messages: Array<{ content: string }>) => /\[EMAIL_[a-z]{8}\]/.exec(messages[1].content)![0];

describe('PII protection through the engine', () => {
    it('hides values added after the input check, and restores the answer and the tool call', async () => {
        mockExecuteGatewayChat.mockImplementation(async ({ request }) => {
            const marker = placeholderIn(request.messages);
            return {
                ...completion(`Writing to ${marker}.`),
                toolCalls: [{ id: 'c1', type: 'function', function: { name: 'send_email', arguments: JSON.stringify({ to: marker }) } }],
            };
        });
        const result = await runV1ProviderExecution(protectedParams());
        if (!result.ok) throw new Error('expected ok');
        const sent = seen(mockExecuteGatewayChat);
        expect(JSON.stringify(sent)).not.toContain(EMAIL);
        expect(sent.map((m) => m.role)).toEqual(['system', 'system', 'system', 'user']);
        const message = (await result.response.json()).choices[0].message;
        expect(message.content).toBe(`Writing to ${EMAIL}.`);
        expect(JSON.parse(message.tool_calls[0].function.arguments)).toEqual({ to: EMAIL });
    });

    it('streams the real values even when a placeholder arrives in pieces', async () => {
        const meta = { actualModel: 'gpt-4o', actualProvider: 'openai', usedFallback: false, billingMode: 'standard', originalProvider: 'openai', originalModel: 'gpt-4o' };
        mockStreamGatewayChat.mockImplementation(({ request }) => (async function* () {
            const marker = placeholderIn(request.messages);
            yield { delta: `To ${marker.slice(0, 4)}`, ...meta };
            yield { delta: marker.slice(4, 11), ...meta };
            yield { delta: `${marker.slice(11)} now`, ...meta };
            yield { delta: '', toolCalls: [{ id: 'c1', type: 'function', function: { name: 'send_email', arguments: JSON.stringify({ to: marker }) } }], ...meta };
            yield { delta: '', finishReason: 'tool_calls', ...meta, usage: { promptTokens: 5, completionTokens: 5, totalTokens: 10 } };
        })());
        const result = await runV1ProviderExecution(protectedParams({ stream: true }));
        if (!result.ok) throw new Error('expected ok');
        const chunks = (await result.response.text()).split('\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)));
        const deltas = chunks.map((c) => c.choices?.[0]?.delta ?? {});
        expect(deltas.map((d) => d.content ?? '').join('')).toBe(`To ${EMAIL} now`);
        expect(JSON.parse(deltas.find((d) => d.tool_calls)!.tool_calls[0].function.arguments)).toEqual({ to: EMAIL });
        expect(JSON.stringify(chunks)).not.toContain('[EMAIL_');
    });

    it('changes nothing for a project without it', async () => {
        mockExecuteGatewayChat.mockResolvedValue(completion('ok'));
        await runV1ProviderExecution(protectedParams({ securityEnabled: false }));
        expect(seen(mockExecuteGatewayChat)[1].content).toContain(EMAIL);
        expect(seen(mockExecuteGatewayChat)).toHaveLength(3);
    });
});

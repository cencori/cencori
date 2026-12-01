/**
 * @vitest-environment node
 *
 * Responses `namespace` tools (every MCP server's tools, from Tensor's runtime) on providers that
 * only take function tools. They used to be dropped whole, so the model never saw an MCP tool.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockExecuteGatewayChat = vi.fn();

vi.mock('@/lib/gateway/chat-executor', () => ({
    executeGatewayChat: (...args: unknown[]) => mockExecuteGatewayChat(...args),
    streamGatewayChat: vi.fn(),
}));

vi.mock('@/lib/gateway/providers-setup', () => ({
    resolveGatewayProvider: vi.fn().mockResolvedValue({
        providerName: 'anthropic',
        model: 'claude-opus-5-5',
        provider: { supportsTools: true },
        billingMode: 'standard',
    }),
}));

vi.mock('@/lib/gateway/output-guard', () => ({
    runGatewayOutputGuard: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock('@/lib/supabaseAdmin', () => ({ createAdminClient: vi.fn() }));

import {
    flatToolName,
    namespacedCall,
    translateNamespaceTools,
} from '@/lib/gateway/responses-namespace-tools';
import { translateResponsesInputItems } from '@/lib/gateway/responses-translate';
import { runV1ResponsesExecution } from '@/lib/gateway/v1-responses-execute';
import { createMockGatewayContext, toUnifiedMessages } from '@/lib/gateway/__tests__/fixtures';
import type { SecurityCheckResult } from '@/lib/safety/multi-layer-check';

const execCommand = {
    type: 'function',
    name: 'exec_command',
    description: 'Run a command.',
    parameters: { type: 'object', properties: { cmd: { type: 'string' } } },
};

/** As Tensor's runtime sends an MCP server's tools. */
const scholar = {
    type: 'namespace',
    name: 'mcp__tensor_scholar',
    description: 'Tools in the mcp__tensor_scholar namespace.',
    tools: [
        {
            type: 'function',
            name: 'search_papers',
            description: 'Search academic papers.',
            parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        },
        {
            type: 'function',
            name: 'verify_citations',
            description: 'Check citations.',
            parameters: { type: 'object', properties: {} },
        },
    ],
};

describe('flatToolName', () => {
    it('joins a namespace and a name, and leaves plain functions alone', () => {
        expect(flatToolName('mcp__tensor_scholar', 'search_papers')).toBe('mcp__tensor_scholar__search_papers');
        expect(flatToolName('mcp__tensor_scholar__', 'search_papers')).toBe('mcp__tensor_scholar__search_papers');
        expect(flatToolName('functions', 'exec_command')).toBe('exec_command');
        expect(flatToolName(undefined, 'exec_command')).toBe('exec_command');
    });
});

describe('translateNamespaceTools', () => {
    it('lifts each tool out of its namespace under its flat name, and remembers what it was', () => {
        const { tools, namespacedNames } = translateNamespaceTools([execCommand, scholar]);
        expect(tools?.map((t) => (t as { name: string }).name)).toEqual([
            'exec_command',
            'mcp__tensor_scholar__search_papers',
            'mcp__tensor_scholar__verify_citations',
        ]);
        expect(tools?.[1]).toMatchObject({ type: 'function', description: 'Search academic papers.' });
        expect(namespacedCall('mcp__tensor_scholar__search_papers', namespacedNames)).toEqual({
            name: 'search_papers',
            namespace: 'mcp__tensor_scholar',
        });
        expect(namespacedCall('exec_command', namespacedNames)).toEqual({ name: 'exec_command' });
    });
});

describe('namespaced tool history', () => {
    it('replays a namespaced call under the flat name the model knows it by', () => {
        const { messages, dropped } = translateResponsesInputItems([
            { type: 'message', role: 'user', content: 'find papers' },
            {
                type: 'function_call',
                id: 'fc_1',
                call_id: 'call_1',
                name: 'search_papers',
                namespace: 'mcp__tensor_scholar',
                arguments: '{"query":"sleep"}',
            },
            { type: 'function_call_output', call_id: 'call_1', output: '3 papers' },
        ]);
        expect(dropped).toEqual([]);
        expect(messages[1]).toMatchObject({
            role: 'assistant',
            tool_calls: [{ id: 'call_1', function: { name: 'mcp__tensor_scholar__search_papers' } }],
        });
        expect(messages[2]).toMatchObject({ role: 'tool', toolCallId: 'call_1' });
    });
});

describe('a call to a namespaced tool', () => {
    const inputSecurity: SecurityCheckResult = { safe: true, reasons: [], layer: 'input', riskScore: 0, confidence: 1 };

    beforeEach(() => vi.clearAllMocks());

    it('reaches the provider as a function tool and returns to the client carrying its namespace', async () => {
        mockExecuteGatewayChat.mockResolvedValue({
            content: '',
            model: 'claude-opus-5-5',
            provider: 'anthropic',
            usage: { promptTokens: 9, completionTokens: 9, totalTokens: 18 },
            cost: { providerCostUsd: 0, cencoriChargeUsd: 0, markupPercentage: 0 },
            latencyMs: 1,
            finishReason: 'tool_calls',
            toolCalls: [
                {
                    id: 'call_9',
                    type: 'function',
                    function: { name: 'mcp__tensor_scholar__search_papers', arguments: '{"query":"sleep"}' },
                },
            ],
            actualProvider: 'anthropic',
            actualModel: 'claude-opus-5-5',
            usedFallback: false,
            originalProvider: 'anthropic',
            originalModel: 'claude-opus-5-5',
            billingMode: 'standard',
        });

        const result = await runV1ResponsesExecution({
            supabase: {} as never,
            gatewayCtx: createMockGatewayContext(),
            model: 'claude-opus-5-5',
            body: { model: 'claude-opus-5-5', input: 'find papers', stream: false, store: false, tools: [execCommand, scholar] },
            messages: toUnifiedMessages([{ role: 'user', content: 'find papers' }]),
            inputText: 'find papers',
            inputSecurity,
            endUserId: null,
            endUserQuota: null,
            tier: 'free' as const,
            recordEndUserUsage: vi.fn(),
            logSuccess: vi.fn(),
            incrementUsage: vi.fn(),
        } as never);
        if (!result.ok) throw new Error('expected ok');

        const sentTools = mockExecuteGatewayChat.mock.calls[0][0].request.tools as Array<{ type: string; function: { name: string } }>;
        expect(sentTools.map((t) => `${t.type}:${t.function.name}`)).toEqual([
            'function:exec_command',
            'function:mcp__tensor_scholar__search_papers',
            'function:mcp__tensor_scholar__verify_citations',
        ]);

        const json = await result.response.json() as { output: Array<Record<string, unknown>> };
        expect(json.output).toEqual([
            expect.objectContaining({
                type: 'function_call',
                call_id: 'call_9',
                name: 'search_papers',
                namespace: 'mcp__tensor_scholar',
                arguments: '{"query":"sleep"}',
            }),
        ]);
    });
});

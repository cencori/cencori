/**
 * @vitest-environment node
 *
 * /v1/responses and /v1/chat/completions share one request handler (lib/gateway/handler.ts).
 * These check that /v1/responses now gets what used to be Chat-only (memory, saved prompts,
 * the response cache, fast lane), and that the same conversation reaches the engine the same
 * way through either endpoint.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import {
    createMockGatewayContext,
    createMockInputPipelineSuccess,
} from '@/lib/gateway/__tests__/fixtures';

const mocks = vi.hoisted(() => ({
    validateGatewayRequest: vi.fn(),
    runGatewayInputPipeline: vi.fn(),
    runV1ProviderExecution: vi.fn(),
    runV1ResponsesExecution: vi.fn(),
    logGatewayRequest: vi.fn(),
    incrementUsage: vi.fn(),
    getCachedCacheConfig: vi.fn(),
    getProjectCacheConfig: vi.fn(),
    lookupCache: vi.fn(),
    storeResponse: vi.fn(),
    resolvePrompt: vi.fn(),
    getProjectMemorySettings: vi.fn(),
    retrieveMemories: vi.fn(),
    waitUntil: vi.fn(),
}));

vi.mock('@vercel/functions', () => ({
    waitUntil: (...args: unknown[]) => mocks.waitUntil(...args),
}));

vi.mock('@/lib/gateway-middleware', () => ({
    validateGatewayRequest: (...args: unknown[]) => mocks.validateGatewayRequest(...args),
    handleCorsPreFlight: vi.fn(),
    addGatewayHeaders: (res: Response) => res,
    logGatewayRequest: (...args: unknown[]) => mocks.logGatewayRequest(...args),
    incrementUsage: (...args: unknown[]) => mocks.incrementUsage(...args),
}));

vi.mock('@/lib/gateway/input-guard', () => ({
    runGatewayInputPipeline: (...args: unknown[]) => mocks.runGatewayInputPipeline(...args),
}));

vi.mock('@/lib/gateway/v1-execute', () => ({
    runV1ProviderExecution: (...args: unknown[]) => mocks.runV1ProviderExecution(...args),
}));

vi.mock('@/lib/gateway/v1-responses-execute', () => ({
    runV1ResponsesExecution: (...args: unknown[]) => mocks.runV1ResponsesExecution(...args),
}));

vi.mock('@/lib/gateway/v1-responses-store', () => ({
    storeResponse: (...args: unknown[]) => mocks.storeResponse(...args),
    getResponse: vi.fn(),
}));

vi.mock('@/lib/end-user-billing', () => ({
    checkEndUserQuota: vi.fn(),
    recordEndUserUsage: vi.fn(),
}));

vi.mock('@/lib/api-gateway-logs', () => ({
    extractGatewayCallerIdentity: vi.fn(() => ({})),
    logApiGatewayRequest: vi.fn(async () => undefined),
    updateApiGatewayRequestPerformance: vi.fn(),
}));

vi.mock('@/lib/cache/prompt-cache', () => ({
    computeExactCacheKey: vi.fn(() => 'cache-key'),
    getProjectCacheConfig: (...args: unknown[]) => mocks.getProjectCacheConfig(...args),
    lookupCache: (...args: unknown[]) => mocks.lookupCache(...args),
    storeInCache: vi.fn(),
    recordCacheHit: vi.fn(),
    logCacheEvent: vi.fn(),
}));

vi.mock('@/lib/config-cache', () => ({
    getCachedCacheConfig: (...args: unknown[]) => mocks.getCachedCacheConfig(...args),
    setCachedCacheConfig: vi.fn(),
    getCachedMemoryConfig: vi.fn(async () => null),
    setCachedMemoryConfig: vi.fn(),
}));

vi.mock('@/lib/gateway/request-config', () => ({
    warmGatewayProjectConfig: vi.fn(async () => undefined),
}));

vi.mock('@/lib/gateway/agent-context', () => ({
    resolveAgentContext: vi.fn(async () => ({ errorCode: 'agent_not_found' })),
}));

vi.mock('@/lib/prompts/registry', () => ({
    resolvePrompt: (...args: unknown[]) => mocks.resolvePrompt(...args),
    logPromptUsage: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
    createAdminClient: vi.fn(() => ({})),
}));

vi.mock('@/lib/memory/settings', () => ({
    getProjectMemorySettings: (...args: unknown[]) => mocks.getProjectMemorySettings(...args),
}));

vi.mock('@/lib/memory/retrieval', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/lib/memory/retrieval')>();
    return {
        ...original,
        retrieveMemories: (...args: unknown[]) => mocks.retrieveMemories(...args),
    };
});

vi.mock('@/lib/memory/writeback', () => ({
    runChatMemoryWriteback: vi.fn(),
    writeMemories: vi.fn(),
}));

import { POST as responsesPOST } from '@/app/api/v1/responses/route';
import { POST as chatPOST } from '@/app/api/v1/chat/completions/route';

const RESPONSES_JSON = {
    id: 'resp_1',
    object: 'response',
    created: 1,
    model: 'gpt-4o',
    status: 'completed',
    output: [{ id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Hello!', annotations: [] }] }],
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
};

const CHAT_JSON = {
    id: 'chatcmpl-1',
    object: 'chat.completion',
    created: 1,
    model: 'gpt-4o',
    choices: [{ index: 0, message: { role: 'assistant', content: 'Hello!' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
};

const MEMORY_SETTINGS = {
    enabled: true,
    extractionModel: 'gpt-4o-mini',
    extractionPrompt: null,
    minImportance: 0.5,
    maxMemoriesPerExchange: 5,
    sessionTtlSeconds: 86400,
};

function post(path: string, body: Record<string, unknown>, headers: Record<string, string> = {}): NextRequest {
    return new NextRequest(`http://x${path}`, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', CENCORI_API_KEY: 'csk_test', ...headers },
    });
}

const responsesRequest = (body: Record<string, unknown>, headers?: Record<string, string>) =>
    responsesPOST(post('/v1/responses', { model: 'gpt-4o', input: 'Hello', ...body }, headers));

describe('one handler for /v1/responses and /v1/chat/completions', () => {
    let ctx: ReturnType<typeof createMockGatewayContext>;

    beforeEach(() => {
        vi.clearAllMocks();
        ctx = createMockGatewayContext();
        mocks.validateGatewayRequest.mockResolvedValue({ success: true, context: ctx });
        mocks.runGatewayInputPipeline.mockImplementation(
            async (args: { messages: unknown[] }) => createMockInputPipelineSuccess(args.messages as never)
        );
        mocks.getCachedCacheConfig.mockResolvedValue(null);
        mocks.getProjectCacheConfig.mockResolvedValue({ cacheEnabled: false, excludedModels: [] });
        mocks.getProjectMemorySettings.mockResolvedValue(MEMORY_SETTINGS);
        mocks.retrieveMemories.mockResolvedValue([]);
        mocks.runV1ResponsesExecution.mockImplementation(async () => ({ ok: true, response: NextResponse.json(RESPONSES_JSON) }));
        mocks.runV1ProviderExecution.mockImplementation(async () => ({ ok: true, response: NextResponse.json(CHAT_JSON) }));
    });

    it('/v1/responses recalls memory into the conversation and reports it', async () => {
        mocks.retrieveMemories.mockResolvedValue([
            { id: 'mem_1', content: 'Prefers dark mode', similarity: 0.9, namespace: null, importance: 0.7, createdAt: '2026-07-01T00:00:00Z' },
        ]);

        const res = await responsesRequest({ memory: { userId: 'u1' } });
        expect(res.status).toBe(200);

        const execArgs = mocks.runV1ResponsesExecution.mock.calls[0][0] as { messages: Array<{ role: string; content: string }> };
        expect(execArgs.messages.some((m) => m.role === 'system' && m.content.includes('Prefers dark mode'))).toBe(true);

        const body = await res.json();
        expect(body.object).toBe('response');
        expect(body.memory.retrieved).toEqual([{ id: 'mem_1', score: 0.9, content: 'Prefers dark mode' }]);
    });

    it('/v1/responses refuses a bad memory directive in its own error shape', async () => {
        const res = await responsesRequest({ memory: {} });
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.status).toBe('failed');
        expect(body.error.code).toBe('invalid_memory_directive');
    });

    it('/v1/responses runs a saved prompt as the system turn', async () => {
        mocks.resolvePrompt.mockResolvedValue({ promptId: 'p1', versionId: 'v1', content: 'You are the support desk.' });

        const res = await responsesRequest({ prompt: { name: 'support' } });
        expect(res.status).toBe(200);

        const execArgs = mocks.runV1ResponsesExecution.mock.calls[0][0] as { messages: Array<{ role: string; content: string }> };
        expect(execArgs.messages[0]).toEqual({ role: 'system', content: 'You are the support desk.' });
    });

    it('/v1/responses answers a cache hit in the Responses shape without calling a model', async () => {
        mocks.getProjectCacheConfig.mockResolvedValue({ cacheEnabled: true, excludedModels: [], maxCacheableTemperature: 1, ttlSeconds: 60 });
        mocks.lookupCache.mockResolvedValue({ hit: true, hitType: 'exact', response: CHAT_JSON, entryId: null });

        const res = await responsesRequest({});
        expect(res.status).toBe(200);
        expect(res.headers.get('X-Cencori-Cache')).toBe('HIT');
        expect(mocks.runV1ResponsesExecution).not.toHaveBeenCalled();

        const body = await res.json();
        expect(body.object).toBe('response');
        expect(body.output[0].content[0].text).toBe('Hello!');
        expect(body.usage.total_tokens).toBe(15);
        // Stored, so a later turn can chain from it.
        expect(mocks.storeResponse).toHaveBeenCalledTimes(1);
    });

    it('/v1/responses honours the fast lane', async () => {
        const res = await responsesRequest({ fast_lane: true });
        expect(res.headers.get('X-Cencori-Fast-Lane')).toBe('true');
        expect(mocks.runGatewayInputPipeline).not.toHaveBeenCalled();
        const execArgs = mocks.runV1ResponsesExecution.mock.calls[0][0] as { skipOutputGuard?: boolean; singleProviderAttempt?: boolean };
        expect(execArgs.skipOutputGuard).toBe(true);
        expect(execArgs.singleProviderAttempt).toBe(true);
    });

    it('the same conversation reaches the engine the same way through either endpoint', async () => {
        await responsesRequest({ instructions: 'Be brief.', input: 'What is 2+2?' });
        await chatPOST(post('/v1/chat/completions', {
            model: 'gpt-4o',
            messages: [
                { role: 'system', content: 'Be brief.' },
                { role: 'user', content: 'What is 2+2?' },
            ],
        }));

        const viaResponses = mocks.runV1ResponsesExecution.mock.calls[0][0] as { messages: unknown; model: string };
        const viaChat = mocks.runV1ProviderExecution.mock.calls[0][0] as { messages: unknown; model: string };
        expect(viaResponses.messages).toEqual(viaChat.messages);
        expect(viaResponses.model).toBe(viaChat.model);
    });

    it('a governance policy that routes to another model is obeyed on both endpoints', async () => {
        mocks.runGatewayInputPipeline.mockImplementation(async (args: { messages: unknown[] }) => ({
            ...createMockInputPipelineSuccess(args.messages as never),
            route: { model: 'claude-haiku-5-5' },
        }));
        await responsesRequest({});
        await chatPOST(post('/v1/chat/completions', { model: 'gpt-4o', messages: [{ role: 'user', content: 'Hi' }] }));
        expect((mocks.runV1ResponsesExecution.mock.calls[0][0] as { model: string }).model).toBe('claude-haiku-5-5');
        expect((mocks.runV1ProviderExecution.mock.calls[0][0] as { model: string }).model).toBe('claude-haiku-5-5');
    });

    it('/v1/chat/completions keeps its own shape: safety in the body, no status field', async () => {
        const res = await chatPOST(post('/v1/chat/completions', {
            model: 'gpt-4o',
            messages: [{ role: 'user', content: 'Hi' }],
        }));
        const body = await res.json();
        expect(body.object).toBe('chat.completion');
        expect(body.safety).toBeDefined();
        expect(body.status).toBeUndefined();
    });
});

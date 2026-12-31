import { expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock('@/lib/gateway/providers-setup', () => ({
    resolveGatewayProvider: vi.fn(),
    initializeBYOKProviders: vi.fn(async (_r: unknown, _s: unknown, _p: string, _o: string, provider: string) => {
        h.asked.push(provider);
        return { success: true, usesByok: false };
    }),
}));
vi.mock('@/lib/config-cache', async (original) => ({
    ...(await original<object>()),
    getCachedFailoverConfig: async () => ({ enable_fallback: true, max_retries_before_fallback: 1, circuit_breaker_enabled: false }),
}));

import { executeGatewayChat } from '@/lib/gateway/chat-executor';
import { rememberZeroRetention } from '@/lib/gateway/zero-retention';

const run = (projectId: string, used: string[]) => executeGatewayChat({
    supabase: {} as never, projectId, organizationId: 'org', tier: 'enterprise',
    request: { model: 'gpt-oss-120b', messages: [{ role: 'user', content: 'hi' }] } as never,
    resolved: {
        providerName: 'cerebras', model: 'gpt-oss-120b', billingMode: 'standard',
        provider: { chat: async () => { throw new Error('503 service unavailable'); } },
        router: { getProvider: (name: string) => { used.push(name); return { chat: async () => ({ content: 'ok', usage: {} }) }; } },
    } as never,
});

it('fails with the original error rather than send a protected request to a provider that keeps it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    rememberZeroRetention('on', true);
    const used: string[] = [];
    await expect(run('on', used)).rejects.toThrow();
    expect(used).toEqual([]);
    expect(h.asked.length).toBeGreaterThan(0);

    const usual: string[] = [];
    await run('off', usual).catch(() => {});
    expect(usual.length).toBeGreaterThan(0);
});

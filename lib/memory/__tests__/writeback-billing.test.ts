/**
 * @vitest-environment node
 *
 * Memories stored are charged once per request, by how many actually landed
 * (meter memory.writes): a supersede that inserts a new row counts once, a
 * no-op reconciliation is free, and a caller passing no billing (Tensor, the
 * eval harness) charges nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    reconcileFacts: vi.fn(),
    checkMemoryQuota: vi.fn(),
    embedForMemory: vi.fn(),
    redactFact: vi.fn(),
    charge: vi.fn(),
}));

vi.mock('../reconcile', async (importActual) => {
    const actual = await importActual<typeof import('../reconcile')>();
    return { ...actual, reconcileFacts: (...a: unknown[]) => mocks.reconcileFacts(...a) };
});
vi.mock('../quota', () => ({ checkMemoryQuota: (...a: unknown[]) => mocks.checkMemoryQuota(...a) }));
vi.mock('../embeddings', () => ({ embedForMemory: (...a: unknown[]) => mocks.embedForMemory(...a) }));
vi.mock('../redact', () => ({ redactFact: (...a: unknown[]) => mocks.redactFact(...a) }));
vi.mock('@/lib/billing/platform-pricing', () => ({ chargePlatformUsageLater: (...a: unknown[]) => mocks.charge(...a) }));

import { writeMemories } from '../writeback';

const supabase = {
    rpc: vi.fn(async (name: string) => (name === 'match_gateway_memories_for_write' ? { data: [], error: null } : { data: null, error: null })),
    from: vi.fn(() => ({
        insert: vi.fn((row: Record<string, unknown>) => ({
            select: vi.fn(() => ({ single: vi.fn(async () => ({ data: { id: 'new-id', content: row.content, importance: row.importance }, error: null })) })),
        })),
    })),
} as never;

const base = {
    supabase,
    organizationId: 'org_1',
    projectId: 'proj_1',
    tier: 'pro' as const,
    scope: 'user' as const,
    scopeKey: 'user_1',
    namespace: null,
    facts: [{ content: 'User switched to Rust', importance: 0.8 }],
};

describe('writeMemories charges memories stored', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        mocks.checkMemoryQuota.mockResolvedValue({ allowed: true, used: 1, limit: 1000 });
        mocks.redactFact.mockImplementation(async (_s: unknown, _p: string, content: string) => ({ content, redactions: 0, blocked: false }));
        mocks.embedForMemory.mockImplementation(async (_s: unknown, _p: string, _o: string, input: string | string[]) => ({
            embeddings: (Array.isArray(input) ? input : [input]).map(() => [0.1, 0.2]),
            totalTokens: 5, providerCostUsd: 0, cencoriChargeUsd: 0, markupPercentage: 0,
            model: 'gemini-embedding-001', provider: 'google',
        }));
    });

    it('charges one write for a supersede that inserts a new row', async () => {
        mocks.reconcileFacts.mockResolvedValue({
            plan: { adds: [], updates: [{ id: 'old-id', content: 'User uses Rust', importance: 0.8 }], deletes: [], noops: 0, fellBack: false },
            costUsd: 0,
        });
        await writeMemories({ ...base, billing: { reference: 'req_1', endpoint: '/v1/memory/write', apiKeyId: 'key_1' } });
        expect(mocks.charge).toHaveBeenCalledTimes(1);
        expect(mocks.charge.mock.calls[0][0]).toMatchObject({
            organizationId: 'org_1',
            meter: 'memory.writes',
            quantity: 1,
            reference: 'req_1:memory.writes',
            endpoint: '/v1/memory/write',
            projectId: 'proj_1',
            apiKeyId: 'key_1',
            tier: 'pro',
        });
    });

    it('charges nothing when reconciliation decides there is nothing new', async () => {
        mocks.reconcileFacts.mockResolvedValue({
            plan: { adds: [], updates: [], deletes: [], noops: 1, fellBack: false },
            costUsd: 0,
        });
        await writeMemories({ ...base, billing: { reference: 'req_2' } });
        expect(mocks.charge).not.toHaveBeenCalled();
    });

    it('charges nothing when the caller passes no billing', async () => {
        mocks.reconcileFacts.mockResolvedValue({
            plan: { adds: [], updates: [{ id: 'old-id', content: 'User uses Rust', importance: 0.8 }], deletes: [], noops: 0, fellBack: false },
            costUsd: 0,
        });
        await writeMemories(base);
        expect(mocks.charge).not.toHaveBeenCalled();
    });
});

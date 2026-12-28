// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
    rows: [] as Record<string, unknown>[], balance: 100, own: null as null | { row: { encrypted_key: string } },
    log: vi.fn<(...args: unknown[]) => Promise<null>>(async () => null), charge: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined), fetch: vi.fn(), ctx: {} as Record<string, unknown>,
}));

/** Enough of the database client for the one table: filters, then insert, update, delete or select. */
function db() {
    return {
        from() {
            const tests: Array<(row: Row) => boolean> = [];
            let act = (found: Row[]): unknown => found;
            const run = () => ({ data: act(h.rows.filter((row) => tests.every((test) => test(row)))), error: null });
            const query = {
                select: () => query,
                insert: (row: Row) => (act = () => void h.rows.push({ status: 'queued', upstream_id: null, charge_usd: null, error: null, settled_at: null, created_at: new Date().toISOString(), ...row }), query),
                update: (patch: Row) => (act = (found) => found.map((row) => Object.assign(row, patch)), query),
                delete: () => (act = (found) => { h.rows = h.rows.filter((row) => !found.includes(row)); }, query),
                eq: (key: string, value: unknown) => (tests.push((row) => row[key] === value), query),
                is: (key: string, value: unknown) => (tests.push((row) => row[key] === value), query),
                lt: (key: string, value: string) => (tests.push((row) => String(row[key]) < value), query),
                order: () => query, limit: () => query,
                maybeSingle: async () => { const { data } = run(); const first = (data as Row[] | undefined)?.[0]; return { data: first ? { ...first } : null, error: null }; },
                then: (done: (value: unknown) => unknown) => Promise.resolve(run()).then(done),
            };
            return query;
        },
    };
}

vi.mock('@/lib/gateway-middleware', () => ({
    validateGatewayRequest: async () => ({ success: true, context: { supabase: db(), projectId: 'p', organizationId: 'o', requestId: 'r', tier: 'pro', allowedModels: null, sponsoredModels: null, ...h.ctx } }),
    addGatewayHeaders: (response: Response) => response, handleCorsPreFlight: () => new Response(null), logGatewayRequest: h.log, incrementUsage: h.charge,
}));
vi.mock('@/lib/end-user-billing', () => ({ gateEndUser: async () => null }));
vi.mock('@/lib/gateway/input-guard', () => ({ runGatewayInputPipeline: async ({ messages }: { messages: unknown[] }) => ({ ok: true, messages }) }));
vi.mock('@/lib/credits', () => ({ getCreditsBalanceForGate: async () => h.balance }));
vi.mock('@/lib/encryption', () => ({ decryptApiKey: () => 'customer-key' }));
vi.mock('@/lib/providers/byok-store', () => ({ resolveProviderKeyRow: async () => h.own }));
vi.mock('@/lib/gateway/providers-setup', () => ({ getManagedOpenAICompatibleKey: () => 'cencori-key' }));

const upstream = (status: string, extra: Row = {}) => Response.json({ id: 'task_1', status, metadata: { billing_status: 'settled', billing_details: { actual_usage: { quantities: { tokens: '40594' } }, calculation: { cost_usd: '0.142079' } } }, ...extra });
const start = async (body: Row = {}) => {
    const { POST } = await import('@/app/api/ai/videos/route');
    const response = await POST(new Request('http://localhost/v1/videos', { method: 'POST', body: JSON.stringify({ prompt: 'Waves', model: 'seedance-2.0-mini', seconds: 4, resolution: '480p', ...body }) }) as never);
    return { status: response.status, body: await response.json() };
};
const check = async (id: string) => {
    const { GET } = await import('@/app/api/ai/videos/[id]/route');
    const response = await GET(new Request('http://localhost') as never, { params: Promise.resolve({ id }) });
    return { status: response.status, body: await response.json() };
};

describe('videos', () => {
    beforeEach(() => {
        Object.assign(h, { rows: [], balance: 100, own: null, ctx: {} });
        h.log.mockClear(); h.charge.mockClear();
        h.fetch.mockReset().mockImplementation(async () => upstream('queued'));
        vi.stubGlobal('fetch', h.fetch);
    });

    it('counts video tokens as the provider bills them', async () => {
        const { videoTokens, videoCostUsd } = await import('@/lib/video/models');
        expect(Math.abs(videoTokens('480p', 4) - 40594)).toBeLessThanOrEqual(1);
        expect(videoCostUsd('seedance-2.0-mini', '480p', 40594)).toBeCloseTo(0.142079, 6);
    });

    it('starts without a charge, then charges once when finished, however often it is asked', async () => {
        const started = await start();
        expect(started).toMatchObject({ status: 202, body: { status: 'in_progress', content_url: null } });
        expect(h.charge).not.toHaveBeenCalled();
        expect(JSON.stringify(started.body)).not.toContain('task_1');

        h.fetch.mockImplementation(async () => upstream('completed'));
        const [first] = await Promise.all([check(started.body.id), check(started.body.id)]);
        expect((await check(started.body.id)).body).toMatchObject({ status: 'completed', cost_usd: expect.closeTo(0.142079 * 1.05, 6) });
        expect(first.status).toBe(200);
        expect(h.charge).toHaveBeenCalledTimes(1);
        expect(h.charge.mock.calls[0]).toEqual([expect.objectContaining({ requestId: 'r', organizationId: 'o' }), expect.closeTo(0.142079 * 1.05, 6)]);
        expect(h.rows[0]!.request).toBeNull();
    });

    it('waits until the provider has settled its price', async () => {
        const { body } = await start();
        h.fetch.mockImplementation(async () => upstream('completed', { metadata: { billing_status: 'finalizing' } }));
        expect((await check(body.id)).body.status).toBe('in_progress');
        expect(h.charge).not.toHaveBeenCalled();
    });

    it('charges nothing for a video that failed', async () => {
        const { body } = await start();
        h.fetch.mockImplementation(async () => upstream('failed', { error: { message: 'Unsafe' } }));
        expect((await check(body.id)).body).toMatchObject({ status: 'failed', cost_usd: 0, error: { message: 'Unsafe' } });
        expect(h.charge).not.toHaveBeenCalled();
    });

    it('refuses a video the credits do not cover, counting the ones still being made', async () => {
        h.balance = 0.3;
        expect((await start()).status).toBe(202);
        expect(await start()).toMatchObject({ status: 402, body: { error: 'insufficient_credits' } });
        expect(h.rows).toHaveLength(1);
        expect(h.fetch).toHaveBeenCalledTimes(1);
    });

    it("uses the project's own key and charges nothing for it", async () => {
        h.own = { row: { encrypted_key: 'x' } };
        h.balance = 0;
        const { body } = await start();
        expect(h.fetch.mock.calls[0]![1].headers.Authorization).toBe('Bearer customer-key');
        h.fetch.mockImplementation(async () => upstream('completed'));
        expect((await check(body.id)).body).toMatchObject({ status: 'completed', cost_usd: 0 });
        expect(h.charge.mock.calls[0]![1]).toBe(0);
    });

    it('releases the hold when the provider refuses to start', async () => {
        h.fetch.mockImplementation(async () => Response.json({ error: { message: 'busy' } }, { status: 429 }));
        expect((await start()).status).toBe(429);
        expect(h.rows[0]).toMatchObject({ status: 'failed', charge_usd: 0, settled_at: expect.any(String) });
    });

    it('does not show one project the video of another', async () => {
        const { body } = await start();
        h.ctx = { projectId: 'someone-else' };
        expect((await check(body.id)).status).toBe(404);
    });

    it('settles finished videos nobody came back for', async () => {
        await start();
        h.rows[0]!.created_at = new Date(Date.now() - 3_600_000).toISOString();
        h.fetch.mockImplementation(async () => upstream('completed'));
        const { settleOpenVideos } = await import('@/lib/video/jobs');
        expect(await settleOpenVideos(db() as never)).toBe(1);
        expect(h.charge).toHaveBeenCalledTimes(1);
    });

    it.each([
        [{ prompt: '' }], [{ model: 'seedance-9' }], [{ model: 'constructor' }], [{ seconds: 3 }], [{ seconds: 16 }], [{ seconds: 4.5 }], [{ resolution: '1080p' }],
        [{ ratio: '2:1' }], [{ images: [{ url: 'http://x.com/a.png' }] }], [{ videos: ['https://x.com/a.mp4'] }], [{ audio: 'yes' }],
    ])('refuses %j before spending anything', async (body) => {
        expect((await start(body)).status).toBe(400);
        expect(h.fetch).not.toHaveBeenCalled();
    });

    it('keeps to the models a key may use', async () => {
        h.ctx = { allowedModels: ['gpt-6-luna'] };
        expect((await start()).status).toBe(403);
    });
});

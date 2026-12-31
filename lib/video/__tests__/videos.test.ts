// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
    rows: [] as Record<string, unknown>[], balance: 100, own: null as null | { row: { encrypted_key: string } },
    log: vi.fn<(...args: unknown[]) => Promise<null>>(async () => null), charge: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined), emit: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined), fetch: vi.fn(), ctx: {} as Record<string, unknown>,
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
vi.mock('@/lib/gateway/providers-setup', () => ({ getManagedOpenAICompatibleKey: (provider: string) => `cencori-${provider}` }));
vi.mock('@/lib/embedded/runs', () => ({ emitEmbeddedEvent: h.emit }));

const upstream = (status: string, extra: Row = {}) => Response.json({ id: 'task_1', status, metadata: { billing_status: 'settled', billing_details: { actual_usage: { quantities: { tokens: '40594' } }, calculation: { cost_usd: '0.142079', points: 113663 } } }, ...extra });
/** Vercel's answers: a job is accepted, then checked. */
const accepted = () => Response.json({ operation: { gatewayJobId: 'job_1' }, warnings: [] }, { status: 202 });
const sent = (call: number) => ({ url: String(h.fetch.mock.calls[call]![0]), headers: h.fetch.mock.calls[call]![1].headers as Record<string, string>, body: JSON.parse(h.fetch.mock.calls[call]![1].body as string) });
const clip = { videos: [{ url: 'https://x.com/a.mp4' }] };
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
        h.log.mockClear(); h.charge.mockClear(); h.emit.mockClear();
        h.fetch.mockReset().mockImplementation(async () => upstream('queued'));
        vi.stubGlobal('fetch', h.fetch);
    });

    it('counts video tokens as the provider bills them', async () => {
        const { videoTokens, videoCostUsd } = await import('@/lib/video/models');
        const clip = { model: 'seedance-2.0-mini', resolution: '480p', seconds: 4, audio: true, fromVideo: false } as const;
        expect(Math.abs(videoTokens('480p', 4) - 40594)).toBeLessThanOrEqual(1);
        expect(videoCostUsd(clip, 40594)).toBeCloseTo(0.142079, 6);
        // 4 seconds made from a 5.005 second clip.
        expect(Math.abs(videoTokens('480p', 9) - 90814)).toBeLessThanOrEqual(1);
        expect(videoCostUsd({ ...clip, fromVideo: true }, 90814)).toBeCloseTo(0.190709, 6);
        expect(videoCostUsd({ ...clip, model: 'veo-3.1-lite', resolution: '720p' })).toBeCloseTo(0.2, 6);
        expect(videoCostUsd({ ...clip, model: 'veo-3.1-lite', resolution: '720p', audio: false })).toBeCloseTo(0.12, 6);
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
        expect(h.log.mock.calls[0]![1]).toMatchObject({ provider: 'bai', providerCostUsd: 0.113663 });
        // One webhook too, naming the video as the API does and nothing of who made it.
        await vi.waitFor(() => expect(h.emit).toHaveBeenCalledTimes(1));
        expect(h.emit.mock.calls[0]).toEqual(['p', 'video.completed', expect.objectContaining({ video_id: started.body.id, status: 'completed' })]);
        expect(JSON.stringify(h.emit.mock.calls[0])).not.toMatch(/task_1|bai/);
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
        await vi.waitFor(() => expect(h.emit).toHaveBeenCalledWith('p', 'video.failed', expect.objectContaining({ cost_usd: 0 })));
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
        expect(h.fetch).toHaveBeenCalledTimes(2);
        expect(h.emit).not.toHaveBeenCalled();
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

    it('asks the next provider when the first is not taking jobs, then checks and charges there', async () => {
        h.fetch.mockResolvedValueOnce(Response.json({ error: { message: 'insufficient video credits' } }, { status: 402 })).mockResolvedValueOnce(accepted());
        const { status, body } = await start();
        expect(status).toBe(202);
        expect(sent(1)).toMatchObject({ url: expect.stringContaining('ai-gateway.vercel.sh'), headers: { Authorization: 'Bearer cencori-vercel', 'ai-model-id': 'bytedance/seedance-2.0-mini', 'idempotency-key': body.id }, body: { resolution: '864x496', aspectRatio: '16:9', duration: 4 } });
        expect(h.rows[0]).toMatchObject({ provider: 'vercel' });
        h.fetch.mockImplementation(async () => Response.json({ status: 'completed', videos: [], providerMetadata: { bytedance: { usage: { completion_tokens: 40594 } } } }));
        expect((await check(body.id)).body).toMatchObject({ status: 'completed', cost_usd: expect.closeTo(0.142079 * 1.05, 6) });
        expect(sent(2)).toMatchObject({ url: expect.stringMatching(/status$/), body: { operation: { gatewayJobId: 'job_1' } } });
    });

    it.each([['a refused request', async () => Response.json({ error: { message: 'bad' } }, { status: 400 })], ['a timeout', async () => { throw new DOMException('late', 'TimeoutError'); }]])('does not ask another provider after %s', async (_, answer) => {
        h.fetch.mockImplementation(answer as () => Promise<Response>);
        expect((await start()).status).toBeGreaterThanOrEqual(400);
        expect(h.fetch).toHaveBeenCalledTimes(1);
    });

    it("never falls back from a project's own key to Cencori's", async () => {
        h.own = { row: { encrypted_key: 'x' } };
        h.fetch.mockImplementation(async () => Response.json({ error: { message: 'busy' } }, { status: 429 }));
        expect((await start()).status).toBe(429);
        expect(h.fetch).toHaveBeenCalledTimes(1);
        h.fetch.mockClear().mockImplementation(async () => upstream('queued'));
        expect((await start(clip)).status).toBe(202);
        expect(sent(0)).toMatchObject({ url: 'https://api.b.ai/v1/videos', body: { content: [{}, { type: 'video_url', role: 'reference_video' }] } });
    });

    it('holds the longest reference video allowed, and charges for the one it got', async () => {
        h.fetch.mockImplementation(async () => accepted());
        const { body } = await start(clip);
        expect(sent(0)).toMatchObject({ url: expect.stringContaining('vercel'), body: { inputReferences: [{ type: 'url', url: 'https://x.com/a.mp4', mediaType: 'video/mp4' }] } });
        const held = Number(h.rows[0]!.hold_usd);
        h.fetch.mockImplementation(async () => Response.json({ status: 'completed', videos: [], providerMetadata: { bytedance: { usage: { completion_tokens: 90814 } } } }));
        const cost = (await check(body.id)).body.cost_usd;
        expect(cost).toBeCloseTo(0.190709 * 1.05, 5);
        expect(held).toBeGreaterThan(cost * 3);
        h.balance = held - 0.01;
        expect(await start(clip)).toMatchObject({ status: 402, body: { message: expect.stringContaining('30 seconds') } });
    });

    it('makes Veo by the second, more with sound, and hands over the file', async () => {
        h.fetch.mockImplementation(async () => accepted());
        const { body } = await start({ model: 'veo-3.1-lite', resolution: '720p', audio: false });
        h.fetch.mockImplementation(async () => Response.json({ status: 'completed', videos: [{ type: 'base64', data: Buffer.from('mp4!').toString('base64'), mediaType: 'video/mp4' }] }));
        expect((await check(body.id)).body).toMatchObject({ audio: false, cost_usd: expect.closeTo(0.12 * 1.05, 6) });
        expect(h.log.mock.calls[0]![1]).toMatchObject({ provider: 'google' });
        const { GET } = await import('@/app/api/ai/videos/[id]/content/route');
        const file = await GET(new Request('http://localhost') as never, { params: Promise.resolve({ id: body.id }) });
        expect([file.status, file.headers.get('content-type'), await file.text()]).toEqual([200, 'video/mp4', 'mp4!']);
    });

    it('asks B.AI when a request with inline images is too big for Vercel', async () => {
        h.fetch.mockResolvedValueOnce(Response.json({ error: { message: 'too large' } }, { status: 413 })).mockResolvedValueOnce(upstream('queued'));
        expect((await start({ ...clip, images: [{ url: 'data:image/png;base64,AAAA' }] })).status).toBe(202);
        expect(sent(0).body.inputReferences).toEqual([{ type: 'file', mediaType: 'image/png', data: 'AAAA' }, { type: 'url', url: 'https://x.com/a.mp4', mediaType: 'video/mp4' }]);
        expect(h.rows[0]).toMatchObject({ provider: 'bai' });
    });

    it('says so when a finished video is no longer kept', async () => {
        const { body } = await start();
        h.fetch.mockImplementation(async (url: string) => String(url).endsWith('/content') ? Response.json({}, { status: 404 }) : upstream('completed'));
        const { GET } = await import('@/app/api/ai/videos/[id]/content/route');
        const gone = await GET(new Request('http://localhost') as never, { params: Promise.resolve({ id: body.id }) });
        expect([gone.status, (await gone.json()).error]).toEqual([410, 'video_expired']);
    });

    it('checks no more videos once its time is up', async () => {
        await start();
        h.rows[0]!.created_at = new Date(Date.now() - 3_600_000).toISOString();
        const { settleOpenVideos } = await import('@/lib/video/jobs');
        expect(await settleOpenVideos(db() as never, Date.now() - 1)).toBe(0);
        expect(h.fetch).toHaveBeenCalledTimes(1);
    });

    it('watches a video until it is over', async () => {
        vi.useFakeTimers();
        try {
            await start();
            h.fetch.mockImplementation(async () => upstream('completed'));
            await vi.advanceTimersByTimeAsync(10_000);
            expect(h.rows[0]).toMatchObject({ status: 'completed' });
            const asked = h.fetch.mock.calls.length;
            await vi.advanceTimersByTimeAsync(60_000);
            expect(h.fetch).toHaveBeenCalledTimes(asked);
        } finally { vi.useRealTimers(); }
    });

    it.each([
        [{ prompt: '' }], [{ model: 'seedance-9' }], [{ model: 'constructor' }], [{ seconds: 3 }], [{ seconds: 16 }], [{ seconds: 4.5 }], [{ resolution: '1080p' }],
        [{ ratio: '2:1' }], [{ images: [{ url: 'http://x.com/a.png' }] }], [{ videos: ['https://x.com/a.mp4'] }], [{ videos: [{ url: 'http://x.com/a.mp4' }] }], [{ ...clip, images: [{ url: 'https://x.com/a.png', role: 'first_frame' }] }],
        [{ model: 'veo-3.1', seconds: 5, resolution: '720p' }], [{ model: 'veo-3.1', seconds: 4, resolution: '720p', images: [{ url: 'https://x.com/a.png' }] }], [{ model: 'veo-3.1', ...clip, resolution: '720p' }], [{ model: 'veo-3.1-lite', resolution: '720p', images: [{ url: 'https://x.com/a.png' }] }], [{ audio: 'yes' }],
    ])('refuses %j before spending anything', async (body) => {
        expect((await start(body)).status).toBe(400);
        expect(h.fetch).not.toHaveBeenCalled();
    });

    it('charges what Vercel says a listed model cost, once it says', async () => {
        h.fetch.mockImplementation(async () => accepted());
        const { status, body } = await start({ model: 'minimax-h3-max', seconds: 5, resolution: '480p' });
        expect(status).toBe(202);
        expect(sent(0).body).toMatchObject({ providerOptions: { minimax: { resolution: '480P' } } });
        expect(sent(0).body).not.toHaveProperty('resolution');
        const finished = (completedAt: number) => ({ status: 'completed', videos: [], providerMetadata: { gateway: { generationId: 'gen_1', asyncJob: { completedAt } } } });
        const cost = vi.fn(() => Response.json({}, { status: 404 }));
        let done = Date.now();
        h.fetch.mockImplementation(async (url: string) => String(url).includes('/generation?') ? cost() : Response.json(finished(done)));
        expect((await check(body.id)).body.status).toBe('in_progress');
        expect(h.charge).not.toHaveBeenCalled();
        cost.mockImplementation(() => Response.json({ data: { total_cost: 0.4 } }));
        expect((await check(body.id)).body).toMatchObject({ status: 'completed', cost_usd: expect.closeTo(0.42, 6) });

        // Its cost never comes: the list price, 5 seconds at $0.05.
        h.fetch.mockImplementation(async () => accepted());
        const second = await start({ model: 'minimax-h3-max', seconds: 5, resolution: '480p' });
        cost.mockImplementation(() => Response.json({}, { status: 404 }));
        done = Date.now() - 600_000;
        h.fetch.mockImplementation(async (url: string) => String(url).includes('/generation?') ? cost() : Response.json(finished(done)));
        expect((await check(second.body.id)).body).toMatchObject({ status: 'completed', cost_usd: expect.closeTo(0.25 * 1.05, 6) });
    });

    it.each([
        [{ model: 'wan-v2.6-i2v', seconds: 5, resolution: '720p' }, 'starts from an image'],
        [{ model: 'wan-v2.6-i2v', seconds: 5, resolution: '720p', images: [{ url: 'https://x.com/a.png' }] }, 'role first_frame'],
        [{ model: 'wan-v2.6-r2v', seconds: 5, resolution: '720p' }, 'at least one reference'],
        [{ model: 'wan-v2.6-r2v', seconds: 5, resolution: '720p', images: Array(4).fill({ url: 'https://x.com/a.png' }), videos: Array(2).fill({ url: 'https://x.com/a.mp4' }) }, 'up to 5 reference'],
        [{ model: 'seedance-v1.0-pro', seconds: 5, resolution: '720p', audio: true }, 'silent'],
        [{ model: 'kling-4.0', seconds: 5, resolution: '720p', audio: false }, 'always makes sound'],
        [{ model: 'kling-v2.6-t2v', seconds: 5, resolution: '720p', audio: true }, 'only at 1080p'],
    ])('says what is wrong with %j', async (body, message) => {
        expect(await start(body)).toMatchObject({ status: 400, body: { message: expect.stringContaining(message) } });
        expect(h.fetch).not.toHaveBeenCalled();
    });

    it('can price and hold every model at every size it makes', async () => {
        const { VIDEO_MODELS, videoResolutions, videoPricePerSecond } = await import('@/lib/video/models');
        const { videoHoldUsd } = await import('@/lib/video/jobs');
        for (const [model, spec] of Object.entries(VIDEO_MODELS)) {
            expect(videoPricePerSecond(model), model).toBeGreaterThan(0);
            expect(spec.seconds, model).toContain(spec.defaultSeconds);
            for (const resolution of videoResolutions(spec) as never[]) {
                expect(videoHoldUsd({ model, resolution, seconds: spec.defaultSeconds, audio: true, fromVideo: false }), model).toBeGreaterThan(0);
                if (spec.resolutionOption) expect(spec.resolutionOption.values[resolution], model).toBeTruthy();
            }
        }
    });

    it('keeps to the models a key may use', async () => {
        h.ctx = { allowedModels: ['gpt-6-luna'] };
        expect((await start()).status).toBe(403);
    });
});

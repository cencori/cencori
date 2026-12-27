// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ generate: vi.fn(), log: vi.fn(async () => undefined), key: null as null | { encrypted_key: string; is_active: boolean }, priced: [] as unknown[][] }));

vi.mock('@/lib/gateway-middleware', () => ({
    validateGatewayRequest: async () => ({ success: true, context: { supabase: db(), projectId: 'p', organizationId: 'o', requestId: 'r', tier: 'pro' } }),
    addGatewayHeaders: (response: Response) => response,
    handleCorsPreFlight: () => new Response(null),
    logGatewayRequest: h.log,
    incrementUsage: async () => undefined,
}));
vi.mock('@/lib/end-user-billing', () => ({ gateEndUser: async () => null }));
vi.mock('@/lib/gateway/input-guard', () => ({ runGatewayInputPipeline: async ({ messages }: { messages: unknown[] }) => ({ ok: true, messages, inputText: '' }) }));
vi.mock('@/lib/gateway/output-guard', () => ({ runGatewayOutputGuard: async () => ({ ok: true }) }));
vi.mock('@/lib/encryption', () => ({ decryptApiKey: () => 'customer-key' }));
vi.mock('@/lib/supabaseAdmin', () => ({ createAdminClient: () => db() }));
vi.mock('@/lib/providers/managed-openai', () => ({
    openAICaller: () => ({ client: { images: { generate: h.generate } }, upstreamModel: (model: string) => `openai/${model}` }),
}));

function db() {
    return {
        from(table: string) {
            const filters: unknown[] = [];
            const query = {
                select: () => query,
                eq: (_column: string, value: unknown) => (filters.push(value), query),
                single: async () => ({ data: h.key, error: null }),
                maybeSingle: async () => (table === 'gateway_image_pricing' && h.priced.push(filters), { data: { price_per_image: 0.053 }, error: null }),
            };
            return query;
        },
    };
}

async function ask(body: Record<string, unknown>) {
    const { POST } = await import('@/app/api/ai/images/generate/route');
    const response = await POST(new Request('http://localhost/v1/images/generations', { method: 'POST', body: JSON.stringify({ prompt: 'A cat', ...body }) }) as never);
    return { status: response.status, body: await response.json() };
}

describe('image generation', () => {
    beforeEach(() => {
        h.generate.mockReset().mockResolvedValue({ data: [{ b64_json: 'aW1n' }] });
        h.log.mockClear();
        h.key = null;
        h.priced = [];
    });

    it.each([undefined, 'gpt-image-2', 'gpt-image-1'])('runs %s on GPT Image 2, priced and reported as that', async (model) => {
        const reply = await ask({ model });
        expect(reply).toMatchObject({ status: 200, body: { model: 'gpt-image-2', provider: 'openai', images: [{ b64_json: 'aW1n' }] } });
        expect(h.generate.mock.calls[0]![0]).toMatchObject({ model: 'openai/gpt-image-2', quality: 'medium' });
        expect(h.priced[0]).toContain('gpt-image-2');
    });

    it.each(['dall-e-3', 'gpt-image-1.5', 'gpt-image-1-mini', 'imagen-3'])('says %s is retired without calling anyone', async (model) => {
        expect(await ask({ model })).toMatchObject({ status: 400, body: { error: 'model_retired' } });
        expect(h.generate).not.toHaveBeenCalled();
    });

    it.each(['high', 'hd'])('refuses %s quality before it costs anything', async (quality) => {
        expect(await ask({ quality })).toMatchObject({ status: 400, body: { error: 'unsupported_quality' } });
        expect(h.generate).not.toHaveBeenCalled();
    });

    it("asks for the project's own key for Google's image models", async () => {
        expect((await ask({ model: 'nano-banana-2' })).status).toBe(400);
        expect(h.priced[0]).toContain('gemini-3.1-flash-image');
    });

    it('reports an empty provider account honestly, and logs which model it was', async () => {
        h.generate.mockRejectedValue(new Error('429 You have no credits remaining.'));
        expect(await ask({})).toMatchObject({ status: 503, body: { error: 'provider_out_of_credits' } });
        expect(h.log.mock.calls[0]).toMatchObject([{}, { status: 'error', model: 'gpt-image-2', provider: 'openai' }]);
    });
});

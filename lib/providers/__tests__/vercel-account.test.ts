// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountRefusal } from '@/lib/providers/vercel-account';
import { vercelFetch } from '@/lib/providers/vercel-routed';

const SPENT = 'API key budget exceeded. Current spend: $8.06, limit: $7.00.';
const answer = (status: number, message: string) => vi.fn(async () => Response.json({ error: { message, type: 'x' } }, { status }));
const send = (base: ReturnType<typeof answer>) =>
    vercelFetch({ id: 'openai/gpt-5.4-nano', use: 'first' } as never, false, base as never)('https://ai-gateway.vercel.sh/v1/chat/completions', {
        method: 'POST', body: JSON.stringify({ model: 'gpt-5.4-nano', messages: [] }),
    });

describe("Vercel refusing Cencori's account", () => {
    afterEach(() => vi.restoreAllMocks());

    it.each([401, 402, 403])('keeps the reason for a %i in the logs only', async (status) => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        const response = await send(answer(status, SPENT));
        const body = await response.text();
        expect(response.status).toBe(503);
        expect(response.headers.get('x-should-retry')).toBe('false');
        expect(body).toContain('temporarily unavailable');
        expect(body).not.toMatch(/\$|spend|budget/i);
        expect(String(log.mock.calls[0])).toContain(SPENT);
    });

    it('still tells the customer what is wrong with their own request', async () => {
        const response = await send(answer(400, 'max_tokens is too large'));
        expect(response.status).toBe(400);
        expect(await response.text()).toContain('max_tokens is too large');
        expect(accountRefusal(403, 'Content violates usage guidelines')).toBeNull();
        expect(accountRefusal(429, 'Slow down')).toBeNull();
    });
});

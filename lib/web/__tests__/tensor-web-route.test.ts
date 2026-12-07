/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const state = vi.hoisted(() => ({ ctx: { requestId: 'r', projectId: 'p1', tier: 'free' } as Record<string, unknown> }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/gateway-middleware', () => ({
    handleCorsPreFlight: vi.fn(),
    validateGatewayRequest: vi.fn(async () => ({ success: true, context: state.ctx })),
    addGatewayHeaders: (res: NextResponse) => res,
    logGatewayRequest: vi.fn(async () => {}),
    incrementUsage: vi.fn(async () => {}),
}));
vi.mock('@/lib/web/live-search', () => ({
    takeWebSearchSlot: vi.fn(async () => ({ allowed: true, remaining: 1, reset: Date.now() + 30_000, limit: 20 })),
    liveWebSearch: vi.fn(async () => []),
}));
vi.mock('@/app/api/tensor/inference/v1/[...path]/route', () => ({
    POST: vi.fn(async () => NextResponse.json({ via: 'tensor' })),
}));

import { POST as search } from '@/app/api/v1/web/search/route';
import { POST as fetchPage } from '@/app/api/v1/web/fetch/route';
import { POST as crawl } from '@/app/api/v1/web/crawl/route';
import * as tensorRoute from '@/app/api/tensor/inference/v1/[...path]/route';
import * as middleware from '@/lib/gateway-middleware';
import * as liveSearch from '@/lib/web/live-search';

const request = (path: string, bearer: string, body: Record<string, unknown> = { query: 'x' }) =>
    new NextRequest(`http://localhost/api/v1/${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
    });

const TENSOR_SIGN_IN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1In0.c2ln';

describe('web tools signed with a Tensor sign-in', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        state.ctx = { requestId: 'r', projectId: 'p1', tier: 'free' };
    });

    it('search goes through Tensor\'s inference route, not the key check', async () => {
        const res = await search(request('web/search', TENSOR_SIGN_IN));
        expect(await res.json()).toEqual({ via: 'tensor' });
        expect(vi.mocked(tensorRoute.POST)).toHaveBeenCalledTimes(1);
        const [, context] = vi.mocked(tensorRoute.POST).mock.calls[0];
        expect(await context.params).toEqual({ path: ['web', 'search'] });
        expect(vi.mocked(middleware.validateGatewayRequest)).not.toHaveBeenCalled();
    });

    it('fetch goes the same way', async () => {
        await fetchPage(request('web/fetch', TENSOR_SIGN_IN, { url: 'https://example.com' }));
        const [, context] = vi.mocked(tensorRoute.POST).mock.calls[0];
        expect(await context.params).toEqual({ path: ['web', 'fetch'] });
    });

    it('a Cencori key, even one that may be revoked, gets the gateway\'s own answer', async () => {
        await search(request('web/search', 'csk_live_abc'));
        await search(request('web/search', 'ect_client_token'));
        expect(vi.mocked(tensorRoute.POST)).not.toHaveBeenCalled();
        expect(vi.mocked(middleware.validateGatewayRequest)).toHaveBeenCalledTimes(2);
    });

    it('a web tool Tensor does not offer is not forwarded', async () => {
        await crawl(request('web/crawl', TENSOR_SIGN_IN, { seeds: ['https://example.com'] }));
        expect(vi.mocked(tensorRoute.POST)).not.toHaveBeenCalled();
    });

    it('a search Tensor makes for a user takes from that user\'s allowance', async () => {
        state.ctx = { ...state.ctx, tensorUserId: 'user_1' };
        await search(request('web/search', 'csk_product_key'));
        expect(vi.mocked(liveSearch.takeWebSearchSlot)).toHaveBeenCalledWith('p1', 'free', 'user_1');
    });
});

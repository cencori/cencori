import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ row: null as Record<string, unknown> | null, updates: [] as Record<string, unknown>[] }));
vi.mock('@/lib/supabaseAdmin', () => ({
    createAdminClient: () => ({
        from: () => ({
            select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: db.row }) }) }),
            update: (patch: Record<string, unknown>) => ({
                eq: async () => {
                    db.updates.push(patch);
                    return { error: null };
                },
            }),
        }),
    }),
}));
const account = vi.hoisted(() => vi.fn());
vi.mock('@/lib/integrations/composio', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/integrations/composio')>()),
    ownerAccount: account,
}));
const webhooks = vi.hoisted(() => vi.fn());
vi.mock('@/lib/webhooks/trigger', () => ({ triggerWebhooks: webhooks }));
vi.mock('next/server', () => {
    class FakeResponse {
        constructor(readonly body: string, readonly init: { status?: number } = {}) {}
        get status() {
            return this.init.status ?? 200;
        }
    }
    return {
        NextResponse: Object.assign(FakeResponse, {
            redirect: (url: string, status: number) => ({ redirectedTo: url, status }),
        }),
    };
});

import { GET } from '@/app/api/v1/connections/managed/callback/route';

const id = '11111111-2222-3333-4444-555555555555';
const nonce = 'a'.repeat(32);
const request = (query: string) => ({ nextUrl: new URL(`https://cencori.com/api/v1/connections/managed/callback?${query}`) }) as never;

describe('managed sign-in callback', () => {
    beforeEach(() => {
        db.updates = [];
        account.mockReset();
        webhooks.mockReset();
        db.row = {
            id, project_id: 'p1', connector_slug: 'linear', status: 'pending', owner_type: 'user', tenant_id: null, external_user_id: 'u1',
            metadata: { keep: 1, managed: { toolkit: 'linear', account_id: 'ca_1', return_url: 'https://app.example/settings', nonce } },
        };
    });

    it('activates the connection when the provider says the account signed in, then sends the browser back', async () => {
        account.mockResolvedValue({ connectionId: 'ca_1', toolkit: 'linear', status: 'ACTIVE', createdAt: '' });
        const response = await GET(request(`connection=${id}&nonce=${nonce}`)) as unknown as { redirectedTo: string; status: number };
        expect(account).toHaveBeenCalledWith({ projectId: 'p1', tenantId: null, externalUserId: 'u1' }, 'ca_1');
        expect(db.updates[0]).toMatchObject({ status: 'active', last_error: null, metadata: { keep: 1, managed: { toolkit: 'linear', account_id: 'ca_1' } } });
        // The nonce is spent: the same link cannot be replayed.
        expect((db.updates[0].metadata as { managed: Record<string, unknown> }).managed).not.toHaveProperty('nonce');
        expect(webhooks).toHaveBeenCalledWith('p1', 'connection.active', { connection_id: `con_${id}`, connector: 'linear' });
        expect(response.status).toBe(302);
        expect(response.redirectedTo).toBe(`https://app.example/settings?status=connected&connection_id=con_${id}`);
    });

    it('refuses a link with the wrong nonce, without asking the provider or changing anything', async () => {
        const response = await GET(request(`connection=${id}&nonce=${'b'.repeat(32)}`)) as unknown as { status: number };
        expect(response.status).toBe(410);
        expect(account).not.toHaveBeenCalled();
        expect(db.updates).toHaveLength(0);
    });

    it('trusts the provider, not the URL: an unfinished sign-in stays pending and says so', async () => {
        account.mockResolvedValue({ connectionId: 'ca_1', toolkit: 'linear', status: 'INITIATED', createdAt: '' });
        const response = await GET(request(`connection=${id}&nonce=${nonce}&status=success`)) as unknown as { redirectedTo: string };
        expect(db.updates[0]).toMatchObject({ status: 'pending' });
        expect(webhooks).not.toHaveBeenCalled();
        expect(response.redirectedTo).toContain('status=error');
        expect(response.redirectedTo).toContain('error=sign_in_not_finished');
    });

    it('rejects malformed links outright', async () => {
        const response = await GET(request('connection=not-a-uuid&nonce=x')) as unknown as { status: number };
        expect(response.status).toBe(400);
        expect(account).not.toHaveBeenCalled();
    });
});

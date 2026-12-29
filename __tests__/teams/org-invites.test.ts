import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
    process.env.SENDBYTE_API_KEY = 'test';
    process.env.RESEND_ORG_INVITE_FROM_EMAIL = 'Cencori <team@example.com>';
    return { send: vi.fn(), invites: [] as Array<Record<string, unknown>> };
});
vi.mock('@sendbyte/node', () => ({ SendByte: class { emails = { send: h.send }; } }));
vi.mock('@/lib/supabaseServer', () => ({ createServerClient: async () => ({}) }));
vi.mock('@/lib/auth/get-auth-user', () => ({ getAuthUser: async () => ({ data: { user: { id: 'u1', email: 'owner@example.com' } }, error: null }) }));
vi.mock('@/lib/auth/admin-users', () => ({ adminUsers: { listUsers: async () => ({ data: { users: [] } }) } }));
vi.mock('@/lib/require-tier-feature', () => ({ requireTierFeatureForOrg: async () => null }));
vi.mock('@/lib/track-event', () => ({ trackEvent: () => undefined }));
vi.mock('@/lib/audit-log', () => ({ writeAuditLog: () => undefined }));
vi.mock('@/lib/supabaseAdmin', () => ({
    createAdminClient: () => ({
        from: (name: string) => {
            let row: Record<string, unknown> | null = name === 'organizations' ? { id: 'o1', name: 'Acme', owner_id: 'u1' } : null;
            if (name === 'organization_invites') row = h.invites[0] ?? null;
            const query = {
                select: () => query, eq: () => query, is: () => query, order: () => query, limit: () => query,
                insert: (value: Record<string, unknown>) => { row = { id: 'i1', invite_token: 'tok', ...value }; h.invites.push(row); return query; },
                update: (value: Record<string, unknown>) => { Object.assign(h.invites[0], value); return query; },
                single: async () => ({ data: row, error: null }),
                maybeSingle: async () => ({ data: row, error: null }),
            };
            return query;
        },
    }),
}));

import { POST } from '@/app/api/organizations/[orgSlug]/invites/route';

const invite = (role = 'member') => POST(
    new Request('https://console.cencori.com/api', { method: 'POST', body: JSON.stringify({ email: 'New@Example.com', role }) }) as never,
    { params: Promise.resolve({ orgSlug: 'acme' }) },
);

describe('inviting a member', () => {
    beforeEach(() => { h.invites.length = 0; h.send.mockReset().mockResolvedValue({ id: 'e1' }); });

    it('says so when the email could not be sent, and sends it when they are invited again', async () => {
        h.send.mockRejectedValueOnce(new Error('quota'));
        const failed = await invite();
        expect(failed.status).toBe(502);
        expect((await failed.json()).error).toContain("couldn't be sent");

        expect((await invite('admin')).status).toBe(200);
        expect(h.send).toHaveBeenCalledTimes(2);
        expect(h.invites).toHaveLength(1);
        expect(h.invites[0].role).toBe('admin');
        expect(Date.parse(h.invites[0].expires_at as string)).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    });
});

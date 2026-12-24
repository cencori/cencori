import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({ user: 'u-owner' as string | null, tables: {} as Record<string, Array<Record<string, unknown>>>, audit: [] as Array<Record<string, unknown>> }));

/** Just enough of the query builder for these routes. */
function from(table: string) {
    const filters: Array<(row: Row) => boolean> = [];
    let insert: Row | null = null;
    let update: Row | null = null;
    let remove = false;
    const run = (): Row[] => {
        const rows = (state.tables[table] ??= []);
        if (insert) { const row: Row = { id: `new-${rows.length}`, revoked_at: null, ...insert }; rows.push(row); return [row]; }
        const hit = rows.filter((row) => filters.every((f) => f(row)));
        if (update) hit.forEach((row) => Object.assign(row, update));
        if (remove) state.tables[table] = rows.filter((row) => !hit.includes(row));
        return hit;
    };
    const one = () => { const row = run()[0] ?? null; return Promise.resolve({ data: row, error: row ? null : { message: 'none' } }); };
    const q: Record<string, unknown> = {
        select: () => q, order: () => q, limit: () => q,
        eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return q; },
        is: (k: string, v: unknown) => { filters.push((r) => (r[k] ?? null) === v); return q; },
        not: (k: string, _op: string, v: unknown) => { filters.push((r) => (r[k] ?? null) !== v); return q; },
        insert: (row: Row) => { insert = row; return q; },
        update: (row: Row) => { update = row; return q; },
        delete: () => { remove = true; return q; },
        single: one,
        maybeSingle: () => Promise.resolve({ data: run()[0] ?? null, error: null }),
        then: (done: (v: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(done),
    };
    return q;
}

vi.mock('@/lib/supabaseAdmin', () => ({ createAdminClient: () => ({ from }) }));
// The signed-in person's own client sees nothing here: the routes must not depend on it for keys.
vi.mock('@/lib/supabaseServer', () => ({ createServerClient: async () => ({ from: () => { throw new Error('used the request client'); } }) }));
vi.mock('@/lib/auth/get-auth-user', () => ({ getAuthUser: async () => ({ data: { user: state.user ? { id: state.user, email: `${state.user}@x.test` } : null }, error: null }) }));
vi.mock('@/lib/auth/admin-users', () => ({ adminUsers: { getUserById: async (id: string) => ({ data: { user: { id, email: `${id}@x.test`, user_metadata: id === 'u-owner' ? { full_name: 'Olu Owner' } : {} } }, error: null }) } }));
vi.mock('@/lib/track-event', () => ({ trackEvent: () => {} }));
vi.mock('@/lib/audit-log', () => ({ writeAuditLog: (entry: Record<string, unknown>) => { state.audit.push(entry); } }));

import { GET, POST } from '@/app/api/projects/[projectId]/api-keys/route';
import { DELETE, PATCH } from '@/app/api/projects/[projectId]/api-keys/[keyId]/route';
import { PATCH as SETTINGS } from '@/app/api/projects/[projectId]/api-keys/[keyId]/settings/route';
import { GET as ACCESS } from '@/app/api/projects/[projectId]/api-keys/access/route';

const url = 'http://localhost/api/projects/p1/api-keys';
const request = (method: string, body?: unknown) => new NextRequest(url, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
const project = { params: Promise.resolve({ projectId: 'p1' }) };
const key = { params: Promise.resolve({ projectId: 'p1', keyId: 'k1' }) };

const calls: Array<[string, () => Promise<Response>, number]> = [
    ['list', () => GET(request('GET'), project), 200],
    ['create', () => POST(request('POST', { name: 'Server' }), project), 201],
    ['rename', () => SETTINGS(request('PATCH', { name: 'New name' }), key), 200],
    ['revoke', () => PATCH(request('PATCH'), key), 200],
    ['delete', () => DELETE(request('DELETE'), key), 200],
];

beforeEach(() => {
    state.audit = [];
    state.tables = {
        projects: [{ id: 'p1', organization_id: 'o1', organizations: { owner_id: 'u-owner' } }],
        organizations: [{ id: 'o1', owner_id: 'u-owner' }],
        organization_members: [
            { organization_id: 'o1', user_id: 'u-admin', role: 'admin' },
            { organization_id: 'o1', user_id: 'u-member', role: 'member' },
            { organization_id: 'o2', user_id: 'u-other-admin', role: 'admin' },
        ],
        api_keys: [{ id: 'k1', project_id: 'p1', name: 'First', key_prefix: 'csk_abcd...', key_hash: 'secret-hash', environment: 'production', revoked_at: null }],
    };
});

describe('who can manage API keys', () => {
    for (const person of ['u-owner', 'u-admin']) {
        it.each(calls)(`${person} can %s`, async (_name, call, status) => {
            state.user = person;
            expect((await call()).status).toBe(status);
        });
    }

    it.each(calls)('a member cannot %s, and is told who to ask', async (_name, call) => {
        state.user = 'u-member';
        const before = structuredClone(state.tables.api_keys);
        const response = await call();
        expect(response.status).toBe(403);
        expect((await response.json()).error).toMatch(/owners and admins/i);
        expect(state.tables.api_keys).toEqual(before);
    });

    it.each(calls)("another organization's admin cannot %s", async (_name, call) => {
        state.user = 'u-other-admin';
        const before = structuredClone(state.tables.api_keys);
        expect((await call()).status).toBe(404);
        expect(state.tables.api_keys).toEqual(before);
    });

    it('records which admin created a key, and never returns the stored hash', async () => {
        state.user = 'u-admin';
        const created = (await (await POST(request('POST', { name: 'Server' }), project)).json()).apiKey;
        expect(created.full_key).toMatch(/^csk_/);
        expect(created).not.toHaveProperty('key_hash');
        expect(state.audit[0]).toMatchObject({ action: 'created', actorId: 'u-admin', organizationId: 'o1' });
        const listed = await (await GET(request('GET'), project)).json();
        expect(JSON.stringify(listed)).not.toContain('hash');
    });

    it('names the owner and admins to a member only', async () => {
        state.user = 'u-member';
        expect(await (await ACCESS(request('GET'), project)).json()).toEqual({
            canManage: false,
            managers: [{ name: 'Olu Owner', role: 'owner' }, { name: 'u-admin@x.test', role: 'admin' }],
        });
        state.user = 'u-admin';
        expect(await (await ACCESS(request('GET'), project)).json()).toEqual({ canManage: true, managers: [] });
        state.user = 'u-other-admin';
        expect((await ACCESS(request('GET'), project)).status).toBe(404);
    });
});

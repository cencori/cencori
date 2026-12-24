import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({ user: 'u-member', writes: [] as string[] }));
const ROLES: Record<string, string> = { 'u-member': 'member', 'u-admin': 'admin' };

vi.mock('@/lib/auth/get-auth-user', () => ({ getAuthUser: async () => ({ data: { user: { id: state.user } }, error: null }) }));
vi.mock('@/lib/data/supabase-js', () => ({ createClient: () => ({}) }));
vi.mock('@/lib/supabaseAdmin', () => ({
    createAdminClient: () => ({
        from: (table: string) => {
            const filters: Record<string, unknown> = {};
            const q: Record<string, unknown> = {};
            for (const read of ['select', 'is', 'in', 'neq', 'not', 'order', 'limit', 'range']) q[read] = () => q;
            for (const write of ['insert', 'update', 'upsert', 'delete']) q[write] = () => { state.writes.push(`${write} ${table}`); return q; };
            q.eq = (key: string, value: unknown) => { filters[key] = value; return q; };
            const row = () => {
                if (table === 'projects') return { id: 'p1', organization_id: 'o1', organizations: { owner_id: 'u-owner' } };
                if (table === 'organization_members') return ROLES[filters.user_id as string] ? { id: 'm', role: ROLES[filters.user_id as string] } : null;
                if (table === 'agents') return { id: 'a1', project_id: 'p1', name: 'Host', projects: { organization_id: 'o1' }, agent_configs: [] };
                return null;
            };
            q.maybeSingle = q.single = async () => ({ data: row(), error: null });
            q.then = (done: (v: unknown) => unknown) => Promise.resolve({ data: row() ? [row()] : [], error: null, count: 0 }).then(done);
            return q;
        },
    }),
}));
vi.mock('@/lib/config-cache', async (original) => ({ ...(await original<Record<string, unknown>>()), invalidateAgentConfig: async () => {} }));

import { GET as LIST, POST } from '@/app/api/v1/agents/route';
import { DELETE, GET, PATCH } from '@/app/api/v1/agents/[agentId]/route';

const headers = { Authorization: 'Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJ0ZXN0In0.c2ln' };
const ctx = { params: Promise.resolve({ agentId: 'a1' }) };
const req = (method: string, body?: unknown) => new NextRequest('http://localhost/api/v1/agents?project_id=p1', { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });

const reads: Array<[string, () => Promise<Response>]> = [['list', () => LIST(req('GET'))], ['open', () => GET(req('GET'), ctx)]];
const changes: Array<[string, () => Promise<Response>]> = [
    ['create', () => POST(req('POST', { project_id: 'p1', name: 'New' }))],
    ['change', () => PATCH(req('PATCH', { name: 'Renamed' }), ctx)],
    ['delete', () => DELETE(req('DELETE'), ctx)],
];

beforeEach(() => { state.user = 'u-member'; state.writes = []; });

describe('/v1/agents with a signed-in session', () => {
    it.each(reads)('a member can %s agents', async (_name, call) => {
        expect((await call()).status).toBe(200);
    });
    it.each(changes)('a member cannot %s an agent', async (_name, call) => {
        const response = await call();
        expect(response.status).toBe(403);
        expect((await response.json()).error.message).toMatch(/owners and admins/);
        expect(state.writes).toEqual([]);
    });
    it.each(changes)('an outsider cannot %s an agent', async (_name, call) => {
        state.user = 'u-stranger';
        expect((await call()).status).toBe(403);
        expect(state.writes).toEqual([]);
    });
    for (const person of ['u-admin', 'u-owner']) {
        it.each(changes)(`${person} can %s an agent`, async (_name, call) => {
            state.user = person;
            await call();
            expect(state.writes.length).toBeGreaterThan(0);
        });
    }
});

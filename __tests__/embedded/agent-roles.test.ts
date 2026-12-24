import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ role: 'member', writes: [] as string[] }));

vi.mock('@/lib/require-project-access', () => ({
    requireProjectAccess: async () => ({ ok: true, userId: 'u1', organizationId: 'o1', organizationSlug: 'org', role: state.role, subscriptionTier: 'pro' }),
}));
vi.mock('@/lib/supabaseAdmin', () => ({
    createAdminClient: () => ({
        from: (table: string) => {
            const q: Record<string, unknown> = {};
            for (const read of ['select', 'eq', 'is', 'in', 'neq', 'not', 'order', 'limit']) q[read] = () => q;
            for (const write of ['insert', 'update', 'upsert', 'delete']) q[write] = () => { state.writes.push(`${write} ${table}`); return q; };
            const row = table === 'agents' ? { id: 'a1', name: 'Host' } : null;
            q.maybeSingle = q.single = async () => ({ data: row, error: null });
            q.then = (done: (v: unknown) => unknown) => Promise.resolve({ data: row ? [row] : [], error: null }).then(done);
            return q;
        },
    }),
}));
vi.mock('@/lib/integrations/composio', async (original) => ({ ...(await original<Record<string, unknown>>()), composioConfigured: () => false }));

import { GET, POST } from '@/app/api/projects/[projectId]/embedded-agents/studio/route';

const ctx = { params: Promise.resolve({ projectId: 'p1' }) };
const post = (body: unknown) => POST(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }), ctx);

const READS = ['integrations_list', 'apps_catalog'];
/** Every action the route handles, read from its source, so a new one is covered the day it's added. */
const ACTIONS = [...fs.readFileSync(path.resolve('app/api/projects/[projectId]/embedded-agents/studio/route.ts'), 'utf8').matchAll(/body\.action === '([a-z_]+)'/g)].map((match) => match[1]);
const CHANGES = [...new Set(ACTIONS)].filter((action) => ![...READS, 'app_tools'].includes(action));

beforeEach(() => { state.role = 'member'; state.writes = []; });

describe('what a member can do with agents', () => {
    it('knows the route\'s actions', () => {
        expect(CHANGES).toEqual(expect.arrayContaining(['create_agent', 'delete_agent', 'save_draft', 'save_tools', 'test_version', 'publish_version', 'set_budget']));
    });

    it('opens the agents, marked as view only', async () => {
        const response = await GET(new Request('http://localhost/x'), ctx);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ can_manage: false, agents: [{ id: 'a1' }] });
    });

    it.each(READS)('can look at %s', async (action) => {
        expect((await post({ action, agent_id: 'a1' })).status).toBe(200);
        expect(state.writes).toEqual([]);
    });

    it.each([...CHANGES, 'something_new'])('cannot %s', async (action) => {
        const response = await post({ action, agent_id: 'a1', version_id: 'v1', name: 'x' });
        expect(response.status).toBe(403);
        expect(state.writes).toEqual([]);
    });

    it('refuses a request with no action, or one that isn\'t a word', async () => {
        for (const body of [{}, null, { action: ['integrations_list'] }]) expect((await post(body)).status).toBe(403);
    });

    it.each(['owner', 'admin'])('marks agents as changeable for an %s, and lets them past the check', async (role) => {
        state.role = role;
        expect(await (await GET(new Request('http://localhost/x'), ctx)).json()).toMatchObject({ can_manage: true });
        expect((await post({ action: 'create_agent', name: '' })).status).toBe(400);
    });
});

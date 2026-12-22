import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { planBlockedAgents } from '../plan-blocked-agents';

type Row = Record<string, unknown>;

/** A database holding one project, its default plan and its agents. */
function fakeDb(opts: { billing?: boolean; plan: Row | null; agents?: Row[]; versions?: Row[] }) {
    const query = (rows: Row[]) => {
        const q: Row = { data: rows, error: null };
        for (const method of ['select', 'eq', 'not', 'in']) q[method] = () => q;
        q.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
        return q;
    };
    const tables: Record<string, Row[]> = {
        projects: [{ end_user_billing_enabled: opts.billing ?? true }],
        agents: opts.agents ?? [{ id: 'a1', name: 'Samson', stable_version_id: 'v1' }, { id: 'a2', name: 'Ada', stable_version_id: 'v2' }],
        agent_versions: opts.versions ?? [{ id: 'v1', config_json: { model: 'deepseek-v4' } }, { id: 'v2', config_json: { model: 'gpt-5.4' } }],
    };
    return { from: (table: string) => query(tables[table]), rpc: async () => ({ data: opts.plan, error: null }) } as never;
}

describe('planBlockedAgents', () => {
    it('names the agents whose model the default plan leaves out', async () => {
        expect(await planBlockedAgents(fakeDb({ plan: { name: 'Free', allowed_models: ['gpt-5.4'] } }), 'p'))
            .toEqual([{ id: 'a1', name: 'Samson', model: 'deepseek-v4', plan: 'Free' }]);
    });

    it('is empty when billing is off, there is no default plan, or the plan allows every model', async () => {
        expect(await planBlockedAgents(fakeDb({ billing: false, plan: { name: 'Free', allowed_models: ['x'] } }), 'p')).toEqual([]);
        expect(await planBlockedAgents(fakeDb({ plan: null }), 'p')).toEqual([]);
        expect(await planBlockedAgents(fakeDb({ plan: { name: null, allowed_models: null } }), 'p')).toEqual([]);
        expect(await planBlockedAgents(fakeDb({ plan: { name: 'Free', allowed_models: [] } }), 'p')).toEqual([]);
    });
});

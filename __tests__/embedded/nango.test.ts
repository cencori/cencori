import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/security/outbound-url', () => ({ safeOutboundFetch: fetchMock }));

import { agentToolSession, createConnectLink, listProjectConnections } from '@/lib/integrations/nango';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const bodyOf = (call: number) => JSON.parse(String((fetchMock.mock.calls[call][1] as RequestInit).body));

describe('Nango integrations', () => {
    beforeEach(() => {
        process.env.NANGO_SECRET_KEY = 'test-key';
        fetchMock.mockReset();
    });

    it('tags connections with the project and their owner, and only shows the project its own', async () => {
        fetchMock.mockResolvedValueOnce(json({ data: { token: 't', connect_link: 'https://connect.nango.dev/?session_token=t', expires_at: 'x' } }));
        expect((await createConnectLink('proj_1', 'google-calendar', 'agent_a')).url).toBe('https://connect.nango.dev/?session_token=t');
        expect(bodyOf(0)).toEqual({ tags: { cencori_project: 'proj_1', cencori_owner: 'agent_a' }, allowed_integrations: ['google-calendar'] });

        fetchMock.mockResolvedValueOnce(json({ connections: [
            { connection_id: 'c1', provider_config_key: 'google-calendar', provider: 'google-calendar', created: '2026-10-25', tags: { cencori_project: 'proj_1', cencori_owner: 'agent_a' } },
            { connection_id: 'c2', provider_config_key: 'instagram', provider: 'instagram', created: '2026-10-25', tags: { cencori_project: 'other' }, errors: [] },
            { connection_id: 'c3', provider_config_key: 'whatsapp-business', provider: 'whatsapp-business', created: '2026-10-25', tags: { cencori_project: 'proj_1' }, errors: [{ type: 'auth' }] },
        ] }));
        const connections = await listProjectConnections('proj_1');
        expect(String(fetchMock.mock.calls[1][0])).toContain('tags%5Bcencori_project%5D=proj_1');
        expect(connections).toEqual([
            { connectionId: 'c1', integration: 'google-calendar', provider: 'google-calendar', createdAt: '2026-10-25', broken: false, owner: 'agent_a' },
            // Made before owners: no owner.
            { connectionId: 'c3', integration: 'whatsapp-business', provider: 'whatsapp-business', createdAt: '2026-10-25', broken: true, owner: null },
        ]);
    });

    it('pins a session to the agent\'s own connection and its switched-on tools, and reuses it', async () => {
        const listing = json({ connections: [
            { connection_id: 'conn_a', provider_config_key: 'google-calendar', provider: 'google-calendar', created: '2026-12-01', tags: { cencori_project: 'proj_reuse', cencori_owner: 'agent_a' } },
            { connection_id: 'conn_b', provider_config_key: 'google-calendar', provider: 'google-calendar', created: '2026-12-01', tags: { cencori_project: 'proj_reuse', cencori_owner: 'agent_b' } },
        ] });
        fetchMock.mockImplementation(async (url: string) => (String(url).includes('/connections')
            ? listing.clone()
            : json({ data: { session_token: 'nango_agent_session_1', mcp_url: 'https://api.nango.dev/session/s1/mcp' } })));
        const app = { integration: 'google-calendar', connectionId: 'conn_a', agentId: 'agent_a', tools: ['google-calendar__list-events', 'google-calendar__create-event'] };
        const session = await agentToolSession('proj_reuse', app);
        expect(session).toMatchObject({ mcpUrl: 'https://api.nango.dev/session/s1/mcp', token: 'nango_agent_session_1' });
        expect(bodyOf(1)).toEqual({
            tenant: { connections: { pinned: [{ integration_id: 'google-calendar', connection_id: 'conn_a' }] } },
            toolset: { 'google-calendar': { allow: { tools: ['list-events', 'create-event'] } } },
            pinned_tools: { 'google-calendar': ['list-events', 'create-event'] },
            meta_tools: { nango_tool_search: false, nango_execute: false, nango_proxy: false },
            expires_in: '1h',
        });
        await agentToolSession('proj_reuse', { ...app, tools: ['google-calendar__create-event', 'google-calendar__list-events'] });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        await agentToolSession('proj_reuse', app, { force: true });
        expect(fetchMock).toHaveBeenCalledTimes(4);
        // Agent A can't use agent B's connection, even with its id.
        await expect(agentToolSession('proj_reuse', { ...app, connectionId: 'conn_b' })).rejects.toThrow(/isn't connected for this agent/);
        // Nor can a connection from another project be pinned.
        await expect(agentToolSession('proj_reuse', { ...app, connectionId: 'conn_elsewhere' })).rejects.toThrow(/isn't connected for this agent/);
    });

    it('pins an agent from before owners to the project\'s ownerless connection, never another agent\'s', async () => {
        fetchMock
            .mockResolvedValueOnce(json({ connections: [
                { connection_id: 'old', provider_config_key: 'google-calendar', provider: 'google-calendar', created: '2026-10-01', tags: { cencori_project: 'proj_legacy' } },
                { connection_id: 'b_own', provider_config_key: 'google-calendar', provider: 'google-calendar', created: '2026-12-01', tags: { cencori_project: 'proj_legacy', cencori_owner: 'agent_b' } },
            ] }))
            .mockResolvedValueOnce(json({ data: { session_token: 's', mcp_url: 'https://api.nango.dev/session/s2/mcp' } }));
        await agentToolSession('proj_legacy', { integration: 'google-calendar', tools: ['google-calendar__list-events'] });
        expect(bodyOf(1).tenant).toEqual({ connections: { pinned: [{ integration_id: 'google-calendar', connection_id: 'old' }] } });
    });

    it('explains a missing key instead of calling out', async () => {
        delete process.env.NANGO_SECRET_KEY;
        await expect(createConnectLink('p', 'x')).rejects.toThrow(/NANGO_SECRET_KEY/);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

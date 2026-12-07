import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/security/outbound-url', () => ({ safeOutboundFetch: fetchMock }));
vi.mock('@/lib/integrations/shared-cache', () => ({ cacheGet: async () => null, cacheSet: async () => undefined }));

import { appAuth, appKeyFields, connectAgentAppWithKey, executeAgentAppTool, listAgentAppConnections, listComposioApps } from '@/lib/integrations/composio';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const bodyOf = (call: number) => JSON.parse(String((fetchMock.mock.calls[call][1] as RequestInit).body));
const urlOf = (call: number) => String(fetchMock.mock.calls[call][0]);

describe('Composio apps for agents', () => {
    beforeEach(() => {
        process.env.COMPOSIO_API_KEY = 'test-key';
        fetchMock.mockReset();
    });

    it('works out how each app is connected, and leaves out apps that need an OAuth app of our own', () => {
        expect(appAuth({ no_auth: true })).toEqual({ auth: 'none' });
        expect(appAuth({ auth_schemes: ['OAUTH2'], composio_managed_auth_schemes: ['OAUTH2'] })).toEqual({ auth: 'managed' });
        expect(appAuth({ auth_schemes: ['OAUTH2', 'API_KEY'], composio_managed_auth_schemes: [] })).toEqual({ auth: 'key', scheme: 'API_KEY' });
        expect(appAuth({ auth_schemes: ['BEARER_TOKEN', 'BASIC'] })).toEqual({ auth: 'key', scheme: 'BEARER_TOKEN' });
        expect(appAuth({ auth_schemes: ['DCR_OAUTH'] })).toEqual({ auth: 'managed', scheme: 'DCR_OAUTH' });
        expect(appAuth({ auth_schemes: ['OAUTH2', 'S2S_OAUTH2'], composio_managed_auth_schemes: [] })).toBeNull();
    });

    it('connects a key app with what was typed into our form, and only the fields the app asks for', async () => {
        const app = { id: 'highlevel_location', name: 'HighLevel', logo: null, description: '', categories: [], tools: 1, auth: 'key' as const, scheme: 'BEARER_TOKEN' };
        fetchMock.mockResolvedValueOnce(json({ auth_config_details: [{ mode: 'BEARER_TOKEN', fields: { connected_account_initiation: { required: [
            { name: 'token', displayName: 'Bearer Token', is_secret: true },
            { name: 'generic_id', displayName: 'Location ID', is_secret: false },
        ], optional: [] } } }] }));
        expect((await appKeyFields(app)).map((field) => [field.name, field.secret, field.required])).toEqual([['token', true, true], ['generic_id', false, true]]);
        await expect(connectAgentAppWithKey('agent-1', app, { token: 't' })).rejects.toThrow('Enter the Location ID.');
        fetchMock
            .mockResolvedValueOnce(json({ items: [{ id: 'ac_key', toolkit: { slug: 'highlevel_location' }, auth_scheme: 'BEARER_TOKEN', is_composio_managed: false }] }))
            .mockResolvedValueOnce(json({ id: 'ca_key' }));
        expect(await connectAgentAppWithKey('agent-1', app, { token: ' t ', generic_id: 'loc', extra: 'dropped' })).toEqual({ connectionId: 'ca_key' });
        const sent = bodyOf(fetchMock.mock.calls.length - 1);
        expect(sent).toEqual({ auth_config: { id: 'ac_key' }, connection: { user_id: 'agent:agent-1', state: { authScheme: 'BEARER_TOKEN', val: { status: 'ACTIVE', token: 't', generic_id: 'loc' } } } });
    });

    it('lists every page of the catalog, keeping apps with tools an agent can connect today', async () => {
        fetchMock
            .mockResolvedValueOnce(json({ items: [
                { slug: 'googlecalendar', name: 'Google Calendar', auth_schemes: ['OAUTH2'], composio_managed_auth_schemes: ['OAUTH2'], meta: { tools_count: 47, logo: 'l', description: 'Calendar', categories: [{ name: 'scheduling & booking' }] } },
                { slug: 'shopify', name: 'Shopify', auth_schemes: ['OAUTH2'], composio_managed_auth_schemes: [], meta: { tools_count: 386 } },
                { slug: 'empty', name: 'Empty', no_auth: true, meta: { tools_count: 0 } },
            ], next_cursor: 'p2' }))
            .mockResolvedValueOnce(json({ items: [
                { slug: 'paystack', name: 'Paystack', auth_schemes: ['API_KEY'], meta: { tools_count: 112, categories: [{ name: 'payment processing' }] } },
            ], next_cursor: null }));
        const apps = await listComposioApps();
        expect(urlOf(1)).toContain('cursor=p2');
        expect(apps.map((app) => [app.id, app.auth, app.tools])).toEqual([['googlecalendar', 'managed', 47], ['paystack', 'key', 112]]);
        expect(apps[0].categories).toEqual(['scheduling & booking']);
    });

    it('lists only the agent\'s own connections', async () => {
        fetchMock.mockResolvedValueOnce(json({ items: [
            { id: 'ca_1', status: 'ACTIVE', toolkit: { slug: 'gmail' }, created_at: '2026-12-01' },
            { id: 'ca_other', status: 'ACTIVE', user_id: 'agent:b', toolkit: { slug: 'gmail' }, created_at: '2026-12-02' },
        ] }));
        const connections = await listAgentAppConnections('a');
        expect(urlOf(0)).toContain('user_ids=agent%3Aa');
        expect(connections.map((c) => c.connectionId)).toEqual(['ca_1']);
    });

    it('runs a tool on the agent\'s own connection, and refuses one that isn\'t the agent\'s', async () => {
        fetchMock
            .mockResolvedValueOnce(json({ items: [{ id: 'ca_1', status: 'ACTIVE', toolkit: { slug: 'gmail' } }] }))
            .mockResolvedValueOnce(json({ data: { messages: [] }, successful: true, error: null }));
        const result = await executeAgentAppTool({ agentId: 'a', toolkit: 'gmail', connectionId: 'ca_1', tool: 'GMAIL_FETCH_EMAILS', version: '20261101_00', args: { max: 5 } });
        expect(result).toEqual({ ok: true, data: { messages: [] }, error: null });
        expect(urlOf(0)).toContain('connected_account_ids=ca_1');
        expect(bodyOf(1)).toEqual({ user_id: 'agent:a', connected_account_id: 'ca_1', arguments: { max: 5 }, version: '20261101_00' });

        // Agent B's connection isn't found under agent A, so nothing runs.
        fetchMock.mockReset();
        fetchMock.mockResolvedValueOnce(json({ items: [] }));
        await expect(executeAgentAppTool({ agentId: 'a', toolkit: 'gmail', connectionId: 'ca_b', tool: 'GMAIL_FETCH_EMAILS', args: {} })).rejects.toMatchObject({ status: 403 });
        expect(fetchMock).toHaveBeenCalledTimes(1);

        // Nor does a connection to another app.
        fetchMock.mockReset();
        fetchMock.mockResolvedValueOnce(json({ items: [{ id: 'ca_2', status: 'ACTIVE', toolkit: { slug: 'slack' } }] }));
        await expect(executeAgentAppTool({ agentId: 'a', toolkit: 'gmail', connectionId: 'ca_2', tool: 'GMAIL_FETCH_EMAILS', args: {} })).rejects.toMatchObject({ status: 403 });
    });

    it('runs apps that need no sign-in without a connection', async () => {
        fetchMock.mockResolvedValueOnce(json({ data: { title: 'Y' }, successful: true }));
        await executeAgentAppTool({ agentId: 'a', toolkit: 'hackernews', tool: 'HACKERNEWS_GET_ITEM_WITH_ID', args: { item_id: '1' } });
        expect(bodyOf(0)).toEqual({ user_id: 'agent:a', arguments: { item_id: '1' }, version: 'latest' });
    });
});

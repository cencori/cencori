import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const composio = vi.hoisted(() => ({ execute: vi.fn(), tools: vi.fn(), apps: vi.fn() }));
vi.mock('@/lib/integrations/composio', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/integrations/composio')>()),
    executeOwnerTool: composio.execute,
    listComposioTools: composio.tools,
    listComposioApps: composio.apps,
}));
vi.mock('@/lib/supabaseAdmin', () => ({
    createAdminClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { subscription_tier: 'pro' } }) }) }) }) }),
}));
const credits = vi.hoisted(() => ({ balance: vi.fn(), charge: vi.fn() }));
vi.mock('@/lib/credits', () => ({ getCreditsBalanceForGate: credits.balance, isCreditBalanceExhausted: (b: number) => b < 0.01 }));
vi.mock('@/lib/project-credit-billing', () => ({ shouldEnforceProjectCredits: (tier: string) => tier !== 'enterprise', chargeProjectUsageCredits: credits.charge }));

import { ownerUser } from '@/lib/integrations/composio';
import { connectionOwner, managedOperationName, managedOperations, runManagedTool } from '@/lib/embedded/managed-connectors';
import { classifyConnectorOp, connectorHostedToolName, connectorManifestTools, parseConnectorHostedToolName } from '@/lib/embedded/connector-ops';
import { catalogAuthType, catalogSlug, syncManagedCatalog } from '@/lib/connectors/catalog-sync';
import { publicConnector } from '@/lib/connectors/catalog-view';

const slackTools = {
    version: '20261201_00',
    tools: [
        { name: 'SLACK_LIST_CHANNELS', description: 'List channels', inputSchema: { type: 'object' }, readOnly: true, destructive: false, important: true },
        { name: 'SLACK_SEND_MESSAGE', description: 'Send a message', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, readOnly: false, destructive: false, important: true },
        { name: 'SLACK_DELETE_A_MESSAGE_FROM_A_CHAT_CHANNEL_AND_ITS_THREAD', description: 'Delete', inputSchema: { type: 'object' }, readOnly: false, destructive: true, important: false },
    ],
};

describe('managed connector tools', () => {
    beforeEach(() => {
        composio.tools.mockReset().mockResolvedValue(slackTools);
    });

    it('names tools as grants and hosted names can hold them, long ones shortened stably', () => {
        expect(managedOperationName('SLACK_SEND_MESSAGE')).toBe('slack_send_message');
        const long = managedOperationName('SLACK_DELETE_A_MESSAGE_FROM_A_CHAT_CHANNEL_AND_ITS_THREAD');
        expect(long).toHaveLength(40);
        expect(long).toBe(managedOperationName('SLACK_DELETE_A_MESSAGE_FROM_A_CHAT_CHANNEL_AND_ITS_THREAD'));
        // Survives the round trip through a hosted tool name, which caps the operation at 40.
        const hosted = connectorHostedToolName('11111111-2222-3333-4444-555555555555', long);
        expect(parseConnectorHostedToolName(hosted)?.op).toBe(long);
    });

    it('turns each tool’s own risk hints into the approval ladder', async () => {
        const { operations, version } = await managedOperations('slack');
        expect(version).toBe('20261201_00');
        const risk = Object.fromEntries(operations.map((op) => [op.managed?.tool, classifyConnectorOp(op.method)]));
        expect(risk.SLACK_LIST_CHANNELS).toEqual({ risk: 'read', approval: 'auto' });
        expect(risk.SLACK_SEND_MESSAGE).toEqual({ risk: 'write', approval: 'required' });
        expect(risk.SLACK_DELETE_A_MESSAGE_FROM_A_CHAT_CHANNEL_AND_ITS_THREAD).toEqual({ risk: 'destructive', approval: 'required' });
    });

    it('offers the app’s most-used tools to a grant that names none, and exactly the named ones otherwise', async () => {
        const { operations } = await managedOperations('slack');
        const id = '11111111-2222-3333-4444-555555555555';
        const snapshots = new Map([[id, {
            id, slug: 'slack', baseUrl: null, operations,
            managed: { state: { toolkit: 'slack', account_id: 'ca_1' }, owner: { projectId: 'p' }, version: null },
        }]]);
        const all = connectorManifestTools([{ connection_id: `con_${id}` }], snapshots);
        expect(all.map((t) => t.function.name)).toEqual([
            connectorHostedToolName(id, 'slack_list_channels'),
            connectorHostedToolName(id, 'slack_send_message'),
        ]);
        expect(all[1].needsApproval).toBe(true);
        const named = connectorManifestTools([{ connection_id: id, operations: [managedOperationName('SLACK_DELETE_A_MESSAGE_FROM_A_CHAT_CHANNEL_AND_ITS_THREAD')] }], snapshots);
        expect(named).toHaveLength(1);
    });
});

describe('connection owners', () => {
    it('keeps a project, its tenants and their users apart', () => {
        const platform = connectionOwner({ project_id: 'p1', owner_type: 'platform', tenant_id: 't1', external_user_id: 'u1' });
        const tenant = connectionOwner({ project_id: 'p1', owner_type: 'tenant', tenant_id: 't1' });
        const user = connectionOwner({ project_id: 'p1', owner_type: 'user', tenant_id: 't1', external_user_id: 'u1' });
        const projectUser = connectionOwner({ project_id: 'p1', owner_type: 'user', external_user_id: 'u1' });
        const ids = [platform, tenant, user, projectUser].map(ownerUser);
        expect(new Set(ids).size).toBe(4);
        expect(ownerUser(platform)).toBe('conn:p1');
        expect(ownerUser(user)).toBe('conn:p1|t:t1|u:u1');
    });
});

describe('running a managed tool', () => {
    const state = { toolkit: 'slack', account_id: 'ca_1' };
    const owner = { projectId: 'p1', tenantId: 't1', externalUserId: 'u1' };

    beforeEach(() => {
        composio.execute.mockReset();
        credits.balance.mockReset().mockResolvedValue(10);
        credits.charge.mockReset().mockResolvedValue(true);
    });

    it('runs it on the owner’s account and charges the call at cost plus markup, once per reference', async () => {
        composio.execute.mockResolvedValue({ ok: true, data: { ok: true, ts: '1' }, error: null });
        const out = await runManagedTool({ organizationId: 'org_1', owner, state, tool: 'SLACK_SEND_MESSAGE', version: 'v1', args: { text: 'hi' }, reference: 'action:a1' });
        expect(out).toEqual({ ok: true, data: { ok: true, ts: '1' } });
        expect(composio.execute).toHaveBeenCalledWith({ owner, toolkit: 'slack', accountId: 'ca_1', tool: 'SLACK_SEND_MESSAGE', version: 'v1', args: { text: 'hi' } });
        expect(credits.charge).toHaveBeenCalledWith('org_1', 'pro', expect.closeTo(0.00525, 8), 'connectors/slack', 'action:a1');
    });

    it('charges nothing when the tool fails, and says why', async () => {
        composio.execute.mockResolvedValue({ ok: false, data: null, error: 'channel_not_found' });
        const out = await runManagedTool({ organizationId: 'org_1', owner, state, tool: 'SLACK_SEND_MESSAGE', args: {} });
        expect(out).toEqual({ ok: false, error: 'channel_not_found' });
        expect(credits.charge).not.toHaveBeenCalled();
    });

    it('refuses with an empty balance, without running the tool', async () => {
        credits.balance.mockResolvedValue(0);
        const out = await runManagedTool({ organizationId: 'org_1', owner, state, tool: 'SLACK_SEND_MESSAGE', args: {} });
        expect(out.ok).toBe(false);
        expect(composio.execute).not.toHaveBeenCalled();
    });

    it('reports an account that is not the owner’s, or signed out, as needing sign-in', async () => {
        composio.execute.mockRejectedValue(Object.assign(new Error('signed_out'), { status: 403 }));
        const out = await runManagedTool({ organizationId: 'org_1', owner, state, tool: 'SLACK_SEND_MESSAGE', args: {} });
        expect(out).toMatchObject({ ok: false, signedOut: true });
    });
});

/** Just enough of a Supabase client for the sync: select/range, update/eq/in/not, upsert. */
function fakeCatalog(rows: Array<Record<string, unknown>>) {
    const calls: { upserts: Record<string, unknown>[]; updates: Array<{ patch: Record<string, unknown>; where: unknown }> } = { upserts: [], updates: [] };
    const db = {
        from: () => ({
            select: () => ({ order: () => ({ range: async () => ({ data: rows, error: null }) }) }),
            upsert: async (batch: Record<string, unknown>[]) => {
                calls.upserts.push(...batch);
                return { error: null };
            },
            update: (patch: Record<string, unknown>) => {
                const chain = {
                    eq: async (_column: string, value: unknown) => {
                        calls.updates.push({ patch, where: value });
                        return { error: null };
                    },
                    in: (_column: string, values: unknown) => {
                        const result = Promise.resolve({ error: null });
                        calls.updates.push({ patch, where: values });
                        return Object.assign(result, { not: async () => ({ error: null }) });
                    },
                };
                return chain;
            },
        }),
    };
    return { db, calls };
}

describe('catalog sync', () => {
    it('makes slugs and auth types the catalog accepts', () => {
        expect(catalogSlug('google_calendar')).toBe('google-calendar');
        expect(catalogAuthType({ auth: 'managed' })).toBe('oauth2');
        expect(catalogAuthType({ auth: 'key' })).toBe('api_key');
        expect(catalogAuthType({ auth: 'none' })).toBe('none');
    });

    it('adds managed sign-in to a curated row without replacing it, adds new apps, disables apps gone', async () => {
        composio.apps.mockResolvedValue([
            { id: 'slack', name: 'Slack', logo: 'https://logo/slack.png', description: 'Team chat', categories: ['communication'], tools: 150, auth: 'managed' },
            { id: 'linear', name: 'Linear', logo: null, description: 'Issues', categories: ['productivity'], tools: 40, auth: 'managed' },
            { id: 'weather_api', name: 'Weather', logo: null, description: '', categories: [], tools: 3, auth: 'key', scheme: 'API_KEY' },
        ]);
        const { db, calls } = fakeCatalog([
            { slug: 'slack', source: 'cencori', description: 'Curated Slack', logo_url: null },
            { slug: 'old-app', source: 'composio', description: null, logo_url: null },
        ]);
        const result = await syncManagedCatalog(db);
        expect(result).toEqual({ apps: 3, added_or_updated: 2, curated: 1, disabled: 1 });

        const slack = calls.updates.find((u) => u.where === 'slack')!.patch;
        expect(slack).toMatchObject({ composio_toolkit: 'slack', composio_auth: 'managed', logo_url: 'https://logo/slack.png' });
        // A curated row keeps its own name, description and source.
        expect(slack).not.toHaveProperty('name');
        expect(slack).not.toHaveProperty('description');
        expect(slack).not.toHaveProperty('source');

        expect(calls.upserts.map((row) => row.slug)).toEqual(['linear', 'weather-api']);
        expect(calls.upserts[1]).toMatchObject({ source: 'composio', auth_type: 'api_key', composio_toolkit: 'weather_api', composio_scheme: 'API_KEY' });
        expect(calls.updates.find((u) => Array.isArray(u.where) && (u.where as string[]).includes('old-app'))?.patch).toEqual({ status: 'disabled' });
    });

    it('changes nothing when the catalog comes back empty', async () => {
        composio.apps.mockResolvedValue([]);
        const { db, calls } = fakeCatalog([{ slug: 'old-app', source: 'composio', description: null, logo_url: null }]);
        await expect(syncManagedCatalog(db)).rejects.toThrow(/empty/);
        expect(calls.updates).toHaveLength(0);
    });
});

describe('the catalog as customers see it', () => {
    const before = process.env.COMPOSIO_API_KEY;
    afterEach(() => {
        if (before === undefined) delete process.env.COMPOSIO_API_KEY;
        else process.env.COMPOSIO_API_KEY = before;
    });

    it('says managed sign-in is available and never shows the internal columns', () => {
        process.env.COMPOSIO_API_KEY = 'key';
        const shown = publicConnector({ slug: 'linear', name: 'Linear', categories: null, managed_auth: false, composio_toolkit: 'linear' });
        expect(shown).toEqual({ slug: 'linear', name: 'Linear', categories: [], managed_auth: true });
    });

    it('does not promise managed sign-in where this server has none', () => {
        delete process.env.COMPOSIO_API_KEY;
        expect(publicConnector({ slug: 'linear', name: 'Linear', managed_auth: false, composio_toolkit: 'linear' }).managed_auth).toBe(false);
    });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

const oauth = vi.hoisted(() => ({
    discoverMcpAuth: vi.fn(),
    registerMcpClient: vi.fn(),
    tokenRequest: vi.fn(),
}));
vi.mock('@/lib/embedded/mcp-oauth', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/embedded/mcp-oauth')>()),
    ...oauth,
}));
const mcp = vi.hoisted(() => ({ discoverMcpTools: vi.fn(), callMcpTool: vi.fn() }));
vi.mock('@/lib/embedded/mcp', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/embedded/mcp')>()),
    ...mcp,
}));
vi.mock('@/lib/tensor-memory', () => ({ memoryHome: async () => ({ organizationId: 'org_t', projectId: 'proj_t', settings: {} }) }));

import {
    finishRemoteConnection,
    remoteOperation,
    remoteOperations,
    remoteResultData,
    runRemoteTool,
    startRemoteConnection,
} from '@/lib/tensor-remote-connectors';
import { runTensorTool } from '@/lib/tensor-connectors';
import { decryptApiKey, encryptApiKey } from '@/lib/encryption';

type Row = Record<string, unknown>;

/** Just enough of the admin client for tool_connections: filters by eq, insert, update. */
function fakeDb(rows: Row[] = []) {
    const table = (name: string) => {
        const filters: Array<[string, unknown]> = [];
        let patch: Row | null = null;
        let inserted: Row | null = null;
        const matching = () => rows.filter((row) => filters.every(([key, value]) => (Array.isArray(value) ? value.includes(row[key]) : row[key] === value)));
        const chain: Record<string, unknown> = {
            select: () => chain,
            eq: (key: string, value: unknown) => { filters.push([key, value]); return chain; },
            is: (key: string, value: unknown) => { filters.push([key, value]); return chain; },
            in: (key: string, values: unknown[]) => { filters.push([key, values]); return chain; },
            order: () => chain,
            limit: () => chain,
            insert: (row: Row) => { inserted = { id: `00000000-0000-4000-8000-00000000000${rows.length + 1}`, ...row }; rows.push(inserted); return chain; },
            update: (values: Row) => { patch = values; return chain; },
            maybeSingle: async () => ({ data: matching()[0] ?? null, error: null }),
            single: async () => ({ data: inserted ?? matching()[0] ?? null, error: null }),
            then: (resolve: (value: unknown) => void) => {
                if (patch) for (const row of matching()) Object.assign(row, patch);
                resolve({ data: patch ? null : matching(), error: null });
            },
        };
        void name;
        return chain;
    };
    return { rows, client: { from: table, rpc: vi.fn(async () => ({ data: { allowed: true }, error: null })) } as never };
}

const discovery = {
    resource: 'https://api.metrifox.com/mcp',
    server: {
        issuer: 'https://api.metrifox.com',
        authorizationEndpoint: 'https://api.metrifox.com/mcp/oauth/authorize',
        tokenEndpoint: 'https://api.metrifox.com/mcp/oauth/token',
        registrationEndpoint: 'https://api.metrifox.com/mcp/oauth/register',
        scopes: ['read', 'write'],
    },
};
const metrifox = { id: 'conn-metrifox', slug: 'metrifox', name: 'Metrifox', mcp_url: 'https://api.metrifox.com/mcp' };

describe('apps with their own MCP server, for Tensor users', () => {
    beforeEach(() => {
        Object.values(oauth).forEach((fn) => fn.mockReset());
        Object.values(mcp).forEach((fn) => fn.mockReset());
        oauth.discoverMcpAuth.mockResolvedValue(discovery);
        oauth.registerMcpClient.mockResolvedValue({ clientId: 'client_1', clientSecret: null });
    });

    it('signs in with PKCE, keeps the tokens sealed, and forgets the verifier', async () => {
        const db = fakeDb();
        const started = await startRemoteConnection(db.client, { projectId: 'proj_t', organizationId: 'org_t', userId: 'user_1', connector: metrifox, returnUrl: null });
        const url = new URL(started.authorizeUrl);
        expect(url.origin + url.pathname).toBe('https://api.metrifox.com/mcp/oauth/authorize');
        expect(url.searchParams.get('code_challenge_method')).toBe('S256');
        expect(url.searchParams.get('redirect_uri')).toMatch(/\/api\/tensor\/connectors\/callback$/);
        expect(url.searchParams.get('resource')).toBe('https://api.metrifox.com/mcp');
        const state = url.searchParams.get('state')!;
        expect(state.startsWith(`${started.connectionId}.`)).toBe(true);
        expect(db.rows[0]).toMatchObject({ status: 'pending', connector_slug: 'metrifox', owner_type: 'user', external_user_id: 'user_1' });

        oauth.tokenRequest.mockResolvedValue({ access_token: 'at_1', refresh_token: 'rt_1', expires_in: 3600 });
        const done = await finishRemoteConnection(db.client, 'org_t', { state, code: 'code_1', error: null });
        expect(done).toMatchObject({ ok: true, slug: 'metrifox' });
        const params = oauth.tokenRequest.mock.calls[0][1];
        expect(params).toMatchObject({ grant_type: 'authorization_code', code: 'code_1', client_id: 'client_1' });
        expect(params.code_verifier).toBeTruthy();
        const row = db.rows[0] as Row & { metadata: { remote: Row } };
        expect(row.status).toBe('active');
        expect(decryptApiKey(row.encrypted_access_ref as string, 'org_t')).toBe('at_1');
        expect(row.metadata.remote.verifier_encrypted).toBeUndefined();
        expect(row.metadata.remote.nonce).toBeUndefined();

        // The same link cannot be used twice.
        const again = await finishRemoteConnection(db.client, 'org_t', { state, code: 'code_1', error: null });
        expect(again.ok).toBe(false);
    });

    it('renews a connection that ended instead of adding another, and never takes over one of their own servers', async () => {
        const mine = { project_id: 'proj_t', owner_type: 'user', tenant_id: null, external_user_id: 'user_1', connector_slug: 'metrifox', status: 'expired' };
        const remote = { url: metrifox.mcp_url, token_endpoint: 'https://t', client_id: 'c' };
        const db = fakeDb([
            { ...mine, id: 'own', metadata: { remote: { ...remote, custom: { name: 'Metrifox', auth: 'oauth' } } } },
            { ...mine, id: 'ended', metadata: { remote }, encrypted_access_ref: 'old' },
        ]);
        const started = await startRemoteConnection(db.client, { projectId: 'proj_t', organizationId: 'org_t', userId: 'user_1', connector: metrifox, returnUrl: null });
        expect(started.connectionId).toBe('ended');
        expect(db.rows).toHaveLength(2);
        expect(db.rows[1]).toMatchObject({ status: 'pending', encrypted_access_ref: null });
        expect(db.rows[0]).toMatchObject({ status: 'expired' });
    });

    it('turns away a state with the wrong nonce', async () => {
        const db = fakeDb();
        const started = await startRemoteConnection(db.client, { projectId: 'proj_t', organizationId: 'org_t', userId: 'user_1', connector: metrifox, returnUrl: null });
        const out = await finishRemoteConnection(db.client, 'org_t', { state: `${started.connectionId}.${'0'.repeat(32)}`, code: 'code_1', error: null });
        expect(out.ok).toBe(false);
        expect(oauth.tokenRequest).not.toHaveBeenCalled();
    });

    it('reads the server’s own risk hints as methods', () => {
        expect(remoteOperation({ name: 'list_customers', annotations: { readOnlyHint: true } }).method).toBe('GET');
        expect(remoteOperation({ name: 'delete_plan', annotations: { destructiveHint: true } }).method).toBe('DELETE');
        expect(remoteOperation({ name: 'create_plan' }).method).toBe('POST');
    });

    it('answers with the text the tool gave', () => {
        expect(remoteResultData({ content: [{ type: 'text', text: 'MRR: $12,000' }] })).toBe('MRR: $12,000');
        expect(remoteResultData({ structuredContent: { mrr: 12000 }, content: [] })).toEqual({ mrr: 12000 });
    });

    it('refreshes the token once when the server turns it away', async () => {
        const db = fakeDb([{
            id: 'c1', status: 'active', expires_at: new Date(Date.now() + 3_600_000).toISOString(),
            encrypted_access_ref: encryptApiKey('stale', 'org_t'), encrypted_refresh_ref: encryptApiKey('rt_1', 'org_t'),
            metadata: { remote: { url: metrifox.mcp_url, resource: metrifox.mcp_url, token_endpoint: discovery.server.tokenEndpoint, client_id: 'client_1', client_secret_encrypted: null, redirect_uri: 'x' } },
        }]);
        oauth.tokenRequest.mockResolvedValue({ access_token: 'fresh', refresh_token: 'rt_2', expires_in: 3600 });
        mcp.callMcpTool
            .mockRejectedValueOnce(Object.assign(new Error('MCP tools/call failed (401)'), { httpStatus: 401 }))
            .mockResolvedValueOnce({ content: [{ type: 'text', text: 'ok' }] });
        expect(await runRemoteTool(db.client, 'c1', 'org_t', metrifox.mcp_url, 'list_customers', {})).toBe('ok');
        expect(mcp.callMcpTool.mock.calls[1][0].headers).toEqual({ Authorization: 'Bearer fresh' });
        expect(oauth.tokenRequest.mock.calls[0][1]).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'rt_1' });
        expect(decryptApiKey(db.rows[0].encrypted_refresh_ref as string, 'org_t')).toBe('rt_2');
    });

    it('lists the server’s tools for a connection', async () => {
        const db = fakeDb([{
            id: 'c2', status: 'active', expires_at: null, encrypted_access_ref: encryptApiKey('at', 'org_t'), encrypted_refresh_ref: null,
            metadata: { remote: { url: metrifox.mcp_url, resource: metrifox.mcp_url, token_endpoint: 't', client_id: 'client_1', client_secret_encrypted: null, redirect_uri: 'x' } },
        }]);
        mcp.discoverMcpTools.mockResolvedValue({ tools: [{ name: 'get_mrr', description: 'MRR', annotations: { readOnlyHint: true } }], transport: 'modern' });
        const operations = await remoteOperations(db.client, 'c2', 'org_t', metrifox.mcp_url);
        expect(operations).toEqual([expect.objectContaining({ name: 'get_mrr', method: 'GET' })]);
    });

    it('runs a Tensor user’s call on the app’s own server and charges nothing', async () => {
        const db = fakeDb([{
            id: 'c3', status: 'active', expires_at: null, encrypted_access_ref: encryptApiKey('at', 'org_t'), encrypted_refresh_ref: null,
            metadata: { remote: { url: metrifox.mcp_url, resource: metrifox.mcp_url, token_endpoint: 't', client_id: 'client_1', client_secret_encrypted: null, redirect_uri: 'x' } },
        }]);
        mcp.callMcpTool.mockResolvedValue({ content: [{ type: 'text', text: '3 customers' }] });
        const out = await runTensorTool(db.client, 'user_1', {
            name: 'metrifox__list_customers',
            connection: {
                id: 'c3', slug: 'metrifox', name: 'Metrifox', owner: { projectId: 'proj_t', externalUserId: 'user_1' },
                state: { toolkit: 'metrifox', account_id: null }, version: null, operations: [],
                remote: { url: metrifox.mcp_url, organizationId: 'org_t' },
            },
            operation: { name: 'list_customers', method: 'GET', path: '', pathParams: [], parameters: {} },
        }, {});
        expect(out).toEqual({ ok: true, data: '3 customers' });
        expect((db.client as unknown as { rpc: ReturnType<typeof vi.fn> }).rpc).not.toHaveBeenCalledWith('basecode_record_gateway_usage', expect.anything());
    });
});

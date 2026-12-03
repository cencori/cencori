import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/embedded/mcp', () => ({ discoverMcpTools: vi.fn(), callMcpTool: vi.fn() }));
vi.mock('@/lib/embedded/mcp-oauth', () => ({ mcpAccessToken: vi.fn() }));
vi.mock('@/lib/integrations/nango', () => ({ agentToolSession: vi.fn() }));
vi.mock('@/lib/supabaseAdmin', () => ({
    createAdminClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { subscription_tier: 'pro' } }) }) }) }) }),
}));
const execute = vi.hoisted(() => vi.fn());
vi.mock('@/lib/integrations/composio', () => ({ executeAgentAppTool: execute }));
const credits = vi.hoisted(() => ({ balance: vi.fn(), charge: vi.fn() }));
vi.mock('@/lib/credits', () => ({ getCreditsBalanceForGate: credits.balance, isCreditBalanceExhausted: (b: number) => b < 0.01 }));
vi.mock('@/lib/project-credit-billing', () => ({ shouldEnforceProjectCredits: (tier: string) => tier !== 'enterprise', chargeProjectUsageCredits: credits.charge }));

import { agentToolset } from '@/lib/embedded/agent-tools';

const gmail = {
    id: 'app_gmail', name: 'Gmail', url: 'composio:gmail', headers: [], discovered_at: '',
    tools: [
        { name: 'GMAIL_FETCH_EMAILS', description: 'Fetch emails', inputSchema: { type: 'object' }, readOnly: true, destructive: false },
        { name: 'GMAIL_DELETE_MESSAGE', description: 'Delete', inputSchema: { type: 'object' }, readOnly: false, destructive: true },
    ],
    enabled: ['GMAIL_FETCH_EMAILS'],
    composio: { toolkit: 'gmail', connection_id: 'ca_1', version: '20261101_00' },
};
const context = { organizationId: 'org_1', projectId: 'proj_1', agentId: 'agent_a', surface: 'preview' as const };

describe('catalog app tools at run time', () => {
    beforeEach(() => {
        execute.mockReset();
        credits.balance.mockReset().mockResolvedValue(10);
        credits.charge.mockReset().mockResolvedValue(true);
    });

    it('runs a switched-on tool as the agent, and charges the call', async () => {
        const toolset = agentToolset({ integrations: [gmail] });
        expect(toolset.definitions.map((d) => d.function.name)).toEqual(['GMAIL_FETCH_EMAILS']);
        execute.mockResolvedValue({ ok: true, data: { messages: [{ id: 'm1' }] }, error: null });
        const outcome = await toolset.run({ id: 'c1', name: 'GMAIL_FETCH_EMAILS', args: '{"max_results":3}' }, context);
        expect(outcome).toEqual({ ok: true, output: '{"messages":[{"id":"m1"}]}' });
        expect(execute).toHaveBeenCalledWith({ agentId: 'agent_a', toolkit: 'gmail', connectionId: 'ca_1', tool: 'GMAIL_FETCH_EMAILS', version: '20261101_00', args: { max_results: 3 } });
        expect(credits.charge).toHaveBeenCalledWith('org_1', 'pro', expect.closeTo(0.00525, 8), 'apps/gmail', expect.stringMatching(/^app:agent_a:/));
    });

    it('charges nothing for a failed call, and tells the agent why', async () => {
        execute.mockResolvedValue({ ok: false, data: null, error: 'Following fields are missing: {query}' });
        const outcome = await agentToolset({ integrations: [gmail] }).run({ id: 'c1', name: 'GMAIL_FETCH_EMAILS', args: '{}' }, context);
        expect(outcome.ok).toBe(false);
        expect(outcome.output).toContain('fields are missing');
        expect(credits.charge).not.toHaveBeenCalled();
    });

    it('refuses with an empty balance, without calling the app', async () => {
        credits.balance.mockResolvedValue(0);
        const outcome = await agentToolset({ integrations: [gmail] }).run({ id: 'c1', name: 'GMAIL_FETCH_EMAILS', args: '{}' }, context);
        expect(outcome.output).toContain('out of credits');
        expect(execute).not.toHaveBeenCalled();
    });

    it('says the app is unavailable when the connection isn\'t the agent\'s', async () => {
        execute.mockRejectedValue(Object.assign(new Error('signed_out'), { status: 403 }));
        const outcome = await agentToolset({ integrations: [gmail] }).run({ id: 'c1', name: 'GMAIL_FETCH_EMAILS', args: '{}' }, context);
        expect(outcome.output).toContain("isn't connected");
        expect(credits.charge).not.toHaveBeenCalled();
    });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

const execute = vi.hoisted(() => vi.fn());
vi.mock('@/lib/integrations/composio', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/integrations/composio')>()),
    executeOwnerTool: execute,
}));
vi.mock('@/lib/tensor-memory', () => ({ memoryHome: async () => ({ organizationId: 'org_t', projectId: 'proj_t', settings: {} }) }));

import { runTensorTool, TENSOR_CONNECTOR_CALL_MICROUSD } from '@/lib/tensor-connectors';
import type { ServedTool } from '@/lib/connectors/mcp-endpoint';

const tool: ServedTool = {
    name: 'linear__linear_create_issue',
    connection: {
        id: 'c1', slug: 'linear', name: 'Linear', owner: { projectId: 'proj_t', externalUserId: 'user_1' },
        state: { toolkit: 'linear', account_id: 'ca_1' }, version: 'v1', operations: [],
    },
    operation: { name: 'linear_create_issue', method: 'POST', path: '', pathParams: [], parameters: {}, managed: { tool: 'LINEAR_CREATE_ISSUE', important: true } },
};

function admin(access: Record<string, unknown>) {
    const rpc = vi.fn(async (name: string) => (name === 'basecode_gateway_access' ? { data: access, error: null } : { data: true, error: null }));
    return { rpc, client: { rpc } as never };
}

describe('connected apps for Tensor users', () => {
    beforeEach(() => execute.mockReset());

    it('runs the tool on the person’s own account and charges their turn once', async () => {
        execute.mockResolvedValue({ ok: true, data: { id: 'ISS-1' }, error: null });
        const { rpc, client } = admin({ allowed: true, reservation_id: 'r1' });
        const out = await runTensorTool(client, 'user_1', tool, { title: 'Bug' });
        expect(out).toEqual({ ok: true, data: { id: 'ISS-1' } });
        expect(execute).toHaveBeenCalledWith(expect.objectContaining({ owner: { projectId: 'proj_t', externalUserId: 'user_1' }, tool: 'LINEAR_CREATE_ISSUE', accountId: 'ca_1' }));
        expect(rpc).toHaveBeenCalledWith('basecode_record_gateway_usage', {
            p_user_id: 'user_1',
            p_gateway_request_id: expect.stringMatching(/^connector:/),
            p_cost_microusd: TENSOR_CONNECTOR_CALL_MICROUSD,
        });
        expect(TENSOR_CONNECTOR_CALL_MICROUSD).toBe(5250);
    });

    it('refuses when the plan has no room, without running the tool', async () => {
        const { rpc, client } = admin({ allowed: false, reason: 'pass_budget_limit' });
        const out = await runTensorTool(client, 'user_1', tool, {});
        expect(out.ok).toBe(false);
        expect(execute).not.toHaveBeenCalled();
        expect(rpc).not.toHaveBeenCalledWith('basecode_record_gateway_usage', expect.anything());
    });

    it('says so outside a task, where there is no turn to charge', async () => {
        const out = await runTensorTool(admin({ allowed: false, reason: 'turn_not_reserved' }).client, 'user_1', tool, {});
        expect(out).toEqual({ ok: false, error: 'Connected apps can only be used during a task.' });
    });

    it('charges nothing for a call that fails, and asks for a sign-in when the account is gone', async () => {
        execute.mockResolvedValueOnce({ ok: false, data: null, error: 'team_not_found' });
        const { rpc, client } = admin({ allowed: true });
        expect(await runTensorTool(client, 'user_1', tool, {})).toEqual({ ok: false, error: 'team_not_found' });
        expect(rpc).not.toHaveBeenCalledWith('basecode_record_gateway_usage', expect.anything());
        execute.mockRejectedValueOnce(Object.assign(new Error('signed_out'), { status: 401 }));
        const out = await runTensorTool(client, 'user_1', tool, {});
        expect(out.ok).toBe(false);
        expect((out as { error: string }).error).toContain('reconnect');
    });
});

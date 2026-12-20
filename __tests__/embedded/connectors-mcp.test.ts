import { describe, expect, it, vi } from 'vitest';
import { handleMcpMessage, servedTools, type ServedConnection } from '@/lib/connectors/mcp-endpoint';

const op = (name: string, method: 'GET' | 'POST' | 'DELETE', important: boolean) => ({
    name, method, path: '', description: `does ${name}`, pathParams: [], parameters: { type: 'object', properties: {} },
    managed: { tool: name.toUpperCase(), important },
});

const connection = (id: string, slug: string, name: string): ServedConnection => ({
    id, slug, name,
    owner: { projectId: 'p1', externalUserId: 'u1' },
    state: { toolkit: slug, account_id: `ca_${id}` },
    version: 'v1',
    operations: [op(`${slug}_list`, 'GET', true), op(`${slug}_send`, 'POST', true), op(`${slug}_delete`, 'DELETE', false)],
});

describe('connectors MCP endpoint', () => {
    const slack = connection('aaaa1111-0000-0000-0000-000000000000', 'slack', 'Slack');
    const ctx = (connections: ServedConnection[], run = vi.fn()) => ({ connections: async () => connections, run });

    it('answers the handshake in the client’s protocol version when it knows it', async () => {
        const answer = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, ctx([]));
        expect(answer?.result).toMatchObject({ protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'cencori-connectors' } });
        const unknown = await handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } }, ctx([]));
        expect((unknown?.result as { protocolVersion: string }).protocolVersion).toBe('2025-06-18');
    });

    it('lists each app’s most-used tools with the hints clients ask by', async () => {
        const answer = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, ctx([slack]));
        const tools = (answer?.result as { tools: Array<{ name: string; annotations: Record<string, boolean>; description: string }> }).tools;
        expect(tools.map((t) => t.name)).toEqual(['slack__slack_list', 'slack__slack_send']);
        expect(tools[0].annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
        expect(tools[1].annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
        expect(tools[0].description).toBe('Slack: does slack_list');
    });

    it('offers every tool of an app running its own MCP server, past the usual cap', () => {
        const many = Array.from({ length: 90 }, (_, i) => ({ ...op(`tool_${i}`, 'POST', false), managed: undefined }));
        const own: ServedConnection = { ...connection('cccc3333-0000-0000-0000-000000000000', 'metrifox', 'Metrifox'), operations: many, remote: { url: 'https://example.com/mcp', organizationId: 'o1' } };
        expect(servedTools([own])).toHaveLength(90);
        expect(servedTools([{ ...own, remote: undefined }])).toHaveLength(30);
    });

    it('keeps two accounts of the same app apart', () => {
        const other = connection('bbbb2222-0000-0000-0000-000000000000', 'slack', 'Slack');
        const names = servedTools([slack, other]).map((t) => t.name);
        expect(names).toContain('slack_aaaa__slack_send');
        expect(names).toContain('slack_bbbb__slack_send');
        expect(new Set(names).size).toBe(names.length);
    });

    it('runs any of the app’s tools, not only the listed ones, and returns its output as text', async () => {
        const run = vi.fn().mockResolvedValue({ ok: true, data: { deleted: true } });
        const answer = await handleMcpMessage({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'slack__slack_delete', arguments: { ts: '1' } } }, ctx([slack], run));
        expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'slack__slack_delete', connection: slack }), { ts: '1' }, '7');
        expect(answer?.result).toEqual({ content: [{ type: 'text', text: '{"deleted":true}' }] });
    });

    it('reports a failed call as a tool error, and an unknown tool as a protocol error', async () => {
        const run = vi.fn().mockResolvedValue({ ok: false, error: 'The connected account needs signing in again.' });
        const failed = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'slack__slack_send', arguments: {} } }, ctx([slack], run));
        expect(failed?.result).toEqual({ content: [{ type: 'text', text: 'The connected account needs signing in again.' }], isError: true });
        const unknown = await handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'nope__x' } }, ctx([slack], run));
        expect(unknown?.error).toMatchObject({ code: -32602 });
    });

    it('answers nothing to a notification and says so for an unknown method', async () => {
        expect(await handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, ctx([]))).toBeNull();
        expect((await handleMcpMessage({ jsonrpc: '2.0', id: 3, method: 'resources/list' }, ctx([])))?.error?.code).toBe(-32601);
        expect((await handleMcpMessage({ id: 4, method: 'ping' }, ctx([])))?.error?.code).toBe(-32600);
    });
});

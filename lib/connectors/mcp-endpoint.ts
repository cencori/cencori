/**
 * The connectors MCP endpoint (POST /v1/connectors/mcp): an owner's managed connections served as
 * one MCP server, so any MCP client (an IDE, a desktop agent, a framework) can use the apps the
 * owner connected. Streamable HTTP, stateless: each POST is one JSON-RPC message and its answer.
 *
 * Whose apps: an end user sees their own connections, their tenant's and the project's; a tenant
 * sees its own and the project's; no owner given, only the project's (owner_type 'platform').
 */

import type { ConnectorOperation } from '@/lib/embedded/connector-ops';
import type { ManagedState } from '@/lib/embedded/managed-connectors';
import type { ConnectionOwner } from '@/lib/integrations/composio';

export const MCP_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
export const MCP_SERVER_INFO = { name: 'cencori-connectors', version: '1.0.0' };

/** One of the owner's active managed connections, ready to serve. */
export interface ServedConnection {
    id: string;
    slug: string;
    /** The connector's display name, for tool descriptions. */
    name: string;
    owner: ConnectionOwner;
    state: ManagedState;
    version: string | null;
    operations: ConnectorOperation[];
    /** Set for an app running its own MCP server (lib/tensor-remote-connectors.ts): its tools are called there. */
    remote?: { url: string; organizationId: string };
    /** Its actions that wait for the person's yes (connectors.asks_first_tools), such as paying. */
    asksFirst?: string[];
    /** What to know before using it: its prices, what it does not let apps do. */
    about?: string;
}

export interface ServedTool {
    name: string;
    connection: ServedConnection;
    operation: ConnectorOperation;
}

/** Tools per connection when the caller does not ask for all of them: the app's most-used. */
export const MCP_DEFAULT_TOOLS_PER_CONNECTION = 30;

/**
 * The tools offered: per connection, its app's most-used tools (or all, when asked), named
 * `<app>__<tool>`, or `<app>_<id>__<tool>` when the owner has two accounts of the same app.
 * Names stay within the 64 characters MCP clients accept.
 */
export function servedTools(connections: ServedConnection[], opts: { all?: boolean } = {}): ServedTool[] {
    const perApp = new Map<string, number>();
    for (const connection of connections) perApp.set(connection.slug, (perApp.get(connection.slug) ?? 0) + 1);
    const tools: ServedTool[] = [];
    const seen = new Set<string>();
    for (const connection of connections) {
        const app = connection.slug.replace(/[^a-z0-9-]/g, '_').slice(0, 18);
        const prefix = (perApp.get(connection.slug) ?? 0) > 1 ? `${app}_${connection.id.replace(/-/g, '').slice(0, 4)}` : app;
        const important = connection.operations.filter((operation) => operation.managed?.important);
        // An app running its own MCP server chose its own tools (lib/tensor-remote-connectors.ts keeps
        // up to 100): all of them are offered. The cap is for catalog apps with hundreds of actions.
        const offered = opts.all || connection.remote
            ? connection.operations
            : (important.length > 0 ? important : connection.operations).slice(0, MCP_DEFAULT_TOOLS_PER_CONNECTION);
        for (const operation of offered) {
            const name = `${prefix}__${operation.name}`.slice(0, 64);
            if (seen.has(name)) continue;
            seen.add(name);
            tools.push({ name, connection, operation });
        }
    }
    return tools;
}

/** A tool as MCP's tools/list describes it, with the hints clients use to ask before acting. */
export function mcpToolDefinition(tool: ServedTool) {
    const method = tool.operation.method;
    return {
        name: tool.name,
        description: `${tool.connection.name}: ${tool.operation.description ?? tool.operation.name}`.slice(0, 1000),
        inputSchema: tool.operation.parameters && typeof tool.operation.parameters === 'object'
            ? tool.operation.parameters
            : { type: 'object', properties: {} },
        annotations: {
            title: `${tool.connection.name} · ${tool.operation.name}`,
            readOnlyHint: method === 'GET',
            destructiveHint: method === 'DELETE',
            openWorldHint: true,
        },
    };
}

export type JsonRpcId = string | number | null;
export type JsonRpcMessage = { jsonrpc?: string; id?: JsonRpcId; method?: string; params?: Record<string, unknown> };
export type JsonRpcResponse = { jsonrpc: '2.0'; id: JsonRpcId; result?: unknown; error?: { code: number; message: string } };

/** What handling a message needs from the route: the owner's connections, and a way to run a tool. */
export interface McpContext {
    connections: () => Promise<ServedConnection[]>;
    all?: boolean;
    run: (tool: ServedTool, args: Record<string, unknown>, callId: string) => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>;
}

const rpcError = (id: JsonRpcId, code: number, message: string): JsonRpcResponse => ({ jsonrpc: '2.0', id, error: { code, message } });

/** One JSON-RPC message in, its answer out; null for a notification (nothing to answer). */
export async function handleMcpMessage(message: JsonRpcMessage, ctx: McpContext): Promise<JsonRpcResponse | null> {
    const id = message.id ?? null;
    const isNotification = message.id === undefined;
    if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
        return isNotification ? null : rpcError(id, -32600, 'Invalid request');
    }
    if (isNotification) return null;
    switch (message.method) {
        case 'initialize': {
            const asked = typeof message.params?.protocolVersion === 'string' ? message.params.protocolVersion : '';
            const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0];
            return {
                jsonrpc: '2.0',
                id,
                result: {
                    protocolVersion,
                    capabilities: { tools: { listChanged: false } },
                    serverInfo: MCP_SERVER_INFO,
                    instructions: 'Tools from the apps connected through Cencori. Tools marked read-only run freely; ask the person before running the others.',
                },
            };
        }
        case 'ping':
            return { jsonrpc: '2.0', id, result: {} };
        case 'tools/list': {
            const tools = servedTools(await ctx.connections(), { all: ctx.all });
            return { jsonrpc: '2.0', id, result: { tools: tools.map(mcpToolDefinition) } };
        }
        case 'tools/call': {
            const name = typeof message.params?.name === 'string' ? message.params.name : '';
            const rawArgs = message.params?.arguments;
            const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs as Record<string, unknown> : {};
            // Every tool can be called, not only the listed defaults: a client may have been told a name.
            const tool = servedTools(await ctx.connections(), { all: true }).find((candidate) => candidate.name === name);
            if (!tool) return rpcError(id, -32602, `Unknown tool: ${name}`);
            const out = await ctx.run(tool, args, String(id));
            return {
                jsonrpc: '2.0',
                id,
                result: out.ok
                    ? { content: [{ type: 'text', text: typeof out.data === 'string' ? out.data : JSON.stringify(out.data ?? null) }] }
                    : { content: [{ type: 'text', text: out.error }], isError: true },
            };
        }
        default:
            return rpcError(id, -32601, `Method not found: ${message.method}`);
    }
}

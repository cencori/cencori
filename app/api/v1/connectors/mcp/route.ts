import { NextRequest, NextResponse } from 'next/server';
import { gateEndUser } from '@/lib/end-user-billing';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { validateGatewayRequest, addGatewayHeaders, handleCorsPreFlight } from '@/lib/gateway-middleware';
import { embeddedError, dePrefixId } from '@/lib/embedded/http';
import { handleMcpMessage, type JsonRpcMessage, type ServedConnection } from '@/lib/connectors/mcp-endpoint';
import crypto from 'crypto';

export const maxDuration = 60;

export async function OPTIONS() {
    return handleCorsPreFlight();
}

type Db = ReturnType<typeof createAdminClient>;
type Row = { id: string; project_id: string; connector_slug: string; metadata: unknown; owner_type: string; tenant_id: string | null; external_user_id: string | null };
const COLUMNS = 'id, project_id, connector_slug, metadata, owner_type, tenant_id, external_user_id';

/** A tenant by its id or the caller's own external id; null when it is not this project's. */
async function resolveTenant(db: Db, projectId: string, value: string): Promise<string | null> {
    const raw = dePrefixId(value);
    if (/^[0-9a-f-]{36}$/i.test(raw)) {
        const { data } = await db.from('platform_tenants').select('id').eq('project_id', projectId).eq('id', raw).maybeSingle();
        if (data) return (data as { id: string }).id;
    }
    const { data } = await db.from('platform_tenants').select('id').eq('project_id', projectId).eq('external_id', value).maybeSingle();
    return (data as { id: string } | null)?.id ?? null;
}

/**
 * The owner's active connections, each owner level its own query (the ids come from the caller,
 * so they are never spliced into a filter expression): the project's, the tenant's, the user's.
 */
async function ownerRows(db: Db, projectId: string, tenantId: string | null, userId: string | null): Promise<Row[]> {
    const base = () => db.from('tool_connections').select(COLUMNS).eq('project_id', projectId).eq('status', 'active');
    const queries = [base().eq('owner_type', 'platform')];
    if (tenantId) queries.push(base().eq('owner_type', 'tenant').eq('tenant_id', tenantId));
    if (userId) {
        const user = base().eq('owner_type', 'user').eq('external_user_id', userId);
        queries.push(tenantId ? user.eq('tenant_id', tenantId) : user.is('tenant_id', null));
    }
    const results = await Promise.all(queries.map((query) => query.limit(100)));
    return results.flatMap((result) => (result.data ?? []) as Row[]);
}

/**
 * POST /v1/connectors/mcp — the owner's connected apps as one MCP server (Streamable HTTP,
 * stateless). Secret project key; the owner from `X-Cencori-Tenant-Id` / `X-Cencori-User-Id`
 * (or `?tenant=` / `?user=`). `?connections=con_a,con_b` narrows it to some connections;
 * `?tools=all` lists every tool, not only each app's most-used.
 */
export async function POST(req: NextRequest) {
    const requestId = crypto.randomUUID();
    const validation = await validateGatewayRequest(req);
    if (!validation.success) return validation.response;
    if (validation.context.keyType !== 'secret') return addGatewayHeaders(embeddedError(403, 'secret_key_required', 'This operation requires a secret project key', { requestId }), { requestId });

    let body: unknown;
    try {
        body = await req.json();
    } catch {
        return NextResponse.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 });
    }

    const { projectId, organizationId } = validation.context;
    const params = req.nextUrl.searchParams;
    const tenantValue = (req.headers.get('x-cencori-tenant-id') ?? params.get('tenant') ?? '').trim().slice(0, 200);
    const userId = (req.headers.get('x-cencori-user-id') ?? params.get('user') ?? '').trim().slice(0, 200) || null;
    const only = new Set((params.get('connections') ?? '').split(',').map((id) => dePrefixId(id.trim()).toLowerCase()).filter(Boolean));
    const db = createAdminClient();
    let tenantId: string | null = null;
    if (tenantValue) {
        tenantId = await resolveTenant(db, projectId, tenantValue);
        if (!tenantId) return addGatewayHeaders(embeddedError(404, 'tenant_not_found', 'Tenant not found', { requestId }), { requestId });
    }

    // Read once per request, and only when a message needs the tools.
    let loaded: Promise<ServedConnection[]> | null = null;
    const connections = () => (loaded ??= (async () => {
        const { managedStateOf, managedOperations, connectionOwner } = await import('@/lib/embedded/managed-connectors');
        const rows = (await ownerRows(db, projectId, tenantId, userId))
            .filter((row) => only.size === 0 || only.has(row.id.toLowerCase()))
            .flatMap((row) => {
                const state = managedStateOf(row.metadata);
                return state ? [{ row, state }] : [];
            });
        const slugs = [...new Set(rows.map(({ row }) => row.connector_slug))];
        const names = new Map<string, string>();
        if (slugs.length > 0) {
            const { data } = await db.from('connectors').select('slug, name').in('slug', slugs);
            for (const connector of (data ?? []) as Array<{ slug: string; name: string }>) names.set(connector.slug, connector.name);
        }
        const served = await Promise.all(rows.map(async ({ row, state }): Promise<ServedConnection | null> => {
            try {
                const { operations, version } = await managedOperations(state.toolkit);
                return { id: row.id, slug: row.connector_slug, name: names.get(row.connector_slug) ?? row.connector_slug, owner: connectionOwner(row), state, version, operations };
            } catch {
                return null; // An app whose tools cannot be read just now is left out of this answer.
            }
        }));
        return served.filter((connection): connection is ServedConnection => connection !== null);
    })());

    const ctx = {
        connections,
        all: params.get('tools') === 'all',
        run: async (tool: Parameters<Parameters<typeof handleMcpMessage>[1]['run']>[0], args: Record<string, unknown>, callId: string) => {
            // A project that charges its customers bills each call to the owner it is made for
            // (X-Cencori-User-Id / ?user=), within their plan.
            const refusal = await gateEndUser(validation.context, { bodyUser: userId ?? undefined });
            if (refusal) return { ok: false as const, error: refusal.message };
            const { runManagedTool } = await import('@/lib/embedded/managed-connectors');
            return runManagedTool({
                organizationId,
                owner: tool.connection.owner,
                state: tool.connection.state,
                tool: tool.operation.managed?.tool ?? tool.operation.name,
                version: tool.connection.version,
                args,
                reference: `mcp:${requestId}:${callId}`.slice(0, 120),
                endUser: { projectId, externalUserId: validation.context.billedEndUserId, environment: validation.context.environment },
            });
        },
    };

    const messages = Array.isArray(body) ? body : [body];
    const answers = (await Promise.all(messages.map((message) => handleMcpMessage(message as JsonRpcMessage, ctx)))).filter((answer) => answer !== null);
    // Only notifications: accepted, nothing to say.
    if (answers.length === 0) return new NextResponse(null, { status: 202 });
    return NextResponse.json(Array.isArray(body) ? answers : answers[0], { headers: { 'Cache-Control': 'no-store' } });
}

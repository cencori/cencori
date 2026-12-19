import { NextRequest, NextResponse } from 'next/server';
import { gateEndUser } from '@/lib/end-user-billing';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { validateGatewayRequest, addGatewayHeaders, handleCorsPreFlight } from '@/lib/gateway-middleware';
import { embeddedError, dePrefixId } from '@/lib/embedded/http';
import crypto from 'crypto';

export async function OPTIONS() {
    return handleCorsPreFlight();
}

/**
 * POST /v1/connections/:id/execute — run one of a managed connection's tools now, on its owner's
 * account, and get the result. For callers running tools themselves (a session paused on a
 * `conn__` call, or any client): there is no approval step, the secret key is the authority.
 * Charged per successful call, like a run's tool call. Body: `{ "tool": "<name>", "arguments": {} }`.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ connectionId: string }> }) {
    const requestId = crypto.randomUUID();
    const validation = await validateGatewayRequest(req);
    if (!validation.success) return validation.response;
    if (validation.context.keyType !== 'secret') return addGatewayHeaders(embeddedError(403, 'secret_key_required', 'This operation requires a secret project key', { requestId }), { requestId });
    const { connectionId } = await ctx.params;

    let body: { tool?: unknown; arguments?: unknown; user?: unknown };
    try {
        body = await req.json();
    } catch {
        return addGatewayHeaders(embeddedError(400, 'invalid_request_error', 'Invalid JSON body', { requestId }), { requestId });
    }
    const name = typeof body.tool === 'string' ? body.tool.replace(/^conn__[A-Za-z0-9_-]{1,8}__/, '') : '';
    const args = body.arguments && typeof body.arguments === 'object' && !Array.isArray(body.arguments) ? body.arguments as Record<string, unknown> : {};
    if (!name) return addGatewayHeaders(embeddedError(400, 'invalid_request_error', 'tool is required', { requestId }), { requestId });

    const supabase = createAdminClient();
    const { data: conn } = await supabase.from('tool_connections')
        .select('id, project_id, status, metadata, owner_type, tenant_id, external_user_id')
        .eq('project_id', validation.context.projectId).eq('id', dePrefixId(connectionId)).maybeSingle();
    if (!conn) return addGatewayHeaders(embeddedError(404, 'invalid_request_error', 'Connection not found', { requestId }), { requestId });
    const { managedStateOf, managedOperations, connectionOwner, runManagedTool } = await import('@/lib/embedded/managed-connectors');
    const state = managedStateOf((conn as { metadata?: unknown }).metadata);
    if (!state) return addGatewayHeaders(embeddedError(400, 'invalid_request_error', 'Only managed connections run tools here', { requestId }), { requestId });
    if ((conn as { status?: string }).status !== 'active') {
        return addGatewayHeaders(embeddedError(409, 'connection_not_active', 'The connection is not active; sign the account in again', { requestId }), { requestId });
    }

    let tool: string | undefined;
    let version: string | null = null;
    try {
        const tools = await managedOperations(state.toolkit);
        version = tools.version;
        tool = tools.operations.find((op) => op.name === name.toLowerCase() || op.managed?.tool === name)?.managed?.tool;
    } catch (e) {
        return addGatewayHeaders(embeddedError(502, 'invalid_request_error', e instanceof Error ? e.message : 'Could not read the tools', { requestId }), { requestId });
    }
    if (!tool) return addGatewayHeaders(embeddedError(404, 'invalid_request_error', `No tool '${name}' on this connection`, { requestId }), { requestId });

    // The customer: `user`, else the end user who owns the connection, else the X-Cencori-User-Id header.
    const refusal = await gateEndUser(validation.context, {
        bodyUser: (typeof body.user === 'string' && body.user.trim()) || (conn as { external_user_id?: string | null }).external_user_id || undefined,
    });
    if (refusal) {
        const res = addGatewayHeaders(embeddedError(refusal.status, refusal.code, refusal.message, { requestId }), { requestId });
        if (refusal.retryAfterSeconds != null) res.headers.set('Retry-After', String(refusal.retryAfterSeconds));
        return res;
    }

    const out = await runManagedTool({
        organizationId: validation.context.organizationId,
        owner: connectionOwner(conn as { project_id: string }),
        state,
        tool,
        version,
        args,
        reference: `execute:${requestId}`,
        endUser: { projectId: validation.context.projectId, externalUserId: validation.context.billedEndUserId, environment: validation.context.environment },
    });
    if (!out.ok) {
        return addGatewayHeaders(embeddedError(out.signedOut ? 409 : 422, out.signedOut ? 'connection_not_active' : 'tool_failed', out.error, { requestId }), { requestId });
    }
    return addGatewayHeaders(NextResponse.json({ tool: name, output: out.data }), { requestId });
}

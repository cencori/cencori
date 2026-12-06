import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { validateGatewayRequest, addGatewayHeaders, handleCorsPreFlight } from '@/lib/gateway-middleware';
import { embeddedError, dePrefixId, withPrefix } from '@/lib/embedded/http';
import crypto from 'crypto';

export async function OPTIONS() {
    return handleCorsPreFlight();
}

/**
 * GET /v1/connections/:id/tools — a managed connection's tools: the names to grant in a manifest's
 * `connection_tools`, what each does, its input schema and its risk. `important` marks the ones a
 * grant naming no tools gets. Imported (OpenAPI) connections list their operations in `metadata`.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ connectionId: string }> }) {
    const requestId = crypto.randomUUID();
    const validation = await validateGatewayRequest(req);
    if (!validation.success) return validation.response;
    if (validation.context.keyType !== 'secret') return addGatewayHeaders(embeddedError(403, 'secret_key_required', 'This operation requires a secret project key', { requestId }), { requestId });
    const { connectionId } = await ctx.params;
    const supabase = createAdminClient();
    const { data: conn } = await supabase.from('tool_connections').select('id, metadata').eq('project_id', validation.context.projectId).eq('id', dePrefixId(connectionId)).maybeSingle();
    if (!conn) return addGatewayHeaders(embeddedError(404, 'invalid_request_error', 'Connection not found', { requestId }), { requestId });
    const { managedStateOf, managedOperations } = await import('@/lib/embedded/managed-connectors');
    const state = managedStateOf((conn as { metadata?: unknown }).metadata);
    if (!state) {
        return addGatewayHeaders(embeddedError(400, 'invalid_request_error', 'This connection has imported operations (see its metadata.operations), not managed tools', { requestId }), { requestId });
    }
    try {
        const { operations } = await managedOperations(state.toolkit);
        const { classifyConnectorOp } = await import('@/lib/embedded/connector-ops');
        return addGatewayHeaders(NextResponse.json({
            connection_id: withPrefix('con', (conn as { id: string }).id),
            data: operations.map((op) => ({
                name: op.name,
                description: op.description ?? '',
                input_schema: op.parameters,
                risk: classifyConnectorOp(op.method).risk,
                important: Boolean(op.managed?.important),
            })),
        }), { requestId });
    } catch (e) {
        return addGatewayHeaders(embeddedError(502, 'invalid_request_error', e instanceof Error ? e.message : 'Could not read the tools', { requestId }), { requestId });
    }
}

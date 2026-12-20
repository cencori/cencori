/**
 * Shared plumbing for the /v1/vaults routes: secret-key auth, the vault in
 * the path, and errors in the API's envelope.
 */
import { NextRequest, NextResponse } from 'next/server';
import { validateGatewayRequest, addGatewayHeaders } from '@/lib/gateway-middleware';
import { embeddedError } from '@/lib/embedded/http';
import { getVaultById, parseVaultId, VaultError, type VaultRow } from './vault';

export type VaultAuth =
    | { ok: true; db: ReturnType<typeof import('@/lib/supabaseAdmin').createAdminClient>; projectId: string; organizationId: string; requestId: string }
    | { ok: false; response: NextResponse };

export async function vaultAuth(req: NextRequest): Promise<VaultAuth> {
    const validation = await validateGatewayRequest(req);
    if (!validation.success) return { ok: false, response: validation.response };
    const { requestId, keyType, projectId, organizationId, supabase } = validation.context;
    if (keyType !== 'secret') {
        // Client tokens are handed to browsers; secrets are only ever set from the developer's server.
        return { ok: false, response: addGatewayHeaders(embeddedError(403, 'secret_key_required', 'Vaults need a secret project key', { requestId }), { requestId }) };
    }
    return { ok: true, db: supabase, projectId, organizationId, requestId };
}

export function vaultJson(requestId: string, body: unknown, status = 200): NextResponse {
    return addGatewayHeaders(NextResponse.json(body, { status }), { requestId });
}

export function vaultFail(requestId: string, status: number, code: string, message: string, param?: string): NextResponse {
    return addGatewayHeaders(embeddedError(status, code, message, { requestId, ...(param ? { param } : {}) }), { requestId });
}

/** A VaultError as a 400 (404 for not_found); anything else as a 500. */
export function vaultErrorResponse(requestId: string, error: unknown): NextResponse {
    if (error instanceof VaultError) {
        const param = error.code === 'invalid_name' ? 'name' : error.code === 'invalid_value' ? 'value' : error.code === 'invalid_hosts' ? 'allowed_hosts' : undefined;
        return vaultFail(requestId, error.code === 'not_found' ? 404 : 400, error.code, error.message, param);
    }
    console.error('[vault]', error);
    return vaultFail(requestId, 500, 'internal_error', 'Something went wrong with the vault. Try again.');
}

export async function vaultFromPath(
    auth: Extract<VaultAuth, { ok: true }>,
    rawId: string,
): Promise<{ ok: true; vault: VaultRow } | { ok: false; response: NextResponse }> {
    const id = parseVaultId(rawId);
    const vault = id ? await getVaultById(auth.db, auth.projectId, id) : null;
    if (!vault) return { ok: false, response: vaultFail(auth.requestId, 404, 'not_found', 'No vault with that id in this project.', 'vault_id') };
    return { ok: true, vault };
}

export async function readJson(req: NextRequest): Promise<Record<string, unknown> | null> {
    try {
        const body = await req.json();
        return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
    } catch {
        return null;
    }
}

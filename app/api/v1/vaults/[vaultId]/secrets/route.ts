import { NextRequest } from 'next/server';
import { handleCorsPreFlight } from '@/lib/gateway-middleware';
import { listSecrets, putSecret, serializeSecret } from '@/lib/vault/vault';
import { readJson, vaultAuth, vaultErrorResponse, vaultFail, vaultFromPath, vaultJson } from '@/lib/vault/api';

export async function OPTIONS() {
    return handleCorsPreFlight();
}

/** GET /v1/vaults/{vault_id}/secrets — names, sites and when each was last used. Never values. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ vaultId: string }> }) {
    const auth = await vaultAuth(req);
    if (!auth.ok) return auth.response;
    const found = await vaultFromPath(auth, (await params).vaultId);
    if (!found.ok) return found.response;
    try {
        return vaultJson(auth.requestId, { data: (await listSecrets(auth.db, found.vault.id)).map(serializeSecret), next_cursor: null });
    } catch (error) {
        return vaultErrorResponse(auth.requestId, error);
    }
}

/**
 * POST /v1/vaults/{vault_id}/secrets — save a secret: { name, value,
 * allowed_hosts, description? }. Saving a name that exists replaces what you
 * send (rotate the value, change the sites). The value is never returned.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ vaultId: string }> }) {
    const auth = await vaultAuth(req);
    if (!auth.ok) return auth.response;
    const found = await vaultFromPath(auth, (await params).vaultId);
    if (!found.ok) return found.response;
    const body = await readJson(req);
    if (!body) return vaultFail(auth.requestId, 400, 'invalid_request_error', 'Send a JSON body: { name, value, allowed_hosts }.');
    try {
        const { secret, created } = await putSecret(auth.db, {
            organizationId: auth.organizationId,
            vault: found.vault,
            name: body.name,
            value: body.value,
            allowedHosts: body.allowed_hosts,
            description: body.description,
        });
        return vaultJson(auth.requestId, serializeSecret(secret), created ? 201 : 200);
    } catch (error) {
        return vaultErrorResponse(auth.requestId, error);
    }
}

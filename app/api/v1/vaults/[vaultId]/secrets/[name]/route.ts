import { NextRequest } from 'next/server';
import { handleCorsPreFlight } from '@/lib/gateway-middleware';
import { deleteSecret, listSecrets, putSecret, serializeSecret, SECRET_NAME_RE } from '@/lib/vault/vault';
import { readJson, vaultAuth, vaultErrorResponse, vaultFail, vaultFromPath, vaultJson } from '@/lib/vault/api';

export async function OPTIONS() {
    return handleCorsPreFlight();
}

type Params = { params: Promise<{ vaultId: string; name: string }> };

async function context(req: NextRequest, params: Params['params']) {
    const auth = await vaultAuth(req);
    if (!auth.ok) return { ok: false as const, response: auth.response };
    const { vaultId, name } = await params;
    const found = await vaultFromPath(auth, vaultId);
    if (!found.ok) return { ok: false as const, response: found.response };
    if (!SECRET_NAME_RE.test(name)) return { ok: false as const, response: vaultFail(auth.requestId, 404, 'not_found', 'No secret by that name in this vault.', 'name') };
    return { ok: true as const, auth, vault: found.vault, name };
}

/** GET /v1/vaults/{vault_id}/secrets/{name} — one secret, without its value. */
export async function GET(req: NextRequest, { params }: Params) {
    const c = await context(req, params);
    if (!c.ok) return c.response;
    try {
        const secret = (await listSecrets(c.auth.db, c.vault.id)).find((s) => s.name === c.name);
        if (!secret) return vaultFail(c.auth.requestId, 404, 'not_found', 'No secret by that name in this vault.', 'name');
        return vaultJson(c.auth.requestId, serializeSecret(secret));
    } catch (error) {
        return vaultErrorResponse(c.auth.requestId, error);
    }
}

/** PATCH /v1/vaults/{vault_id}/secrets/{name} — change any of value, allowed_hosts, description. */
export async function PATCH(req: NextRequest, { params }: Params) {
    const c = await context(req, params);
    if (!c.ok) return c.response;
    const body = await readJson(req);
    if (!body) return vaultFail(c.auth.requestId, 400, 'invalid_request_error', 'Send a JSON body with value, allowed_hosts or description.');
    try {
        const exists = (await listSecrets(c.auth.db, c.vault.id)).some((s) => s.name === c.name);
        if (!exists) return vaultFail(c.auth.requestId, 404, 'not_found', 'No secret by that name in this vault. Create it with POST /v1/vaults/{vault_id}/secrets.', 'name');
        const { secret } = await putSecret(c.auth.db, {
            organizationId: c.auth.organizationId,
            vault: c.vault,
            name: c.name,
            value: body.value,
            allowedHosts: body.allowed_hosts,
            description: body.description,
        });
        return vaultJson(c.auth.requestId, serializeSecret(secret));
    } catch (error) {
        return vaultErrorResponse(c.auth.requestId, error);
    }
}

/** DELETE /v1/vaults/{vault_id}/secrets/{name} */
export async function DELETE(req: NextRequest, { params }: Params) {
    const c = await context(req, params);
    if (!c.ok) return c.response;
    try {
        const deleted = await deleteSecret(c.auth.db, c.vault.id, c.name);
        if (!deleted) return vaultFail(c.auth.requestId, 404, 'not_found', 'No secret by that name in this vault.', 'name');
        return vaultJson(c.auth.requestId, { object: 'vault.secret', name: c.name, deleted: true });
    } catch (error) {
        return vaultErrorResponse(c.auth.requestId, error);
    }
}

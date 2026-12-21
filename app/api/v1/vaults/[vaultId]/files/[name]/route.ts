import { NextRequest } from 'next/server';
import { handleCorsPreFlight } from '@/lib/gateway-middleware';
import { deleteVaultFile, getVaultFile, serializeVaultFile } from '@/lib/vault/files';
import { vaultAuth, vaultErrorResponse, vaultFail, vaultFromPath, vaultJson } from '@/lib/vault/api';

type Params = { params: Promise<{ vaultId: string; name: string }> };

export async function OPTIONS() {
    return handleCorsPreFlight();
}

/** GET /v1/vaults/{vault_id}/files/{name} — the file's details. Never its contents. */
export async function GET(req: NextRequest, { params }: Params) {
    const auth = await vaultAuth(req);
    if (!auth.ok) return auth.response;
    const { vaultId, name } = await params;
    const found = await vaultFromPath(auth, vaultId);
    if (!found.ok) return found.response;
    try {
        const file = await getVaultFile(auth.db, found.vault.id, decodeURIComponent(name));
        if (!file) return vaultFail(auth.requestId, 404, 'not_found', `No file called ${name} in this vault.`);
        return vaultJson(auth.requestId, serializeVaultFile(file));
    } catch (error) {
        return vaultErrorResponse(auth.requestId, error);
    }
}

/** DELETE /v1/vaults/{vault_id}/files/{name} */
export async function DELETE(req: NextRequest, { params }: Params) {
    const auth = await vaultAuth(req);
    if (!auth.ok) return auth.response;
    const { vaultId, name } = await params;
    const found = await vaultFromPath(auth, vaultId);
    if (!found.ok) return found.response;
    try {
        const decoded = decodeURIComponent(name);
        if (!(await deleteVaultFile(auth.db, found.vault.id, decoded))) return vaultFail(auth.requestId, 404, 'not_found', `No file called ${name} in this vault.`);
        return vaultJson(auth.requestId, { object: 'vault.file', name: decoded, deleted: true });
    } catch (error) {
        return vaultErrorResponse(auth.requestId, error);
    }
}

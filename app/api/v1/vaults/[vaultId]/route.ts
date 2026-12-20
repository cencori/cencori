import { NextRequest } from 'next/server';
import { handleCorsPreFlight } from '@/lib/gateway-middleware';
import { deleteVault, listSecrets, serializeVault } from '@/lib/vault/vault';
import { vaultAuth, vaultErrorResponse, vaultFromPath, vaultJson } from '@/lib/vault/api';

export async function OPTIONS() {
    return handleCorsPreFlight();
}

/** GET /v1/vaults/{vault_id} — the vault and its secrets (names and sites, never values). */
export async function GET(req: NextRequest, { params }: { params: Promise<{ vaultId: string }> }) {
    const auth = await vaultAuth(req);
    if (!auth.ok) return auth.response;
    const found = await vaultFromPath(auth, (await params).vaultId);
    if (!found.ok) return found.response;
    try {
        return vaultJson(auth.requestId, serializeVault(found.vault, await listSecrets(auth.db, found.vault.id)));
    } catch (error) {
        return vaultErrorResponse(auth.requestId, error);
    }
}

/** DELETE /v1/vaults/{vault_id} — the vault and every secret in it. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ vaultId: string }> }) {
    const auth = await vaultAuth(req);
    if (!auth.ok) return auth.response;
    const found = await vaultFromPath(auth, (await params).vaultId);
    if (!found.ok) return found.response;
    try {
        await deleteVault(auth.db, found.vault.id);
        return vaultJson(auth.requestId, { id: `vault_${found.vault.id}`, object: 'vault', deleted: true });
    } catch (error) {
        return vaultErrorResponse(auth.requestId, error);
    }
}

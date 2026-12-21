import { NextRequest } from 'next/server';
import { handleCorsPreFlight } from '@/lib/gateway-middleware';
import { deleteVault, listSecrets, serializeVault } from '@/lib/vault/vault';
import { listVaultFiles, serializeVaultFile } from '@/lib/vault/files';
import { vaultAuth, vaultErrorResponse, vaultFromPath, vaultJson } from '@/lib/vault/api';

export async function OPTIONS() {
    return handleCorsPreFlight();
}

/** GET /v1/vaults/{vault_id} — the vault, its secrets (names and sites, never values) and its files (never contents). */
export async function GET(req: NextRequest, { params }: { params: Promise<{ vaultId: string }> }) {
    const auth = await vaultAuth(req);
    if (!auth.ok) return auth.response;
    const found = await vaultFromPath(auth, (await params).vaultId);
    if (!found.ok) return found.response;
    try {
        const [secrets, files] = await Promise.all([listSecrets(auth.db, found.vault.id), listVaultFiles(auth.db, found.vault.id)]);
        return vaultJson(auth.requestId, { ...serializeVault(found.vault, secrets), files: files.map(serializeVaultFile) });
    } catch (error) {
        return vaultErrorResponse(auth.requestId, error);
    }
}

/** DELETE /v1/vaults/{vault_id} — the vault and every secret and file in it. */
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

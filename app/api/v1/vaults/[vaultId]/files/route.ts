import { NextRequest } from 'next/server';
import { handleCorsPreFlight } from '@/lib/gateway-middleware';
import { bytesFromBase64, listVaultFiles, putVaultFile, serializeVaultFile } from '@/lib/vault/files';
import { readJson, vaultAuth, vaultErrorResponse, vaultFail, vaultFromPath, vaultJson } from '@/lib/vault/api';

export async function OPTIONS() {
    return handleCorsPreFlight();
}

/** GET /v1/vaults/{vault_id}/files — names, filenames and sizes. Never contents. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ vaultId: string }> }) {
    const auth = await vaultAuth(req);
    if (!auth.ok) return auth.response;
    const found = await vaultFromPath(auth, (await params).vaultId);
    if (!found.ok) return found.response;
    try {
        return vaultJson(auth.requestId, { data: (await listVaultFiles(auth.db, found.vault.id)).map(serializeVaultFile), next_cursor: null });
    } catch (error) {
        return vaultErrorResponse(auth.requestId, error);
    }
}

/**
 * POST /v1/vaults/{vault_id}/files — save a file (a CV, a cover letter) for the
 * browser to attach to forms. Multipart form data with `name` and `file`
 * (plus `allowed_hosts`, `description`), or JSON { name, filename, data
 * (base64), allowed_hosts?, description? }. Up to 5 MB. Saving a name that
 * exists replaces it. The contents are never returned.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ vaultId: string }> }) {
    const auth = await vaultAuth(req);
    if (!auth.ok) return auth.response;
    const found = await vaultFromPath(auth, (await params).vaultId);
    if (!found.ok) return found.response;
    try {
        let input: { name: unknown; filename: unknown; bytes: Uint8Array; allowedHosts?: unknown; description?: unknown };
        if ((req.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) {
            const form = await req.formData().catch(() => null);
            const file = form?.get('file');
            if (!form || !file || typeof file === 'string') return vaultFail(auth.requestId, 400, 'invalid_request_error', 'Send the file in a "file" field.', 'file');
            const hosts = form.getAll('allowed_hosts').filter((v): v is string => typeof v === 'string');
            input = {
                name: form.get('name'),
                filename: form.get('filename') || file.name,
                bytes: new Uint8Array(await file.arrayBuffer()),
                allowedHosts: hosts.length ? hosts.flatMap((h) => h.split(/[\s,]+/)).filter(Boolean) : undefined,
                description: form.get('description'),
            };
        } else {
            const body = await readJson(req);
            if (!body) return vaultFail(auth.requestId, 400, 'invalid_request_error', 'Send multipart form data, or JSON: { name, filename, data }.');
            input = { name: body.name, filename: body.filename, bytes: bytesFromBase64(body.data), allowedHosts: body.allowed_hosts, description: body.description };
        }
        const { file, created } = await putVaultFile(auth.db, { organizationId: auth.organizationId, vault: found.vault, ...input });
        return vaultJson(auth.requestId, serializeVaultFile(file), created ? 201 : 200);
    } catch (error) {
        return vaultErrorResponse(auth.requestId, error);
    }
}

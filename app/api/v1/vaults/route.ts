import { NextRequest } from 'next/server';
import { handleCorsPreFlight } from '@/lib/gateway-middleware';
import { getOrCreateVault, findVault, serializeVault, type VaultRow } from '@/lib/vault/vault';
import { readJson, vaultAuth, vaultErrorResponse, vaultFail, vaultJson } from '@/lib/vault/api';

export async function OPTIONS() {
    return handleCorsPreFlight();
}

const LIST_MAX = 100;

/**
 * GET /v1/vaults — the project's vaults, newest first. `external_user_id`
 * narrows to one end user's (or `shared` for the project's own). Paged by
 * `limit` (≤100) and `cursor`.
 */
export async function GET(req: NextRequest) {
    const auth = await vaultAuth(req);
    if (!auth.ok) return auth.response;
    try {
        const params = req.nextUrl.searchParams;
        const user = params.get('external_user_id');
        if (user !== null) {
            const vault = await findVault(auth.db, auth.projectId, user === 'shared' ? null : user);
            return vaultJson(auth.requestId, { data: vault ? [serializeVault(vault)] : [], next_cursor: null });
        }
        const limit = Math.min(Math.max(Number(params.get('limit')) || 20, 1), LIST_MAX);
        let query = auth.db.from('agent_vaults').select('*').eq('project_id', auth.projectId)
            .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit + 1);
        const cursor = params.get('cursor');
        if (cursor) {
            let decoded: unknown;
            try { decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { decoded = null; }
            if (!Array.isArray(decoded) || typeof decoded[0] !== 'string' || typeof decoded[1] !== 'string' || !/^[0-9a-f-]{36}$/i.test(decoded[1]) || Number.isNaN(Date.parse(decoded[0]))) {
                return vaultFail(auth.requestId, 400, 'invalid_cursor', 'That cursor is not one this endpoint returned.', 'cursor');
            }
            query = query.or(`created_at.lt.${decoded[0]},and(created_at.eq.${decoded[0]},id.lt.${decoded[1]})`);
        }
        const { data, error } = await query;
        if (error) throw new Error(error.message);
        const rows = (data ?? []) as VaultRow[];
        const page = rows.slice(0, limit);
        const last = page[page.length - 1];
        const nextCursor = rows.length > limit && last ? Buffer.from(JSON.stringify([last.created_at, last.id])).toString('base64url') : null;
        return vaultJson(auth.requestId, { data: page.map((row) => serializeVault(row)), next_cursor: nextCursor });
    } catch (error) {
        return vaultErrorResponse(auth.requestId, error);
    }
}

/**
 * POST /v1/vaults — the vault for `external_user_id` (one of your end users),
 * or the project's shared vault when it's left out. Idempotent: asking again
 * returns the same vault (200; 201 when it was just made).
 */
export async function POST(req: NextRequest) {
    const auth = await vaultAuth(req);
    if (!auth.ok) return auth.response;
    const body = (await readJson(req)) ?? {};
    const user = body.external_user_id;
    if (user !== undefined && user !== null && (typeof user !== 'string' || !user.trim() || user.length > 256)) {
        return vaultFail(auth.requestId, 400, 'invalid_request_error', 'external_user_id is your id for the end user: 1–256 characters.', 'external_user_id');
    }
    if (body.name !== undefined && body.name !== null && typeof body.name !== 'string') {
        return vaultFail(auth.requestId, 400, 'invalid_request_error', 'name is a string.', 'name');
    }
    try {
        const externalUserId = typeof user === 'string' ? user.trim() : null;
        const existed = await findVault(auth.db, auth.projectId, externalUserId);
        const vault = existed ?? await getOrCreateVault(auth.db, auth.projectId, externalUserId, body.name as string | undefined);
        return vaultJson(auth.requestId, serializeVault(vault), existed ? 200 : 201);
    } catch (error) {
        return vaultErrorResponse(auth.requestId, error);
    }
}

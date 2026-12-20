import { NextRequest } from 'next/server';
import { handleCorsPreFlight } from '@/lib/gateway-middleware';
import { vaultAuth, vaultErrorResponse, vaultFromPath, vaultJson } from '@/lib/vault/api';

export async function OPTIONS() {
    return handleCorsPreFlight();
}

/**
 * GET /v1/vaults/{vault_id}/uses — every time an agent used (or was refused) a
 * secret from this vault, newest first: which secret, agent and conversation,
 * which tool, on what site. Never the value. `limit` ≤ 100.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ vaultId: string }> }) {
    const auth = await vaultAuth(req);
    if (!auth.ok) return auth.response;
    const found = await vaultFromPath(auth, (await params).vaultId);
    if (!found.ok) return found.response;
    try {
        const limit = Math.min(Math.max(Number(req.nextUrl.searchParams.get('limit')) || 50, 1), 100);
        const { data, error } = await auth.db.from('agent_vault_secret_uses')
            .select('secret_name, agent_id, conversation_id, surface, tool, host, allowed, used_at')
            .eq('vault_id', found.vault.id)
            .order('used_at', { ascending: false })
            .limit(limit);
        if (error) throw new Error(error.message);
        const rows = (data ?? []) as Array<Record<string, unknown>>;
        return vaultJson(auth.requestId, {
            data: rows.map((row) => ({
                object: 'vault.secret_use',
                secret: row.secret_name,
                agent_id: row.agent_id,
                conversation_id: row.conversation_id,
                surface: row.surface,
                tool: row.tool,
                host: row.host,
                allowed: row.allowed,
                used_at: row.used_at,
            })),
            next_cursor: null,
        });
    } catch (error) {
        return vaultErrorResponse(auth.requestId, error);
    }
}

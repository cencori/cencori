/**
 * The console's Vault tab (components/agents/AgentVault.tsx). Members see
 * secret names, sites and uses; owners and admins add, change and delete. No
 * value ever leaves the server.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireProjectAccess } from '@/lib/require-project-access';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { deleteSecret, findVault, getOrCreateVault, listSecrets, putSecret, serializeSecret, VaultError } from '@/lib/vault/vault';

type Params = { params: Promise<{ projectId: string }> };

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

function userParam(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value.trim().slice(0, 256) : null;
}

/**
 * GET — the shared vault's secrets, end users' vaults (with their secret
 * names), and the latest uses. `?external_user_id=` reads one user's secrets.
 */
export async function GET(req: NextRequest, { params }: Params) {
    const { projectId } = await params;
    const access = await requireProjectAccess(projectId);
    if (!access.ok) return access.response;
    const db = createAdminClient();
    try {
        const user = userParam(req.nextUrl.searchParams.get('external_user_id'));
        if (user) {
            const vault = await findVault(db, projectId, user);
            return NextResponse.json({ vault_id: vault ? `vault_${vault.id}` : null, secrets: vault ? (await listSecrets(db, vault.id)).map(serializeSecret) : [] });
        }
        const shared = await findVault(db, projectId, null);
        const [{ data: userVaults }, { data: uses }] = await Promise.all([
            db.from('agent_vaults').select('id, external_user_id, updated_at').eq('project_id', projectId).not('external_user_id', 'is', null).order('updated_at', { ascending: false }).limit(100),
            db.from('agent_vault_secret_uses').select('secret_name, external_user_id, agent_id, surface, tool, host, allowed, used_at').eq('project_id', projectId).order('used_at', { ascending: false }).limit(50),
        ]);
        const vaultRows = (userVaults ?? []) as Array<{ id: string; external_user_id: string; updated_at: string }>;
        const counts = new Map<string, string[]>();
        const files = new Map<string, string[]>();
        if (vaultRows.length > 0) {
            const ids = vaultRows.map((v) => v.id);
            const [{ data: names }, { data: fileRows }] = await Promise.all([
                db.from('agent_vault_secrets').select('vault_id, name').in('vault_id', ids),
                db.from('agent_vault_files').select('vault_id, filename').in('vault_id', ids),
            ]);
            for (const row of (names ?? []) as Array<{ vault_id: string; name: string }>) counts.set(row.vault_id, [...(counts.get(row.vault_id) ?? []), row.name]);
            for (const row of (fileRows ?? []) as Array<{ vault_id: string; filename: string }>) files.set(row.vault_id, [...(files.get(row.vault_id) ?? []), row.filename]);
        }
        return NextResponse.json({
            can_manage: ['owner', 'admin'].includes(access.role),
            shared: {
                vault_id: shared ? `vault_${shared.id}` : null,
                secrets: shared ? (await listSecrets(db, shared.id)).map(serializeSecret) : [],
            },
            user_vaults: vaultRows.map((v) => ({ vault_id: `vault_${v.id}`, external_user_id: v.external_user_id, updated_at: v.updated_at, secrets: (counts.get(v.id) ?? []).sort(), files: (files.get(v.id) ?? []).sort() })),
            uses: uses ?? [],
        });
    } catch (error) {
        console.error('[vault console]', error);
        return fail(500, 'We couldn\'t load the vault. Try again.');
    }
}

/** POST — save a secret: { name, value?, allowed_hosts, description?, external_user_id? }. */
export async function POST(req: NextRequest, { params }: Params) {
    const { projectId } = await params;
    const access = await requireProjectAccess(projectId);
    if (!access.ok) return access.response;
    if (!['owner', 'admin'].includes(access.role)) return fail(403, 'Only project owners and admins can change the vault.');
    let body: Record<string, unknown>;
    try {
        body = await req.json() as Record<string, unknown>;
    } catch {
        return fail(400, 'Send the secret as JSON.');
    }
    const db = createAdminClient();
    try {
        const vault = await getOrCreateVault(db, projectId, userParam(body.external_user_id));
        const { secret, created } = await putSecret(db, {
            organizationId: access.organizationId,
            vault,
            name: body.name,
            // An empty value on an edit keeps the saved one.
            value: typeof body.value === 'string' && body.value.length > 0 ? body.value : undefined,
            allowedHosts: body.allowed_hosts,
            description: body.description,
        });
        return NextResponse.json({ secret: serializeSecret(secret) }, { status: created ? 201 : 200 });
    } catch (error) {
        if (error instanceof VaultError) return fail(400, error.message);
        console.error('[vault console]', error);
        return fail(500, 'We couldn\'t save the secret. Try again.');
    }
}

/** DELETE ?name=&external_user_id= — remove a secret. */
export async function DELETE(req: NextRequest, { params }: Params) {
    const { projectId } = await params;
    const access = await requireProjectAccess(projectId);
    if (!access.ok) return access.response;
    if (!['owner', 'admin'].includes(access.role)) return fail(403, 'Only project owners and admins can change the vault.');
    const name = req.nextUrl.searchParams.get('name') ?? '';
    const db = createAdminClient();
    try {
        const vault = await findVault(db, projectId, userParam(req.nextUrl.searchParams.get('external_user_id')));
        if (!vault || !(await deleteSecret(db, vault.id, name))) return fail(404, 'No secret by that name.');
        return NextResponse.json({ deleted: true });
    } catch (error) {
        console.error('[vault console]', error);
        return fail(500, 'We couldn\'t delete the secret. Try again.');
    }
}

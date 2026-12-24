import { adminUsers } from '@/lib/auth/admin-users';
import { getProjectAccessContext, type ProjectAccessContext } from '@/lib/edge-integrations/access';
import { createAdminClient } from '@/lib/supabaseAdmin';

/**
 * Who manages a project's API keys: the organization's owner and its admins. Every route that
 * lists, creates, changes or revokes a key asks here. The database's own rules on `api_keys` still
 * name only the owner, so those routes read and write with the admin client after this check.
 */

export const API_KEYS_FORBIDDEN_MESSAGE =
    'Only owners and admins can manage API keys. Ask one of them to create a key for you, or to make you an admin.';

const MANAGERS_SHOWN = 5;

export function canManageApiKeys(access: ProjectAccessContext): boolean {
    return access.isOwner || access.membershipRole === 'owner' || access.membershipRole === 'admin';
}

export type ApiKeyAccess =
    | { ok: true; access: ProjectAccessContext }
    | { ok: false; status: 403 | 404; error: string; code: string };

export async function requireApiKeyManager(projectId: string, userId: string): Promise<ApiKeyAccess> {
    const access = await getProjectAccessContext(projectId, userId);
    if (!access) return { ok: false, status: 404, error: 'Project not found', code: 'project_not_found' };
    if (!canManageApiKeys(access)) {
        return { ok: false, status: 403, error: API_KEYS_FORBIDDEN_MESSAGE, code: 'api_keys_need_admin' };
    }
    return { ok: true, access };
}

export interface ApiKeyManager { name: string; role: 'owner' | 'admin' }

/** The people a member can ask, the owner first. */
export async function apiKeyManagers(organizationId: string): Promise<ApiKeyManager[]> {
    const db = createAdminClient();
    const [{ data: organization }, { data: admins }] = await Promise.all([
        db.from('organizations').select('owner_id').eq('id', organizationId).maybeSingle(),
        db.from('organization_members').select('user_id').eq('organization_id', organizationId).eq('role', 'admin').order('joined_at', { ascending: true }).limit(MANAGERS_SHOWN),
    ]);
    const ownerId = (organization as { owner_id?: string } | null)?.owner_id;
    const people: Array<{ id: string; role: ApiKeyManager['role'] }> = [
        ...(ownerId ? [{ id: ownerId, role: 'owner' as const }] : []),
        ...((admins ?? []) as Array<{ user_id: string }>).filter((row) => row.user_id !== ownerId).map((row) => ({ id: row.user_id, role: 'admin' as const })),
    ].slice(0, MANAGERS_SHOWN);

    const named = await Promise.all(people.map(async ({ id, role }) => {
        const { data, error } = await adminUsers.getUserById(id);
        if (error || !data?.user) return null;
        const metadata = (data.user.user_metadata ?? {}) as Record<string, unknown>;
        const name = [metadata.full_name, metadata.name, data.user.email]
            .find((value): value is string => typeof value === 'string' && value.trim().length > 0);
        return name ? { name: name.trim(), role } : null;
    }));
    return named.filter((person): person is ApiKeyManager => person !== null);
}

/**
 * A project's default tenant, for apps that have one tenant (themselves).
 *
 * A session made with `external_user_id` and no `tenant_id` lands here: the
 * tenant is created on first use, and so is the end user under it. An end
 * user someone suspended stays suspended; nothing here reactivates them.
 */
import type { createAdminClient } from '@/lib/supabaseAdmin';
import type { SubscriptionTier } from '@/lib/entitlements';

type Admin = ReturnType<typeof createAdminClient>;

export const DEFAULT_TENANT_EXTERNAL_ID = 'default';

export type DefaultScope =
    | { ok: true; tenantId: string }
    | { ok: false; status: number; message: string; code: string };

export async function resolveDefaultTenantUser(db: Admin, projectId: string, tier: SubscriptionTier, externalUserId: string): Promise<DefaultScope> {
    let { data: tenant } = await db.from('platform_tenants').select('id, status')
        .eq('project_id', projectId).eq('external_id', DEFAULT_TENANT_EXTERNAL_ID).maybeSingle();
    if (!tenant) {
        const { checkTenantCap } = await import('@/lib/embedded/limits');
        const cap = await checkTenantCap(db as never, projectId, tier);
        if (!cap.ok) return { ok: false, status: 402, message: cap.message, code: cap.code };
        // Two first sessions at once both get here: the upsert keeps one tenant.
        const { data: made, error } = await db.from('platform_tenants')
            .upsert({ project_id: projectId, external_id: DEFAULT_TENANT_EXTERNAL_ID, name: 'Default', metadata: {}, status: 'active' }, { onConflict: 'project_id,external_id', ignoreDuplicates: true })
            .select('id, status').maybeSingle();
        tenant = made ?? (await db.from('platform_tenants').select('id, status')
            .eq('project_id', projectId).eq('external_id', DEFAULT_TENANT_EXTERNAL_ID).maybeSingle()).data;
        if (error && !tenant) return { ok: false, status: 500, message: 'Could not create the default tenant', code: 'internal_error' };
    }
    if (!tenant) return { ok: false, status: 500, message: 'Could not create the default tenant', code: 'internal_error' };
    if ((tenant.status as string) !== 'active') return { ok: false, status: 403, message: 'Tenant is not active', code: 'tenant_suspended' };
    const tenantId = tenant.id as string;

    const { data: user } = await db.from('platform_users').select('id, status')
        .eq('project_id', projectId).eq('tenant_id', tenantId).eq('external_id', externalUserId).maybeSingle();
    if (user) {
        if ((user.status as string) !== 'active') return { ok: false, status: 403, message: 'User is not active', code: 'user_not_found' };
        return { ok: true, tenantId };
    }
    const { error: userError } = await db.from('platform_users')
        .upsert({ project_id: projectId, tenant_id: tenantId, external_id: externalUserId, roles: [], groups: [], metadata: {}, status: 'active' }, { onConflict: 'tenant_id,external_id', ignoreDuplicates: true });
    if (userError) return { ok: false, status: 500, message: 'Could not create the end user', code: 'internal_error' };
    return { ok: true, tenantId };
}

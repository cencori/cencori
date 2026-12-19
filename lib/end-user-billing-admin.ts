import 'server-only';

import { getAuthUser } from '@/lib/auth/get-auth-user';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { createServerClient } from '@/lib/supabaseServer';

/** The signed-in user, if they own or admin the project's organization. */
export async function projectBillingAdmin(projectId: string) {
    const supabase = await createServerClient();
    const { data: { user }, error: userError } = await getAuthUser(supabase);
    if (userError || !user) return { error: 'Unauthorized', status: 401 } as const;

    const admin = createAdminClient();
    const { data: project } = await admin
        .from('projects')
        .select('id, organization_id, organizations!inner(owner_id)')
        .eq('id', projectId)
        .maybeSingle();
    if (!project) return { error: 'Project not found', status: 404 } as const;

    const ownerId = (project.organizations as { owner_id?: string } | null)?.owner_id || null;
    if (ownerId !== user.id) {
        const { data: membership } = await admin
            .from('organization_members')
            .select('role')
            .eq('organization_id', project.organization_id)
            .eq('user_id', user.id)
            .maybeSingle();
        if (!membership || !['admin', 'owner'].includes(membership.role)) {
            return { error: 'Forbidden - Admin access required', status: 403 } as const;
        }
    }
    return { project: project as { id: string; organization_id: string }, user, admin };
}

import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/auth/get-auth-user';
import { apiKeyManagers, canManageApiKeys } from '@/lib/api-key-access';
import { getProjectAccessContext } from '@/lib/edge-integrations/access';
import { createServerClient } from '@/lib/supabaseServer';

/** GET: whether this person can manage the project's API keys and, when they can't, who can. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
    const supabase = await createServerClient();
    const { data: { user }, error } = await getAuthUser(supabase);
    if (error || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const access = await getProjectAccessContext((await params).projectId, user.id);
    if (!access) return NextResponse.json({ error: 'Project not found' }, { status: 404 });
    if (canManageApiKeys(access)) return NextResponse.json({ canManage: true, managers: [] });
    return NextResponse.json({ canManage: false, managers: await apiKeyManagers(access.organizationId) });
}

/**
 * POST   /api/studio/business  { name, profile? }
 *        A new business for the signed-in person, set up like signup's business
 *        track: a business account on the free trial (with its trial credit),
 *        its project, and them as owner. Up to MAX_BUSINESSES each. `profile`
 *        (categories, hours, address, website, description) is what its staff
 *        are told about it (lib/studio/business-profile.ts).
 * GET    /api/studio/business?project_id=   The business's profile, to edit.
 * PUT    /api/studio/business  { project_id, profile }   Change the profile.
 * PATCH  /api/studio/business  { organization_id, name }
 *        Rename a business (the organization): owners and admins, 1–48
 *        characters. The slug and everything else stay as they are.
 * DELETE /api/studio/business  { organization_id, confirm }
 *        Delete a business and everything in it: the owner only, with its exact
 *        name typed to confirm. Business accounts only: a developer organization
 *        (API keys, logs, console projects) is deleted from the console, never here.
 */

import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/auth/get-auth-user';
import { createServerClient } from '@/lib/supabaseServer';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { createBusiness } from '@/lib/studio/create-business';
import { requireProjectAccess } from '@/lib/require-project-access';
import { BUSINESS_CATEGORIES, getBusinessProfile, saveBusinessProfile } from '@/lib/studio/business-profile';

const fail = (message: string, status = 400) => NextResponse.json({ error: message }, { status });

function cleanName(value: unknown): string {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

export async function POST(req: NextRequest) {
    const { data: { user } } = await getAuthUser(await createServerClient());
    if (!user) return fail('Unauthorized', 401);
    const body = await req.json().catch(() => null) as { name?: unknown; profile?: unknown } | null;
    const name = cleanName(body?.name);
    if (!name) return fail('Give your business a name.');
    if (name.length > 48) return fail('Keep it to 48 characters or fewer.');

    const db = createAdminClient();
    const created = await createBusiness(db, { ownerId: user.id, name, profile: body?.profile });
    if (!created.ok) return fail(created.message, created.status);
    const { organizationId, projectId } = created.business;
    return NextResponse.json({ organization_id: organizationId, project_id: projectId, name }, { status: 201 });
}

export async function GET(req: NextRequest) {
    const projectId = req.nextUrl.searchParams.get('project_id') ?? '';
    if (!/^[0-9a-f-]{36}$/i.test(projectId)) return fail('Say which business.');
    const access = await requireProjectAccess(projectId);
    if (!access.ok) return access.response;
    const found = await getBusinessProfile(createAdminClient(), projectId);
    return NextResponse.json({ profile: found?.profile ?? null, categories: BUSINESS_CATEGORIES }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function PUT(req: NextRequest) {
    const body = await req.json().catch(() => null) as { project_id?: unknown; profile?: unknown } | null;
    const projectId = typeof body?.project_id === 'string' && /^[0-9a-f-]{36}$/i.test(body.project_id) ? body.project_id : null;
    if (!projectId) return fail('Say which business.');
    const access = await requireProjectAccess(projectId);
    if (!access.ok) return access.response;
    if (!['owner', 'admin'].includes(access.role)) return fail('Only owners and admins can change the business profile.', 403);
    const profile = await saveBusinessProfile(createAdminClient(), projectId, body?.profile);
    if (!profile) return fail('Couldn\'t save it. Try again.', 502);
    return NextResponse.json({ profile });
}

export async function PATCH(req: NextRequest) {
    const { data: { user } } = await getAuthUser(await createServerClient());
    if (!user) return fail('Unauthorized', 401);
    const body = await req.json().catch(() => null) as { organization_id?: unknown; name?: unknown } | null;
    const organizationId = typeof body?.organization_id === 'string' && /^[0-9a-f-]{36}$/i.test(body.organization_id) ? body.organization_id : null;
    if (!organizationId) return fail('Say which business.');
    const name = typeof body?.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : '';
    if (!name) return fail('Give your business a name.');
    if (name.length > 48) return fail('Keep it to 48 characters or fewer.');

    const db = createAdminClient();
    const { data: organization } = await db.from('organizations').select('owner_id').eq('id', organizationId).maybeSingle();
    if (!organization) return fail('Business not found.', 404);
    if (organization.owner_id !== user.id) {
        const { data: membership } = await db.from('organization_members').select('role').eq('organization_id', organizationId).eq('user_id', user.id).maybeSingle();
        const role = membership?.role as string | undefined;
        if (!membership) return fail('Business not found.', 404);
        if (role !== 'owner' && role !== 'admin') return fail('Only owners and admins can rename the business.', 403);
    }
    const { error } = await db.from('organizations').update({ name }).eq('id', organizationId);
    if (error) return fail('Couldn\'t rename it. Try again.', 502);
    return NextResponse.json({ name });
}

export async function DELETE(req: NextRequest) {
    const { data: { user } } = await getAuthUser(await createServerClient());
    if (!user) return fail('Unauthorized', 401);
    const body = await req.json().catch(() => null) as { organization_id?: unknown; confirm?: unknown } | null;
    const organizationId = typeof body?.organization_id === 'string' && /^[0-9a-f-]{36}$/i.test(body.organization_id) ? body.organization_id : null;
    if (!organizationId) return fail('Say which business.');
    const db = createAdminClient();
    const { data: organization } = await db.from('organizations').select('name, owner_id, account_type').eq('id', organizationId).maybeSingle();
    if (!organization) return fail('Business not found.', 404);
    if (organization.owner_id !== user.id) return fail('Only the owner can delete a business.', 403);
    if (organization.account_type !== 'business') return fail('This is a developer organization. Delete it from the console.', 403);
    if (typeof body?.confirm !== 'string' || body.confirm.trim() !== organization.name) return fail('Type the business\'s name exactly to confirm.');
    const { error } = await db.from('organizations').delete().eq('id', organizationId);
    if (error) {
        console.error('[studio/business] delete failed', organizationId, error.message);
        return fail('Couldn\'t delete it. Try again.', 502);
    }
    return NextResponse.json({ deleted: true });
}

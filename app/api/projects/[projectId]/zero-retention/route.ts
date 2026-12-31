import { NextRequest, NextResponse } from 'next/server';
import { writeAuditLog } from '@/lib/audit-log';
import { hasFeature, type SubscriptionTier } from '@/lib/entitlements';
import { SUPPORTED_PROVIDERS } from '@/lib/providers/config';
import { offersZeroRetention } from '@/lib/gateway/zero-retention';
import { requireProjectAccess } from '@/lib/require-project-access';
import { featureGateResponse } from '@/lib/require-tier-feature';
import { createAdminClient } from '@/lib/supabaseAdmin';

type Params = { params: Promise<{ projectId: string }> };

/** The switch, whether the plan includes it, and the models whose provider keeps nothing either. */
export async function GET(_req: NextRequest, { params }: Params) {
    const { projectId } = await params;
    const access = await requireProjectAccess(projectId);
    if (!access.ok) return access.response;

    const { data, error } = await createAdminClient()
        .from('projects').select('zero_data_retention').eq('id', projectId).single();
    if (error) return NextResponse.json({ error: 'Could not load this setting' }, { status: 500 });

    return NextResponse.json({
        enabled: data.zero_data_retention === true,
        included: hasFeature(access.subscriptionTier as SubscriptionTier, 'zeroDataRetention'),
        models: SUPPORTED_PROVIDERS.flatMap((provider) => provider.models
            .filter((model) => offersZeroRetention(provider.id, model.id))
            .map((model) => ({ id: model.id, name: model.name, provider: provider.name }))),
    });
}

export async function PUT(req: NextRequest, { params }: Params) {
    const { projectId } = await params;
    const access = await requireProjectAccess(projectId);
    if (!access.ok) return access.response;
    // What is kept about everyone's customers isn't for any member to change.
    if (access.role !== 'owner' && access.role !== 'admin') {
        return NextResponse.json({ error: 'Only an owner or admin can change this' }, { status: 403 });
    }

    const body = await req.json().catch(() => null) as { enabled?: unknown } | null;
    if (typeof body?.enabled !== 'boolean') {
        return NextResponse.json({ error: 'enabled must be true or false' }, { status: 400 });
    }
    // Turning it off is never gated: an organization that leaves Enterprise keeps its protection until it says so.
    if (body.enabled && !hasFeature(access.subscriptionTier as SubscriptionTier, 'zeroDataRetention')) {
        return featureGateResponse('zeroDataRetention', 'enterprise');
    }

    const { error } = await createAdminClient()
        .from('projects').update({ zero_data_retention: body.enabled }).eq('id', projectId);
    if (error) {
        console.error('[ZeroRetention] Could not save the setting:', error.message);
        return NextResponse.json({ error: 'Could not save this setting' }, { status: 500 });
    }

    writeAuditLog({
        organizationId: access.organizationId,
        projectId,
        category: 'security',
        action: 'updated',
        resourceType: 'project',
        resourceId: projectId,
        actorId: access.userId,
        actorIp: req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || null,
        actorType: 'user',
        description: `Turned zero data retention ${body.enabled ? 'on' : 'off'}`,
        metadata: { zero_data_retention: body.enabled },
    });
    return NextResponse.json({ enabled: body.enabled });
}

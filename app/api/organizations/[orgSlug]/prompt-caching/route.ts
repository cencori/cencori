import { getAuthUser } from "@/lib/auth/get-auth-user";
import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { createServerClient } from '@/lib/supabaseServer';
import { getPricingFromDB } from '@/lib/providers/pricing';
import { lagosDays, summarizePromptCache, type PromptCacheStatRow } from '@/lib/cache/prompt-cache-savings';

/**
 * GET /api/organizations/:orgSlug/prompt-caching
 *
 * The home "Prompt caching" card: the share of prompt tokens read from the
 * provider's cache and the estimated savings over the last 7 days, day by day.
 * `available: false` when the database can't report it yet (the stats function
 * or a token column is missing), so the card says so instead of showing 0.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ orgSlug: string }> }) {
    const { orgSlug } = await params;
    const supabase = await createServerClient();
    const admin = createAdminClient();

    const { data: { user }, error: userError } = await getAuthUser(supabase);
    if (userError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const { data: org } = await admin.from('organizations').select('id').eq('slug', orgSlug).maybeSingle();
    if (!org) return NextResponse.json({ error: 'Organization not found' }, { status: 404 });
    const { data: member } = await admin.from('organization_members').select('user_id').eq('organization_id', org.id).eq('user_id', user.id).maybeSingle();
    if (!member) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });

    const days = lagosDays(7);
    const empty = await summarizePromptCache([], days, async () => null);
    const { data: projects } = await admin.from('projects').select('id').eq('organization_id', org.id);
    const projectIds = (projects ?? []).map((p) => p.id as string);
    if (projectIds.length === 0) return NextResponse.json({ available: true, ...empty });

    const { data, error } = await admin.rpc('org_prompt_cache_stats', {
        p_project_ids: projectIds,
        p_start: `${days[0]}T00:00:00+01:00`,
    });
    if (error) {
        console.error('[prompt caching] org_prompt_cache_stats failed:', error.code, error.message);
        return NextResponse.json({ available: false, ...empty });
    }

    const summary = await summarizePromptCache((data ?? []) as PromptCacheStatRow[], days, async (provider, model) => {
        const pricing = await getPricingFromDB(provider, model);
        return { input: pricing.inputPer1KTokens, cachedInput: pricing.cachedInputPer1KTokens, markupPercent: pricing.cencoriMarkupPercentage ?? 0 };
    });
    return NextResponse.json({ available: true, ...summary });
}

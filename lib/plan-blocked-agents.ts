import 'server-only';

import { planAllowsModel } from '@/lib/gateway/model-id';
import { normalizeManifest } from '@/lib/embedded/manifest';
import type { createAdminClient } from '@/lib/supabaseAdmin';

type Admin = ReturnType<typeof createAdminClient>;

export interface PlanBlockedAgent {
    id: string;
    name: string;
    model: string;
    /** The default plan whose model list leaves the agent's model out. */
    plan: string;
}

/**
 * Published agents that can't answer new customers (website and link visitors
 * included), because the project charges its customers and its default plan's
 * model list leaves out the model the agent runs on.
 */
export async function planBlockedAgents(db: Admin, projectId: string): Promise<PlanBlockedAgent[]> {
    const { data: project, error: projectError } = await db.from('projects').select('end_user_billing_enabled').eq('id', projectId).maybeSingle();
    if (projectError) throw projectError;
    if (project?.end_user_billing_enabled !== true) return [];

    // The database's own choice of default plan, so this can't disagree with the live check.
    const { data: planData, error } = await db.rpc('end_user_rate_plan', { p_project_id: projectId, p_rate_plan_id: null });
    if (error) throw error;
    const plan = (Array.isArray(planData) ? planData[0] : planData) as { name?: string | null; allowed_models?: string[] | null } | null;
    const allowed = plan?.allowed_models;
    if (!allowed?.length) return [];

    const { data: agents, error: agentsError } = await db.from('agents').select('id,name,stable_version_id')
        .eq('project_id', projectId).eq('is_active', true).not('stable_version_id', 'is', null);
    if (agentsError) throw agentsError;
    const published = (agents ?? []) as Array<{ id: string; name: string; stable_version_id: string }>;
    if (published.length === 0) return [];

    const { data: versions, error: versionsError } = await db.from('agent_versions').select('id,config_json')
        .eq('project_id', projectId).in('id', published.map((agent) => agent.stable_version_id));
    if (versionsError) throw versionsError;
    const models = new Map(((versions ?? []) as Array<{ id: string; config_json: Record<string, unknown> | null }>)
        .map((version) => [version.id, normalizeManifest(version.config_json ?? {}).model?.trim() ?? '']));

    return published.flatMap((agent) => {
        const model = models.get(agent.stable_version_id);
        return model && !planAllowsModel(allowed, model) ? [{ id: agent.id, name: agent.name, model, plan: plan?.name ?? 'default' }] : [];
    });
}

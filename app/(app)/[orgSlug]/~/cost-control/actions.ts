'use server'

/**
 * The organization's Cost control page: every spend limit in one place, level
 * by level (organization > projects > customers), as /cost-control and
 * docs/platform/cost-control describe them. Any member may see it; owners
 * and admins may change it. The organization cap itself is read and set by
 * the billing actions (OrgSpendingCap).
 */
import { revalidatePath } from 'next/cache';
import { getAuthUser } from '@/lib/auth/get-auth-user';
import { createServerClient } from '@/lib/supabaseServer';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { getCurrentMonthSpend, updateBudgetSettings } from '@/lib/budgets';
import { writeAuditLog } from '@/lib/audit-log';
import { channelOwner, setCustomerBudget, viewBudget, type BudgetInput, type BudgetTarget, type CustomerBudgetView } from '@/lib/embedded/customer-budgets';

type Access = { orgId: string; canEdit: boolean; userId: string };

async function orgAccess(orgSlug: string): Promise<Access | { error: string }> {
    const supabase = await createServerClient();
    const { data: { user } } = await getAuthUser(supabase);
    if (!user) return { error: 'Unauthorized' };
    const db = createAdminClient();
    const { data: org } = await db.from('organizations').select('id, owner_id').eq('slug', orgSlug).maybeSingle();
    if (!org) return { error: 'Organization not found' };
    if (org.owner_id === user.id) return { orgId: org.id as string, canEdit: true, userId: user.id };
    const { data: membership } = await db
        .from('organization_members')
        .select('role')
        .eq('organization_id', org.id)
        .eq('user_id', user.id)
        .maybeSingle();
    if (!membership) return { error: 'Forbidden' };
    const role = (membership as { role?: string }).role;
    return { orgId: org.id as string, canEdit: role === 'owner' || role === 'admin', userId: user.id };
}

export type RatePlanSummary = {
    id: string;
    name: string;
    isDefault: boolean;
    dailyCostLimitUsd: number | null;
    monthlyCostLimitUsd: number | null;
    dailyTokenLimit: number | null;
    monthlyTokenLimit: number | null;
    requestsPerMinute: number | null;
    overageAction: string | null;
};

export type AgentCustomerBudget = CustomerBudgetView & {
    agentId: string | null;
    agentName: string;
    customerName: string;
    /** False for a budget set on the customer through the API: edit it there. */
    editable: boolean;
};

export type ProjectCostControl = {
    id: string;
    slug: string;
    name: string;
    monthlyBudget: number | null;
    spendCap: number | null;
    enforceSpendCap: boolean;
    alertsEnabled: boolean;
    currentSpend: number;
    endUserBillingEnabled: boolean;
    endUsers: number;
    ratePlans: RatePlanSummary[];
    agentBudgets: AgentCustomerBudget[];
};

export type CostControlState = { canEdit: boolean; projects: ProjectCostControl[] };

const num = (value: unknown): number | null => (value === null || value === undefined || value === '' ? null : Number(value));

export async function getCostControl(orgSlug: string): Promise<CostControlState | null> {
    const access = await orgAccess(orgSlug);
    if ('error' in access) return null;
    const db = createAdminClient();

    const { data: projectRows } = await db
        .from('projects')
        .select('id, slug, name, monthly_budget, spend_cap, enforce_spend_cap, budget_alerts_enabled, end_user_billing_enabled')
        .eq('organization_id', access.orgId)
        .order('created_at', { ascending: true });
    const projects = (projectRows ?? []) as Array<Record<string, unknown>>;
    const ids = projects.map((project) => project.id as string);
    if (ids.length === 0) return { canEdit: access.canEdit, projects: [] };

    const [plans, installations, tenants, agents] = await Promise.all([
        db.from('rate_plans')
            .select('id, project_id, name, is_default, daily_cost_limit_usd, monthly_cost_limit_usd, daily_token_limit, monthly_token_limit, requests_per_minute, overage_action')
            .in('project_id', ids).eq('is_active', true),
        // Only customers with a budget, or paused: the rest have nothing to show here.
        db.from('agent_installations')
            .select('id, project_id, tenant_id, agent_id, status, budget')
            .in('project_id', ids)
            .or('status.eq.disabled,budget->>max_spend_usd.not.is.null')
            .limit(1000),
        db.from('platform_tenants')
            .select('id, project_id, name, external_id, status, metadata')
            .in('project_id', ids)
            .limit(5000),
        db.from('agents').select('id, project_id, name').in('project_id', ids),
    ]);

    const agentName = new Map((agents.data ?? []).map((row) => [row.id as string, row.name as string]));
    const tenantById = new Map((tenants.data ?? []).map((row) => [row.id as string, row]));

    const targets: Array<{ projectId: string; target: BudgetTarget; agentId: string | null; editable: boolean }> = [];
    const installedPairs = new Set<string>();
    for (const row of installations.data ?? []) {
        installedPairs.add(`${row.tenant_id}:${row.agent_id}`);
        targets.push({
            projectId: row.project_id as string,
            agentId: row.agent_id as string,
            editable: true,
            target: { kind: 'installation', id: row.id as string, tenantId: row.tenant_id as string, status: row.status as string, raw: row.budget },
        });
    }
    for (const row of tenants.data ?? []) {
        const metadata = (row.metadata ?? {}) as Record<string, unknown>;
        if (!metadata.budget && row.status !== 'suspended') continue;
        const owner = channelOwner(row.external_id as string);
        targets.push({
            projectId: row.project_id as string,
            agentId: owner,
            // A website or WhatsApp customer's budget belongs to its agent and is edited
            // like an installation's; a budget on another customer covers every agent.
            editable: !!owner && !installedPairs.has(`${row.id}:${owner}`),
            target: { kind: 'tenant', id: row.id as string, tenantId: row.id as string, status: row.status as string, raw: metadata.budget, metadata },
        });
    }

    const views = await Promise.all(targets.map(async (item) => ({
        projectId: item.projectId,
        view: {
            ...(await viewBudget(db, item.projectId, item.target)),
            agentId: item.agentId,
            agentName: item.agentId ? agentName.get(item.agentId) ?? 'Deleted agent' : 'All agents',
            customerName: (tenantById.get(item.target.tenantId)?.name as string | undefined) ?? 'Unknown customer',
            editable: item.editable,
        } satisfies AgentCustomerBudget,
    })));

    const endUserCounts = await Promise.all(ids.map(async (id) => {
        const { count } = await db.from('end_users').select('id', { count: 'exact', head: true }).eq('project_id', id);
        return [id, count ?? 0] as const;
    }));
    const usersByProject = new Map(endUserCounts);
    const spends = await Promise.all(ids.map(async (id) => [id, await getCurrentMonthSpend(id).catch(() => 0)] as const));
    const spendByProject = new Map(spends);

    // Problems first: paused customers, then the ones at or over their budget.
    const rank = (item: AgentCustomerBudget) =>
        item.paused ? 0 : item.budget && item.spent !== null && item.spent >= item.budget.max_spend_usd ? 1 : 2;

    return {
        canEdit: access.canEdit,
        projects: projects.map((project) => {
            const id = project.id as string;
            return {
                id,
                slug: project.slug as string,
                name: project.name as string,
                monthlyBudget: num(project.monthly_budget),
                spendCap: num(project.spend_cap),
                enforceSpendCap: project.enforce_spend_cap === true,
                alertsEnabled: project.budget_alerts_enabled !== false,
                currentSpend: spendByProject.get(id) ?? 0,
                endUserBillingEnabled: project.end_user_billing_enabled === true,
                endUsers: usersByProject.get(id) ?? 0,
                ratePlans: (plans.data ?? []).filter((plan) => plan.project_id === id).map((plan) => ({
                    id: plan.id as string,
                    name: plan.name as string,
                    isDefault: plan.is_default === true,
                    dailyCostLimitUsd: num(plan.daily_cost_limit_usd),
                    monthlyCostLimitUsd: num(plan.monthly_cost_limit_usd),
                    dailyTokenLimit: num(plan.daily_token_limit),
                    monthlyTokenLimit: num(plan.monthly_token_limit),
                    requestsPerMinute: num(plan.requests_per_minute),
                    overageAction: (plan.overage_action as string | null) ?? null,
                })),
                agentBudgets: views.filter((item) => item.projectId === id).map((item) => item.view).sort((a, b) => rank(a) - rank(b)),
            };
        }),
    };
}

async function editableProject(orgSlug: string, projectId: string): Promise<{ access: Access } | { error: string }> {
    const access = await orgAccess(orgSlug);
    if ('error' in access) return { error: access.error };
    if (!access.canEdit) return { error: 'Only owners and admins can change spend limits.' };
    const db = createAdminClient();
    const { data: project } = await db.from('projects').select('id').eq('id', projectId).eq('organization_id', access.orgId).maybeSingle();
    if (!project) return { error: 'Project not found in this organization.' };
    return { access };
}

export async function updateProjectLimits(
    orgSlug: string,
    projectId: string,
    input: { monthlyBudget: number | null; spendCap: number | null; enforceSpendCap: boolean; alertsEnabled: boolean },
): Promise<{ success: true } | { error: string }> {
    const checked = await editableProject(orgSlug, projectId);
    if ('error' in checked) return checked;
    for (const value of [input.monthlyBudget, input.spendCap]) {
        if (value !== null && (!Number.isFinite(value) || value <= 0 || value > 1_000_000)) {
            return { error: 'Enter amounts above $0, up to $1,000,000, or leave them empty.' };
        }
    }
    const round = (value: number | null) => (value === null ? null : Math.round(value * 100) / 100);
    const result = await updateBudgetSettings(projectId, {
        monthlyBudget: round(input.monthlyBudget),
        spendCap: round(input.spendCap),
        enforceSpendCap: input.spendCap !== null && input.enforceSpendCap,
        alertsEnabled: input.alertsEnabled,
    });
    if (!result.success) return { error: 'Could not save these limits.' };
    writeAuditLog({
        organizationId: checked.access.orgId,
        projectId,
        category: 'budget',
        action: 'updated',
        resourceType: 'budget_settings',
        resourceId: projectId,
        actorType: 'user',
        actorId: checked.access.userId,
        description: 'Updated budget settings from Cost control',
        metadata: { changes: input },
    });
    revalidatePath(`/${orgSlug}/~/cost-control`);
    return { success: true };
}

export async function updateAgentCustomerBudget(
    orgSlug: string,
    input: { projectId: string; agentId: string; tenantId: string; budget: BudgetInput; resume: boolean },
): Promise<{ success: true } | { error: string }> {
    const checked = await editableProject(orgSlug, input.projectId);
    if ('error' in checked) return checked;
    const db = createAdminClient();
    const result = await setCustomerBudget(db, input);
    if (!result.ok) return { error: result.message };
    revalidatePath(`/${orgSlug}/~/cost-control`);
    return { success: true };
}

import "server-only";

import { randomBytes } from "crypto";
import type { createAdminClient } from "@/lib/supabaseAdmin";
import { startBusinessTrial } from "@/lib/business/plans";
import { grantTrialCredit } from "@/lib/business/trial-credit";
import { saveBusinessProfile } from "@/lib/studio/business-profile";
import { checksumConfig, type AgentVersionConfig } from "@/lib/embedded/agents";
import { isBusinessTemplate } from "@/lib/embedded/templates";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * Making a business and its employee, for Studio's own routes and for Tensor (which sets a
 * business up from a project's chat). A business is a business organization on the free trial,
 * with its trial credit, its owner as a member, and one project, "main", that everything of the
 * business hangs off (lib/studio/workspace.ts). Its employee is an agent in that project with a
 * draft version; it answers customers only once a version is published.
 */

/** How many business accounts one person may own: each comes with a free trial. */
export const MAX_BUSINESSES = 5;

const randomSlug = () => Array.from(randomBytes(20), (byte) => "abcdefghijklmnopqrstuvwxyz0123456789"[byte % 36]).join("");

export type CreatedBusiness = { organizationId: string; projectId: string; name: string };

export async function createBusiness(
    db: Admin,
    input: { ownerId: string; name: string; profile?: unknown },
): Promise<{ ok: true; business: CreatedBusiness } | { ok: false; message: string; status: number }> {
    const name = input.name.replace(/\s+/g, " ").trim();
    if (!name) return { ok: false, message: "Give your business a name.", status: 400 };
    if (name.length > 48) return { ok: false, message: "Keep it to 48 characters or fewer.", status: 400 };

    const { count } = await db.from("organizations").select("id", { count: "exact", head: true }).eq("owner_id", input.ownerId).eq("account_type", "business");
    if ((count ?? 0) >= MAX_BUSINESSES) {
        return { ok: false, message: `You can have up to ${MAX_BUSINESSES} businesses. Delete one you don't use to add another.`, status: 409 };
    }

    const { data: organization, error } = await db
        .from("organizations")
        .insert({ name, slug: randomSlug(), subscription_tier: "free", subscription_status: "active", monthly_requests_used: 0, owner_id: input.ownerId })
        .select("id")
        .single();
    if (error || !organization) return { ok: false, message: "Couldn't create the business. Try again.", status: 502 };
    const organizationId = organization.id as string;
    const undo = () => db.from("organizations").delete().eq("id", organizationId);

    const { error: memberError } = await db.from("organization_members").insert({ organization_id: organizationId, user_id: input.ownerId, role: "owner" });
    if (memberError) {
        await undo();
        return { ok: false, message: "Couldn't create the business. Try again.", status: 502 };
    }
    try {
        if (await startBusinessTrial(db as never, organizationId)) await grantTrialCredit(organizationId);
    } catch {
        await undo();
        return { ok: false, message: "Couldn't start the free trial. Try again.", status: 502 };
    }
    const { data: project, error: projectError } = await db
        .from("projects")
        .insert({ name, slug: "main", organization_id: organizationId, visibility: "private", region: "europe" })
        .select("id")
        .single();
    if (projectError || !project) {
        await undo();
        return { ok: false, message: "Couldn't create the business. Try again.", status: 502 };
    }
    // The profile is a bonus: the business exists without it, and it can be filled in later.
    if (input.profile) await saveBusinessProfile(db, project.id as string, input.profile).catch(() => null);
    return { ok: true, business: { organizationId, projectId: project.id as string, name } };
}

/**
 * A new employee (agent) in a business's project, with a draft 1.0.0, within the plan's number of
 * agents. `chosenId`, sent again after a dropped reply, hands back the same agent.
 */
export async function createEmployee(
    db: Admin,
    input: {
        organizationId: string;
        projectId: string;
        createdBy: string;
        name: string;
        description?: string | null;
        instructions: string;
        template?: unknown;
        model?: string | null;
        chosenId?: string | null;
    },
): Promise<{ ok: true; agentId: string; versionId: string; existed: boolean } | { ok: false; message: string; status: number }> {
    const { organizationId, projectId, chosenId } = input;
    if (chosenId) {
        const { data: existing } = await db.from("agents").select("id, project_id").eq("id", chosenId).maybeSingle();
        if (existing && existing.project_id !== projectId) return { ok: false, message: "Pick another id.", status: 409 };
        if (existing) {
            const { data: draft } = await db.from("agent_versions").select("id").eq("agent_id", chosenId).eq("project_id", projectId).order("created_at", { ascending: false }).limit(1).maybeSingle();
            if (draft) return { ok: true, agentId: chosenId, versionId: draft.id as string, existed: true };
        }
    }
    const { BUSINESS_DEFAULT_MODEL, getOrganizationPlan, modelAllowed } = await import("@/lib/business/plans");
    const plan = await getOrganizationPlan(db as never, organizationId);
    if (plan.accountType === "business") {
        // A trial whose welcome credit never landed gets it now, at setup.
        await import("@/lib/business/trial-credit").then(({ ensureTrialCredit }) => ensureTrialCredit(db as never, organizationId)).catch(() => undefined);
        const limit = plan.plan?.agents ?? 0;
        const { data: orgProjects } = await db.from("projects").select("id").eq("organization_id", organizationId);
        const { count } = await db.from("agents").select("id", { count: "exact", head: true }).in("project_id", (orgProjects ?? []).map((p) => p.id as string));
        if ((count ?? 0) >= limit) return { ok: false, message: `Your plan includes ${limit} agent${limit === 1 ? "" : "s"}. Upgrade to add another.`, status: 402 };
    } else {
        // Developer plans: agents per organization (Free 1).
        const { checkAgentCap } = await import("@/lib/embedded/limits");
        const cap = await checkAgentCap(db as never, projectId);
        if (!cap.ok) return { ok: false, message: cap.message, status: 402 };
    }
    // A new agent starts on the model asked for, if the plan allows it or it runs on the
    // project's own key; with none named, on the project's own key if it has one; else on
    // Cencori's default (below Business, the only managed model).
    const { modelRunsOnOwnKey, ownKeyDefaultModel } = await import("@/lib/embedded/own-key-models");
    const asked = input.model && (modelAllowed(plan, input.model) || await modelRunsOnOwnKey(db as never, projectId, input.model)) ? input.model : null;
    const model = asked || await ownKeyDefaultModel(db as never, projectId) || BUSINESS_DEFAULT_MODEL;
    const config: AgentVersionConfig = { model, instructions: input.instructions };
    // A business template marks the agent (for its setup checklist and app tools) and lets it close
    // finished conversations.
    if (isBusinessTemplate(input.template)) {
        config.template = input.template;
        config.system_tools = { end_conversation: {}, request_callback: {}, take_payments: {} };
    }
    const { data: agent, error: agentError } = await db
        .from("agents")
        .insert({
            ...(chosenId ? { id: chosenId } : {}),
            project_id: projectId,
            name: input.name,
            description: input.description || null,
            blueprint: "custom",
            is_active: true,
            shadow_mode: true,
        })
        .select("id")
        .single();
    if (agentError || !agent) return { ok: false, message: "Could not create the agent. Try again.", status: 502 };
    const { data: version, error: versionError } = await db
        .from("agent_versions")
        .insert({
            agent_id: agent.id,
            project_id: projectId,
            version: "1.0.0",
            status: "draft",
            config_json: config,
            requirements_json: {},
            visibility: "private",
            checksum: checksumConfig(config),
            created_by: input.createdBy,
        })
        .select("id")
        .single();
    if (versionError || !version) {
        await db.from("agents").delete().eq("project_id", projectId).eq("id", agent.id);
        return { ok: false, message: "Could not create the agent draft. Try again.", status: 502 };
    }
    return { ok: true, agentId: agent.id as string, versionId: version.id as string, existed: false };
}

import type { SupabaseClient } from "@supabase/supabase-js";

/** projects.region is checked but not read: everything runs in Lagos (see CreateProjectDialog). */
const STORED_REGION = "af-south-1";

export const DEFAULT_PROJECT = { name: "Default project", slug: "default" } as const;

export type DefaultProject = { id: string; name: string; slug: string };

/**
 * The organization's first project, created when it has none, so nobody meets a console whose
 * project pages (Settings, Memory, Agents…) have nothing to open.
 *
 * `db` is the signed-in user's client: row security decides whether they may create it. Returns
 * null when there is no project and one couldn't be made (an organization that needs Pro first).
 */
export async function ensureDefaultProject(
    db: SupabaseClient,
    organizationId: string,
    project: { name: string; slug: string } = DEFAULT_PROJECT,
): Promise<DefaultProject | null> {
    const first = () => db
        .from("projects")
        .select("id, name, slug")
        .eq("organization_id", organizationId)
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle();

    const existing = await first();
    if (existing.data) return existing.data as DefaultProject;
    // Not knowing isn't the same as having none: never create on a failed read.
    if (existing.error) {
        console.error("[DefaultProject] lookup failed:", existing.error.message);
        return null;
    }

    const created = await db
        .from("projects")
        .insert({
            name: project.name,
            slug: project.slug,
            organization_id: organizationId,
            visibility: "private",
            region: STORED_REGION,
        })
        .select("id, name, slug")
        .single();
    if (created.data) return created.data as DefaultProject;

    // Two pages opened at once both found none; the database let one create it.
    const winner = await first();
    if (winner.data) return winner.data as DefaultProject;
    console.error("[DefaultProject] create failed:", created.error?.message);
    return null;
}

import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { botsPreview } from "@/lib/tensor-bots";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/**
 * All of their projects, for the apps' Projects page on the bots layout: each with the bots whose
 * computers it is on (its own copy on each, lib/tensor-bot-computer.ts), and its live address when
 * it is published. Bots' own computers are not projects and are not here.
 */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  if (!botsPreview(session.user)) return json({ error: "Bots are not available on this account yet." }, 403);
  const { admin } = session;
  const userId = session.user.id;
  try {
    const [{ data: tasks }, { data: bots }, { data: copies }, { data: deployments }, { data: git }] = await Promise.all([
      admin
        .from("tensor_cloud_tasks")
        .select("id, project_name, host_task_id, updated_at, created_at, status, kind, active_at")
        .eq("user_id", userId)
        .not("project_name", "is", null)
        .is("archived_at", null)
        .not("status", "in", "(deleted,failed,spare)")
        .order("updated_at", { ascending: false })
        .limit(200),
      admin.from("tensor_bots").select("id, name, task_id").eq("user_id", userId).is("archived_at", null),
      admin.from("tensor_project_copies").select("project_id, host_task_id").eq("user_id", userId),
      admin.from("tensor_cloud_deployments").select("task_id, name, published_at").eq("user_id", userId),
      admin.from("tensor_cloud_git").select("task_id, repository").eq("user_id", userId),
    ]);
    const botByComputer = new Map(((bots ?? []) as Array<{ id: string; name: string; task_id: string | null }>).filter((bot) => bot.task_id).map((bot) => [bot.task_id!, { id: bot.id, name: bot.name }]));
    const onCopies = new Map<string, string[]>();
    for (const copy of (copies ?? []) as Array<{ project_id: string; host_task_id: string }>) {
      onCopies.set(copy.project_id, [...(onCopies.get(copy.project_id) ?? []), copy.host_task_id]);
    }
    const { readTensorCloudConfig } = await import("@/lib/tensor-cloud");
    const { sitesDomainOf, isActiveProject } = await import("@/lib/tensor-cloud-tasks");
    const config = readTensorCloudConfig();
    const domain = config ? await sitesDomainOf(config).catch(() => null) : null;
    const live = new Map(
      ((deployments ?? []) as Array<{ task_id: string; name: string; published_at: string | null }>)
        .filter((row) => row.published_at)
        .map((row) => [row.task_id, domain ? `${row.name}.${domain}` : row.name]),
    );
    const repos = new Map(((git ?? []) as Array<{ task_id: string; repository: string }>).map((row) => [row.task_id, row.repository]));
    type Row = { id: string; project_name: string; host_task_id: string | null; updated_at: string; created_at: string; status: string; kind: string | null; active_at: string | null };
    const projects = ((tasks ?? []) as Row[])
      // A bot's own computer is not a project.
      .filter((row) => !botByComputer.has(row.id))
      .map((row) => {
        const hosts = [row.host_task_id, ...(onCopies.get(row.id) ?? [])].filter((host): host is string => Boolean(host));
        return {
          projectId: row.id,
          name: row.project_name,
          bots: [...new Set(hosts)].map((host) => botByComputer.get(host)).filter((bot): bot is { id: string; name: string } => Boolean(bot)),
          published: live.get(row.id) ?? null,
          repository: repos.get(row.id) ?? null,
          updatedAt: row.updated_at,
          // Not used for a week: set aside, not counted, in use again once opened or worked on.
          active: isActiveProject(row),
        };
      });
    return json({ projects });
  } catch (error) {
    console.error("[Tensor Bots] Listing projects failed", error);
    return json({ error: "Tensor could not load your projects." }, 503);
  }
}

import type { NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { authenticateTensorCloudTask } from "@/lib/tensor-cloud-tasks";

/** Whether a project lives on (or has a copy on) a given computer of the same person. */
export async function hostedOn(admin: ReturnType<typeof createAdminClient>, projectId: string, computerId: string, userId: string): Promise<boolean> {
  const [{ data: home }, { data: copy }] = await Promise.all([
    admin.from("tensor_cloud_tasks").select("id").eq("id", projectId).eq("host_task_id", computerId).eq("user_id", userId).maybeSingle(),
    admin.from("tensor_project_copies").select("project_id").eq("project_id", projectId).eq("host_task_id", computerId).maybeSingle(),
  ]);
  return Boolean(home || copy);
}

/**
 * Who is asking about a project: its owner, signed in, or the project's own agent.
 *
 * The agent works inside the project's machine, which holds the project's credential (the task
 * token it makes model calls with). With it, the agent can do some of what the owner can do with
 * the project's settings, so that someone can ask Tensor to "make it live" and have it done. It
 * acts only for the project the credential is for, and only in the ways a route lets it
 * (`agentMethods`): it may publish and push, but not unpublish or delete. Connecting a repository,
 * when they ask for it, is a tool of the conversation (lib/tensor-project-tools.ts), which knows who
 * is asking; this credential alone does not.
 *
 * Returns null for no one, "forbidden" for the agent asking for something it may not do.
 */
export async function authenticateProjectRequest(
  request: NextRequest,
  taskId: string,
  agentMethods: readonly string[],
): Promise<{ admin: ReturnType<typeof createAdminClient>; user: { id: string }; agent: boolean } | "forbidden" | null> {
  const admin = createAdminClient();
  const agent = await authenticateTensorCloudTask(admin, request.headers.get("authorization"));
  if (agent === null) return null;
  if (agent) {
    if (!agentMethods.includes(request.method)) return "forbidden";
    // Its own project, or one its computer holds: a bot's computer works on projects in folders,
    // and publishes and pushes each as that project, never as itself.
    if (agent.taskId !== taskId && !(await hostedOn(admin, taskId, agent.taskId, agent.userId))) return "forbidden";
    return { admin, user: { id: agent.userId }, agent: true };
  }
  const session = await authenticateTensorBillingRequest(request);
  return session ? { admin: session.admin, user: { id: session.user.id }, agent: false } : null;
}

import { NextRequest } from "next/server";
import { waitUntil } from "@vercel/functions";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { readTask, readTaskWithRole } from "@/lib/tensor-cloud-tasks";
import { isUuid } from "@/lib/tensor-data";
import { teamChanged, teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { removeMember, setRole } from "@/lib/tensor-teams";

type Context = { params: Promise<{ id: string; userId: string }> };

/** Changes someone's role on the project: `{ role: "admin" | "member" }`. Its owner only. */
export async function PATCH(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  const { id, userId } = await context.params;
  if (!isUuid(userId)) return teamJson({ error: "That person is not on this project." }, 404);
  let body: { role?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return teamJson({ error: "That request is invalid." }, 400);
  }
  if (body.role !== "admin" && body.role !== "member") return teamJson({ error: "That is not a role on a project." }, 400);
  try {
    const opened = await readTaskWithRole(session.admin, session.user.id, id);
    if (!opened) return teamJson({ error: "That project does not exist." }, 404);
    await setRole(session.admin, opened.task, opened.role, userId, body.role);
    waitUntil(teamChanged(session.admin, opened.task.user_id));
    return teamJson({ role: body.role });
  } catch (error) {
    return teamFailed(error, "Changing a role");
  }
}

/** Takes someone off the project, or (their own id, or "me") leaves it. */
export async function DELETE(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  const params = await context.params;
  const userId = params.userId === "me" ? session.user.id : params.userId;
  if (!isUuid(userId)) return teamJson({ error: "That person is not on this project." }, 404);
  try {
    const opened = await readTaskWithRole(session.admin, session.user.id, params.id);
    // A project closed by its owner's plan can still be left: the row is found by its id alone.
    const leaving = userId === session.user.id;
    const task = opened?.task ?? (leaving ? await readProjectRow(session.admin, params.id) : null);
    if (!task) return teamJson({ error: "That project does not exist." }, 404);
    await removeMember(session.admin, task, { id: session.user.id, role: opened?.role ?? "member" }, userId);
    waitUntil(teamChanged(session.admin, task.user_id));
    return teamJson({ removed: true });
  } catch (error) {
    return teamFailed(error, "Removing someone from a project");
  }
}

async function readProjectRow(admin: Parameters<typeof readTask>[0], id: string) {
  if (!isUuid(id)) return null;
  const { data } = await admin.from("tensor_cloud_tasks").select("id, user_id").eq("id", id).maybeSingle();
  return (data as { id: string; user_id: string } | null) ?? null;
}

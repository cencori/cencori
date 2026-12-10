import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateProjectRequest } from "@/lib/tensor-cloud-project-auth";

type Context = { params: Promise<{ id: string }> };

/**
 * The projects a computer holds, each in its folder (a bot's computer, lib/tensor-bot-computer.ts):
 * for the `tensor` command on it to act for the project whose folder it is run in. Asked for one
 * of those projects, the same list. Empty for a project on a machine of its own.
 */
export async function GET(request: NextRequest, context: Context) {
  const { id } = await context.params;
  const session = await authenticateProjectRequest(request, id, ["GET"]);
  if (session === "forbidden") return NextResponse.json({ error: "Not allowed." }, { status: 403, headers: noStoreHeaders() });
  if (!session) return NextResponse.json({ error: "Your Cencori session is invalid." }, { status: 401, headers: noStoreHeaders() });
  // Asked for a project that lives on a computer: that computer's projects, its own among them.
  const { data: asked } = await session.admin.from("tensor_cloud_tasks").select("host_task_id").eq("id", id).eq("user_id", session.user.id).maybeSingle();
  const computer = (asked as { host_task_id: string | null } | null)?.host_task_id ?? id;
  const [{ data: homes }, { data: copies }] = await Promise.all([
    session.admin.from("tensor_cloud_tasks").select("id, project_name, folder").eq("host_task_id", computer).eq("user_id", session.user.id).is("archived_at", null).not("status", "in", "(deleted,failed)"),
    session.admin.from("tensor_project_copies").select("project_id, folder").eq("host_task_id", computer),
  ]);
  const copied = (copies ?? []) as Array<{ project_id: string; folder: string }>;
  const { data: named } = copied.length
    ? await session.admin.from("tensor_cloud_tasks").select("id, project_name").in("id", copied.map((one) => one.project_id)).eq("user_id", session.user.id).is("archived_at", null)
    : { data: [] };
  const names = new Map(((named ?? []) as Array<{ id: string; project_name: string | null }>).map((row) => [row.id, row.project_name ?? "Untitled project"]));
  const projects = [
    ...((homes ?? []) as Array<{ id: string; project_name: string | null; folder: string | null }>)
      .filter((row) => row.folder)
      .map((row) => ({ id: row.id, name: row.project_name ?? "Untitled project", folder: row.folder! })),
    ...copied.filter((one) => names.has(one.project_id)).map((one) => ({ id: one.project_id, name: names.get(one.project_id)!, folder: one.folder })),
  ];
  return NextResponse.json({ projects }, { headers: noStoreHeaders() });
}

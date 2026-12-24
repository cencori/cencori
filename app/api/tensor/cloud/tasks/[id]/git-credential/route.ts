import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { authenticateTensorCloudTask } from "@/lib/tensor-cloud-tasks";

type Context = { params: Promise<{ id: string }> };

/**
 * GitHub's credential for git on a bot's computer: its owner's GitHub, for the repository git asks
 * about (?repository=owner/name, lib/tensor-git-credential.ts). Asked by git there, through the tensor command's credential
 * helper, with the computer's own credential; only for a bot's computer, only its own.
 */
export async function GET(request: NextRequest, context: Context) {
  const { id } = await context.params;
  const admin = createAdminClient();
  const agent = await authenticateTensorCloudTask(admin, request.headers.get("authorization"));
  if (!agent) return NextResponse.json({ error: "Not allowed." }, { status: 403, headers: noStoreHeaders() });
  // Asked for the computer, or for one of the projects it holds: either way, the computer asking.
  const { hostedOn } = await import("@/lib/tensor-cloud-project-auth");
  if (agent.taskId !== id && !(await hostedOn(admin, id, agent.taskId, agent.userId))) {
    return NextResponse.json({ error: "Not allowed." }, { status: 403, headers: noStoreHeaders() });
  }
  const { data } = await admin.from("tensor_cloud_tasks").select("kind").eq("id", agent.taskId).eq("user_id", agent.userId).maybeSingle();
  if ((data as { kind?: string } | null)?.kind !== "computer") return NextResponse.json({ error: "Only a bot's computer uses its owner's GitHub." }, { status: 403, headers: noStoreHeaders() });
  const { githubPassword } = await import("@/lib/tensor-git-credential");
  const repository = (request.nextUrl.searchParams.get("repository") ?? "").trim().replace(/\.git$/, "").slice(0, 201) || null;
  const token = await githubPassword(admin, agent.userId, repository).catch((failure: unknown) => {
    console.error("[Tensor Git] Reading the connected GitHub failed", failure);
    return null;
  });
  if (!token) return NextResponse.json({ error: "GitHub is not connected, or Tensor's GitHub app is not on that repository. In the conversation, start connecting GitHub (connection.start), then try again.", code: "github_not_connected" }, { status: 404, headers: noStoreHeaders() });
  return NextResponse.json({ username: "x-access-token", password: token }, { headers: noStoreHeaders() });
}

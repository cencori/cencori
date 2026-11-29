import { NextRequest } from "next/server";
import { waitUntil } from "@vercel/functions";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { teamChanged, teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { acceptInvite } from "@/lib/tensor-teams";

type Context = { params: Promise<{ token: string }> };

/** Accepts an invitation as the signed-in person (whose address must be the one invited). */
export async function POST(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  try {
    const joined = await acceptInvite(session.admin, (await context.params).token, {
      email: session.user.email ?? null,
      id: session.user.id,
    });
    const { data } = await session.admin.from("tensor_cloud_tasks").select("user_id").eq("id", joined.taskId).maybeSingle();
    const owner = (data as { user_id: string } | null)?.user_id;
    if (owner) waitUntil(teamChanged(session.admin, owner));
    return teamJson({ project: { id: joined.taskId, role: joined.role } });
  } catch (error) {
    return teamFailed(error, "Accepting an invitation");
  }
}

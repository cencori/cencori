import { NextRequest } from "next/server";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { readTaskWithRole } from "@/lib/tensor-cloud-tasks";
import { isUuid } from "@/lib/tensor-data";
import { teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { revokeInvite } from "@/lib/tensor-teams";

type Context = { params: Promise<{ id: string; inviteId: string }> };

/** Cancels an invitation that has not been accepted; its link stops working. */
export async function DELETE(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  const { id, inviteId } = await context.params;
  if (!isUuid(inviteId)) return teamJson({ error: "That invitation does not exist." }, 404);
  try {
    const opened = await readTaskWithRole(session.admin, session.user.id, id);
    if (!opened) return teamJson({ error: "That project does not exist." }, 404);
    await revokeInvite(session.admin, opened.task, opened.role, inviteId);
    return teamJson({ revoked: true });
  } catch (error) {
    return teamFailed(error, "Cancelling an invitation");
  }
}

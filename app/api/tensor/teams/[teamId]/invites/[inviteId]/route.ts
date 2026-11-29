import { NextRequest } from "next/server";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { isUuid } from "@/lib/tensor-data";
import { teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { revokeInvite, roleIn } from "@/lib/tensor-teams";

type Context = { params: Promise<{ teamId: string; inviteId: string }> };

/** Cancels an invitation that has not been accepted: its link stops working at once. */
export async function DELETE(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  const { teamId, inviteId } = await context.params;
  if (!isUuid(teamId) || !isUuid(inviteId)) return teamJson({ error: "That invitation does not exist." }, 404);
  try {
    const role = await roleIn(session.admin, teamId, session.user.id);
    if (!role) return teamJson({ error: "That team does not exist." }, 404);
    await revokeInvite(session.admin, teamId, role, inviteId);
    return teamJson({ revoked: true });
  } catch (error) {
    return teamFailed(error, "Cancelling an invitation");
  }
}

import { NextRequest } from "next/server";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { cancelTeamInvite } from "@/lib/tensor-team-plan";

type Context = { params: Promise<{ inviteId: string }> };

/** Cancels an invitation that hasn't been used, which frees its seat. */
export async function DELETE(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  try {
    return teamJson({ revoked: await cancelTeamInvite(session.admin, session.user.id, (await context.params).inviteId) });
  } catch (error) {
    return teamFailed(error, "Cancelling a team invitation");
  }
}

import { NextRequest } from "next/server";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { removeFromTeam } from "@/lib/tensor-team-plan";

type Context = { params: Promise<{ userId: string }> };

/** Takes someone off the team (its owner), or, with "me", leaves it. */
export async function DELETE(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  const asked = (await context.params).userId;
  try {
    await removeFromTeam(session.admin, session.user.id, asked === "me" ? session.user.id : asked);
    return teamJson({ removed: true });
  } catch (error) {
    return teamFailed(error, "Taking someone off a team");
  }
}

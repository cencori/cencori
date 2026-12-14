import { NextRequest } from "next/server";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { acceptTeamInvite, previewTeamInvite } from "@/lib/tensor-team-plan";

type Context = { params: Promise<{ token: string }> };

/** What a team invitation's page shows before it's accepted. */
export async function GET(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  try {
    const invite = await previewTeamInvite(session.admin, (await context.params).token);
    if (!invite) return teamJson({ error: "This invitation is no longer valid. Ask for a new one." }, 404);
    return teamJson({ invite });
  } catch (error) {
    return teamFailed(error, "Reading a team invitation");
  }
}

/** Takes the seat as the signed-in person (whose address must be the one invited). */
export async function POST(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  try {
    const joined = await acceptTeamInvite(session.admin, (await context.params).token, {
      email: session.user.email ?? null,
      id: session.user.id,
    });
    return teamJson({ team: { id: joined.teamId } });
  } catch (error) {
    return teamFailed(error, "Joining a team");
  }
}

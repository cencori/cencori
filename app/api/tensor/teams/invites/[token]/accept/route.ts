import { NextRequest } from "next/server";
import { waitUntil } from "@vercel/functions";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { teamChanged, teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { acceptInvite, teamName } from "@/lib/tensor-teams";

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
    waitUntil(teamChanged(session.admin, joined.teamId));
    return teamJson({ team: { id: joined.teamId, name: await teamName(session.admin, joined.teamId), role: joined.role } });
  } catch (error) {
    return teamFailed(error, "Accepting an invitation");
  }
}

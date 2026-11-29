import { NextRequest } from "next/server";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { teamName, teamSeats, teamsOf } from "@/lib/tensor-teams";

/**
 * The teams a person is in (lib/tensor-teams.ts): their own, and those that have let them in.
 * Each with its name, their role and, for their own, how many people its plan lets in.
 */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  try {
    const teams = await teamsOf(session.admin, session.user.id);
    const own = await teamSeats(session.admin, session.user.id);
    return teamJson({
      teams: await Promise.all(
        teams.map(async (team) => ({
          id: team.teamId,
          name: await teamName(session.admin, team.teamId),
          role: team.role,
          ...(team.teamId === session.user.id ? { plan: own.plan, seats: own.seats } : {}),
        })),
      ),
    });
  } catch (error) {
    return teamFailed(error, "Listing teams");
  }
}

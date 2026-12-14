import { NextRequest } from "next/server";
import { authenticateTensorBillingRequest, getTensorPlan } from "@/lib/tensor-billing";
import { teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { addedSeatsPriceMinor, renameTeam, teamOf, teamPlanView, teamRunning } from "@/lib/tensor-team-plan";

/**
 * The signed-in person's team plan (lib/tensor-team-plan.ts), or `{ team: null }` when they have
 * none. While a team's month runs, `addSeat` is what one more seat costs for the rest of it.
 */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  try {
    const found = await teamOf(session.admin, session.user.id);
    if (!found) return teamJson({ team: null });
    const team = await teamPlanView(session.admin, found.team, session.user.id);
    let addSeat: { NGN: number | null; USD: number | null } | null = null;
    if (found.role === "owner" && teamRunning(found.team) && found.team.plan_code && found.team.period_ends_at) {
      const plan = await getTensorPlan(session.admin, found.team.plan_code);
      addSeat = {
        NGN: addedSeatsPriceMinor(plan, 1, "NGN", found.team.period_ends_at),
        USD: addedSeatsPriceMinor(plan, 1, "USD", found.team.period_ends_at),
      };
    }
    return teamJson({ addSeat, team });
  } catch (error) {
    return teamFailed(error, "Reading a team plan");
  }
}

/** Renames the team: `{ name }`, by its owner. */
export async function PATCH(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
  try {
    await renameTeam(session.admin, session.user.id, body?.name);
    return teamJson({ renamed: true });
  } catch (error) {
    return teamFailed(error, "Renaming a team");
  }
}

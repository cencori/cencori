import { NextRequest } from "next/server";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { addedSeatsPriceMinor, periodPriceMinor, renameTeam, seatPlans, teamOf, teamPlanView, teamRunning } from "@/lib/tensor-team-plan";

/**
 * The signed-in person's Tensor Team (lib/tensor-team-plan.ts), or `{ team: null }` when they have
 * none. `prices` is a month of one seat of each kind; while a team's month runs, `addSeat` is
 * what one more seat of each kind costs for the rest of it.
 */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  try {
    const plans = await seatPlans(session.admin);
    const one = (type: "standard" | "premium") => ({ premium: type === "premium" ? 1 : 0, standard: type === "standard" ? 1 : 0 });
    const prices = {
      premium: { NGN: periodPriceMinor(plans, one("premium"), "NGN"), USD: periodPriceMinor(plans, one("premium"), "USD") },
      standard: { NGN: periodPriceMinor(plans, one("standard"), "NGN"), USD: periodPriceMinor(plans, one("standard"), "USD") },
    };
    const found = await teamOf(session.admin, session.user.id);
    if (!found) return teamJson({ addSeat: null, prices, team: null });
    const team = await teamPlanView(session.admin, found.team, session.user.id);
    const endsAt = found.team.period_ends_at;
    const addSeat =
      found.role === "owner" && teamRunning(found.team) && endsAt
        ? {
            premium: { NGN: addedSeatsPriceMinor(plans, one("premium"), "NGN", endsAt), USD: addedSeatsPriceMinor(plans, one("premium"), "USD", endsAt) },
            standard: { NGN: addedSeatsPriceMinor(plans, one("standard"), "NGN", endsAt), USD: addedSeatsPriceMinor(plans, one("standard"), "USD", endsAt) },
          }
        : null;
    return teamJson({ addSeat, prices, team });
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

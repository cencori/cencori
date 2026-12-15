import { NextRequest } from "next/server";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { teamFailed, teamJson } from "@/lib/tensor-teams-http";
import {
  addedSeatsPriceMinor,
  periodPriceMinor,
  renameTeam,
  SEAT_TYPES,
  seatPlans,
  teamOf,
  teamPlanView,
  teamRunning,
  type SeatCounts,
  type SeatType,
} from "@/lib/tensor-team-plan";

/**
 * The signed-in person's Tensor Business team (lib/tensor-team-plan.ts), or `{ team: null }` when they have
 * none. `prices` is a month of one seat of each kind; while a team's month runs, `addSeat` is
 * what one more seat of each kind costs for the rest of it.
 */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  try {
    const plans = await seatPlans(session.admin);
    const one = (type: SeatType): SeatCounts => ({ builder: 0, premium: 0, pro: 0, standard: 0, [type]: 1 });
    const each = (price: (counts: SeatCounts, currency: "NGN" | "USD") => number | null) =>
      Object.fromEntries(SEAT_TYPES.map((type) => [type, { NGN: price(one(type), "NGN"), USD: price(one(type), "USD") }]));
    const prices = each((counts, currency) => periodPriceMinor(plans, counts, currency));
    const found = await teamOf(session.admin, session.user.id);
    if (!found) return teamJson({ addSeat: null, prices, team: null });
    const team = await teamPlanView(session.admin, found.team, session.user.id);
    const endsAt = found.team.period_ends_at;
    const addSeat =
      found.role === "owner" && teamRunning(found.team) && endsAt
        ? each((counts, currency) => addedSeatsPriceMinor(plans, counts, currency, endsAt))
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

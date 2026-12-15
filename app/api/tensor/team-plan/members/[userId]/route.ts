import { NextRequest } from "next/server";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { removeFromTeam, setSeatType } from "@/lib/tensor-team-plan";

type Context = { params: Promise<{ userId: string }> };

/** Moves someone to another kind of seat: `{ seat_type }` (builder, pro, standard = Max, premium = Ultra), by the team's owner. */
export async function PATCH(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  const body = (await request.json().catch(() => null)) as { seat_type?: unknown } | null;
  const asked = (await context.params).userId;
  try {
    await setSeatType(session.admin, session.user.id, asked === "me" ? session.user.id : asked, body?.seat_type);
    return teamJson({ seatType: body?.seat_type });
  } catch (error) {
    return teamFailed(error, "Changing someone's seat");
  }
}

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

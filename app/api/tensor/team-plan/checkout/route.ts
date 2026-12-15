import { NextRequest } from "next/server";
import { authenticateTensorBillingRequest, tensorCheckoutReturnUrl } from "@/lib/tensor-billing";
import { teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { SEAT_TYPES, startTeamCheckout } from "@/lib/tensor-team-plan";

/**
 * A Bachs checkout for Tensor Business: `{ kind: "period", builder, pro, standard, premium,
 * owner_seat?, currency, return_url, name? }` for a month of the whole team, or `{ kind: "seats",
 * builder, pro, standard, premium, currency, return_url }` for seats added to the month running.
 * Each count is how many seats of that kind (standard is Max, premium Ultra); one left out is 0.
 * The webhook applies the payment (purchase_type "tensor_team_plan").
 */
export async function POST(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session || !session.user.email) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const kind = body?.kind === "seats" ? "seats" : body?.kind === "period" ? "period" : null;
  if (!body || !kind) return teamJson({ error: "That request is invalid." }, 400);
  const returnUrl = tensorCheckoutReturnUrl(body.return_url);
  if (!returnUrl) return teamJson({ error: "Open the checkout from Tensor's billing page." }, 400);
  const currency = String(body.currency ?? "").toUpperCase() === "NGN" ? "NGN" : "USD";
  const counts = Object.fromEntries(SEAT_TYPES.map((type) => [type, body[type]]));
  const name =
    (session.user.user_metadata?.full_name as string | undefined) || session.user.email.split("@")[0];
  try {
    const checkout = await startTeamCheckout(
      session.admin,
      { email: session.user.email, id: session.user.id, name },
      { counts, currency, kind, name: body.name, ownerSeat: body.owner_seat, returnUrl },
    );
    return teamJson(checkout);
  } catch (error) {
    return teamFailed(error, "Opening a team checkout");
  }
}

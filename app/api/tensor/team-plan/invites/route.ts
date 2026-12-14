import { NextRequest } from "next/server";
import { sendTeamPlanInviteEmail } from "@/lib/email/team-plan-invite-email";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { inviteToTeam, teamPlanInviteUrl } from "@/lib/tensor-team-plan";
import { person } from "@/lib/tensor-teams";

const SEAT_NAMES = { premium: "a Premium seat (Tensor Ultra)", standard: "a Standard seat (Tensor Max)" } as const;

/** Invites someone to a seat: `{ email, seat_type }`, by the team's owner. The link goes to them by email only. */
export async function POST(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  const body = (await request.json().catch(() => null)) as { email?: unknown; seat_type?: unknown } | null;
  try {
    const { invite, token, team } = await inviteToTeam(session.admin, session.user.id, body?.email, body?.seat_type);
    const inviter = (await person(session.admin, session.user.id).catch(() => null))?.name ?? "Someone";
    await sendTeamPlanInviteEmail({
      inviter,
      seat: SEAT_NAMES[invite.seatType],
      team: team.name?.trim() || `${inviter}'s team`,
      to: invite.email,
      url: teamPlanInviteUrl(token),
    });
    return teamJson({ invite }, 201);
  } catch (error) {
    return teamFailed(error, "Inviting someone to a team");
  }
}

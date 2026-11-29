import { NextRequest } from "next/server";
import { sendTeamInviteEmail } from "@/lib/email/team-invite-email";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { isUuid } from "@/lib/tensor-data";
import { inviteUrl, teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { createInvite, listMembers, roleIn, teamName } from "@/lib/tensor-teams";

type Context = { params: Promise<{ teamId: string }> };

/** Invites someone by email: `{ email, role }`. The link goes to them by email only. */
export async function POST(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  const teamId = (await context.params).teamId;
  if (!isUuid(teamId)) return teamJson({ error: "That team does not exist." }, 404);
  let body: { email?: unknown; role?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return teamJson({ error: "That request is invalid." }, 400);
  }
  try {
    const role = await roleIn(session.admin, teamId, session.user.id);
    if (!role) return teamJson({ error: "That team does not exist." }, 404);
    const { invite, token } = await createInvite(session.admin, {
      actorRole: role,
      email: typeof body.email === "string" ? body.email : "",
      invitedBy: session.user.id,
      role: body.role === "admin" ? "admin" : "member",
      teamId,
    });
    const [team, people] = await Promise.all([teamName(session.admin, teamId), listMembers(session.admin, teamId)]);
    const inviter = people.find((person) => person.id === session.user.id)?.name ?? "Someone";
    await sendTeamInviteEmail({ inviter, team, to: invite.email, url: inviteUrl(token) });
    return teamJson({ invite }, 201);
  } catch (error) {
    return teamFailed(error, "Inviting someone");
  }
}

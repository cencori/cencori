import { NextRequest } from "next/server";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { isUuid } from "@/lib/tensor-data";
import { teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { canManage, listInvites, listMembers, renameTeam, roleIn, teamName, teamSeats } from "@/lib/tensor-teams";

type Context = { params: Promise<{ teamId: string }> };

/** One team: its people, its invitations (for those who manage it), and how much room it has. */
export async function GET(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  const teamId = (await context.params).teamId;
  if (!isUuid(teamId)) return teamJson({ error: "That team does not exist." }, 404);
  try {
    const role = await roleIn(session.admin, teamId, session.user.id);
    if (!role) return teamJson({ error: "That team does not exist." }, 404);
    const [name, members, seats, invites] = await Promise.all([
      teamName(session.admin, teamId),
      listMembers(session.admin, teamId),
      teamSeats(session.admin, teamId),
      canManage(role) ? listInvites(session.admin, teamId) : Promise.resolve([]),
    ]);
    return teamJson({ team: { id: teamId, name, role, plan: seats.plan, seats: seats.seats, members, invites } });
  } catch (error) {
    return teamFailed(error, "Reading a team");
  }
}

/** Renames the team: its owner and admins. */
export async function PATCH(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  const teamId = (await context.params).teamId;
  if (!isUuid(teamId)) return teamJson({ error: "That team does not exist." }, 404);
  let body: { name?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return teamJson({ error: "That request is invalid." }, 400);
  }
  try {
    const role = await roleIn(session.admin, teamId, session.user.id);
    if (!role) return teamJson({ error: "That team does not exist." }, 404);
    if (!canManage(role)) return teamJson({ error: "Only the team's owner or an admin can rename it." }, 403);
    return teamJson({ name: await renameTeam(session.admin, teamId, typeof body.name === "string" ? body.name : "") });
  } catch (error) {
    return teamFailed(error, "Renaming a team");
  }
}

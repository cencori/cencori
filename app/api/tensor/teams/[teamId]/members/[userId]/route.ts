import { NextRequest } from "next/server";
import { waitUntil } from "@vercel/functions";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { isUuid } from "@/lib/tensor-data";
import { teamChanged, teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { removeMember, roleIn, setRole } from "@/lib/tensor-teams";

type Context = { params: Promise<{ teamId: string; userId: string }> };

/** Changes a member's role: `{ role: "admin" | "member" }`. The team's owner only. */
export async function PATCH(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  const { teamId, userId } = await context.params;
  if (!isUuid(teamId) || !isUuid(userId)) return teamJson({ error: "That person is not in this team." }, 404);
  let body: { role?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return teamJson({ error: "That request is invalid." }, 400);
  }
  if (body.role !== "admin" && body.role !== "member") return teamJson({ error: "That role is not one a team has." }, 400);
  try {
    const role = await roleIn(session.admin, teamId, session.user.id);
    if (!role) return teamJson({ error: "That team does not exist." }, 404);
    await setRole(session.admin, teamId, role, userId, body.role);
    waitUntil(teamChanged(session.admin, teamId));
    return teamJson({ role: body.role });
  } catch (error) {
    return teamFailed(error, "Changing a role");
  }
}

/** Removes someone from the team, or (their own id, or "me") leaves it. */
export async function DELETE(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  const params = await context.params;
  const teamId = params.teamId;
  const userId = params.userId === "me" ? session.user.id : params.userId;
  if (!isUuid(teamId) || !isUuid(userId)) return teamJson({ error: "That person is not in this team." }, 404);
  try {
    // Leaving needs no role beyond being in it; a team closed by its owner's plan can still be left.
    const role = (await roleIn(session.admin, teamId, session.user.id)) ?? (userId === session.user.id ? "member" : null);
    if (!role) return teamJson({ error: "That team does not exist." }, 404);
    await removeMember(session.admin, teamId, { id: session.user.id, role }, userId);
    waitUntil(teamChanged(session.admin, teamId));
    return teamJson({ removed: true });
  } catch (error) {
    return teamFailed(error, "Removing someone from a team");
  }
}

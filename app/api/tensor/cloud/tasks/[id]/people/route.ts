import { NextRequest } from "next/server";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { readTaskWithRole } from "@/lib/tensor-cloud-tasks";
import { teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { canManage, listInvites, listMembers, seatsTaken, teamSeats } from "@/lib/tensor-teams";

type Context = { params: Promise<{ id: string }> };

/**
 * Who a project is shared with (lib/tensor-teams.ts): its owner and people, the viewer's role on
 * it, and for its owner and admins the open invitations and how many of the owner's seats are used.
 */
export async function GET(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  try {
    const opened = await readTaskWithRole(session.admin, session.user.id, (await context.params).id);
    if (!opened) return teamJson({ error: "That project does not exist." }, 404);
    const { task, role } = opened;
    const manage = canManage(role);
    const [members, invites, seats, taken] = await Promise.all([
      listMembers(session.admin, task),
      manage ? listInvites(session.admin, task) : Promise.resolve([]),
      teamSeats(session.admin, task.user_id),
      manage ? seatsTaken(session.admin, task.user_id) : Promise.resolve(null),
    ]);
    return teamJson({
      role,
      members,
      invites,
      seats: { plan: seats.plan, total: seats.seats, taken: taken?.taken ?? null },
    });
  } catch (error) {
    return teamFailed(error, "Listing a project's people");
  }
}

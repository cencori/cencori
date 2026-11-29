import { NextRequest } from "next/server";
import { sendTeamInviteEmail } from "@/lib/email/team-invite-email";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { readTaskWithRole } from "@/lib/tensor-cloud-tasks";
import { inviteUrl, teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { createInvite, person } from "@/lib/tensor-teams";

type Context = { params: Promise<{ id: string }> };

/** Invites someone to the project by email: `{ email, role }`. The link goes to them by email only. */
export async function POST(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return teamJson({ error: "Your Cencori session is invalid." }, 401);
  let body: { email?: unknown; role?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return teamJson({ error: "That request is invalid." }, 400);
  }
  try {
    const opened = await readTaskWithRole(session.admin, session.user.id, (await context.params).id);
    if (!opened) return teamJson({ error: "That project does not exist." }, 404);
    const { task, role } = opened;
    const { invite, token } = await createInvite(session.admin, {
      actorRole: role,
      email: typeof body.email === "string" ? body.email : "",
      invitedBy: session.user.id,
      role: body.role === "admin" ? "admin" : "member",
      task,
    });
    const inviter = (await person(session.admin, session.user.id).catch(() => null))?.name ?? "Someone";
    const project = task.project_name || task.title || "a project";
    await sendTeamInviteEmail({ inviter, project, to: invite.email, url: inviteUrl(token) });
    return teamJson({ invite }, 201);
  } catch (error) {
    return teamFailed(error, "Inviting someone");
  }
}

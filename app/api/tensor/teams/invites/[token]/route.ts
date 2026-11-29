import { NextRequest } from "next/server";
import { teamFailed, teamJson } from "@/lib/tensor-teams-http";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { previewInvite } from "@/lib/tensor-teams";

type Context = { params: Promise<{ token: string }> };

/**
 * What an invitation's page shows before it is accepted: the project, whose it is, who invited, the address it is
 * for, and whether it can still be used. Whoever holds the link may see it; accepting needs the
 * invited address signed in.
 */
export async function GET(_request: NextRequest, context: Context) {
  try {
    const preview = await previewInvite(createAdminClient(), (await context.params).token);
    if (!preview) return teamJson({ error: "This invitation is no longer valid. Ask for a new one." }, 404);
    return teamJson({ invite: preview });
  } catch (error) {
    return teamFailed(error, "Reading an invitation");
  }
}

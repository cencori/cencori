import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { readTask } from "@/lib/tensor-cloud-tasks";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/**
 * POST { code }: the owner's Send under a preview Tensor prepared in a business's chat (news, or
 * reminders of money owed: lib/tensor-business-sends.ts). Only a signed-in person of the business
 * can start it; Tensor itself never can.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const body = ((await request.json().catch(() => null)) ?? {}) as { code?: unknown };
  const code = typeof body.code === "string" ? body.code.trim().slice(0, 12) : "";
  if (!code) return json({ error: "Say which send." }, 400);
  try {
    const task = await readTask(session.admin, session.user.id, (await context.params).id);
    if (!task) return json({ error: "That project does not exist." }, 404);
    const { readProjectBusiness } = await import("@/lib/tensor-business");
    const business = await readProjectBusiness(session.admin, task.id);
    if (!business) return json({ error: "This project is not a business." }, 404);
    const { data: member } = await session.admin
      .from("organization_members")
      .select("role")
      .eq("organization_id", business.organization_id)
      .eq("user_id", session.user.id)
      .maybeSingle();
    if (!member) return json({ error: `Only the people of ${business.name} can send for it.` }, 403);
    const { startSend } = await import("@/lib/tensor-business-sends");
    const started = await startSend(session.admin, business.project_id, code);
    return started.ok ? json({ sending: started.total }) : json({ error: started.message }, 409);
  } catch (error) {
    console.error("[Tensor Business] Starting a send failed", error);
    return json({ error: "It could not be started just now." }, 503);
  }
}

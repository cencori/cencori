import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { botsPreview } from "@/lib/tensor-bots";
import { changeSchedule, type ScheduleChange } from "@/lib/tensor-schedules";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

type Context = { params: Promise<{ id: string; taskId: string }> };
const CHANGES = new Set<ScheduleChange>(["pause", "resume", "delete", "email_off", "email_on"]);

/** Pauses, resumes or deletes one of a bot's standing tasks (from its profile), or turns its emails off or on. */
export async function PATCH(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  if (!botsPreview(session.user)) return json({ error: "Bots are not available on this account yet." }, 403);
  const { taskId } = await context.params;
  const body = (await request.json().catch(() => null)) as { change?: unknown } | null;
  const change = typeof body?.change === "string" && CHANGES.has(body.change as ScheduleChange) ? (body.change as ScheduleChange) : null;
  if (!change) return json({ error: "That change is not one a task takes." }, 400);
  try {
    const done = await changeSchedule(session.admin, session.user.id, taskId, change);
    if (!done.ok) return json({ error: "That task was not found." }, 404);
    return json({ ok: true });
  } catch (error) {
    console.error("[Tensor Bots] Changing a task failed", error);
    return json({ error: "Tensor could not change that task." }, 503);
  }
}

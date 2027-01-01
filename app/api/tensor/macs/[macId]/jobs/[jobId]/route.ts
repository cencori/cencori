import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { isUuid } from "@/lib/tensor-chats";
import { authenticateTensorDataRequest } from "@/lib/tensor-data";
import { answerMacWork, finishMacJob, keepMacSteps, readHeld, readSteps, takeMacJob } from "@/lib/tensor-mac-work";

type Context = { params: Promise<{ macId: string; jobId: string }> };

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStoreHeaders() });

/**
 * The computer on a job it was given: it takes it, says how it is going, and what came of it.
 * `wanted: false` means the job is no longer its to do, and it stops.
 */
export async function POST(request: NextRequest, context: Context) {
  const session = await authenticateTensorDataRequest(request.headers.get("authorization"));
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { macId, jobId } = await context.params;
  const body = (await request.json().catch(() => null)) as { state?: unknown; steps?: unknown; text?: unknown; held?: unknown } | null;
  if (!isUuid(macId) || !isUuid(jobId) || !body) return json({ error: "That job was not found." }, 404);
  const { admin, user } = session;
  const text = typeof body.text === "string" ? body.text.trim() : "";
  try {
    if (body.state === "taken") return json({ wanted: await takeMacJob(admin, user.id, macId, jobId) });
    if (body.state === "going") return json({ wanted: await keepMacSteps(admin, user.id, macId, jobId, Array.isArray(body.steps) ? readSteps(body.steps) : null) });
    // Allow or Don't allow, pressed on the card in the app on this computer.
    if (body.state === "approved" || body.state === "refused") {
      const answered = await answerMacWork(admin, user.id, macId, jobId, body.state === "approved");
      return answered.ok ? json({ wanted: false, ...(answered.next ? { next: answered.next } : {}) }) : json({ error: answered.error }, 409);
    }
    if (body.state !== "done" && body.state !== "failed") return json({ error: "That is not a state." }, 400);
    if (Array.isArray(body.steps)) await keepMacSteps(admin, user.id, macId, jobId, readSteps(body.steps));
    const outcome = body.state === "done" ? { done: text || "It finished without saying what it did." } : { failed: text || "It stopped without saying why." };
    return json({ wanted: false, settled: await finishMacJob(admin, user.id, jobId, outcome, macId, readHeld(body.held)) });
  } catch (error) {
    console.error("[Tensor Mac] Keeping a job failed", error);
    return json({ error: "Tensor could not be reached." }, 503);
  }
}

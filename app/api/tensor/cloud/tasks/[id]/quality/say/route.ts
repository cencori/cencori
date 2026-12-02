import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateProjectRequest } from "@/lib/tensor-cloud-project-auth";
import { readTask } from "@/lib/tensor-cloud-tasks";
import { QualityError, readQualityLink } from "@/lib/tensor-quality";
import { qualityVoice, sayInThread } from "@/lib/tensor-quality-inbox";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/**
 * Tensor talking in a comment thread on the published app while it works (`quality.mjs say`,
 * lib/tensor-quality-inbox.ts): `{ thread, text }` posts a message, `{ thread, comment, emoji }`
 * reacts to a comment. Only in a thread Tensor is in on this project.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const id = (await context.params).id;
  const session = await authenticateProjectRequest(request, id, ["POST"]);
  if (session === "forbidden") return json({ error: "That is not this project's." }, 403);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const voice = qualityVoice();
  if (!voice) return json({ error: "Quality is not available yet." }, 503);
  const body = (await request.json().catch(() => null)) as { thread?: unknown; text?: unknown; comment?: unknown; emoji?: unknown } | null;
  if (!body || typeof body.thread !== "string") return json({ error: "Name the thread." }, 400);
  try {
    const task = await readTask(session.admin, session.user.id, id);
    if (!task) return json({ error: "That project does not exist." }, 404);
    if (!(await readQualityLink(session.admin, id))) {
      return json({ error: "Quality is off for this project." }, 409);
    }
    const said = await sayInThread(session.admin, voice, { taskId: id, threadId: body.thread, userId: task.user_id }, body);
    return said.ok ? json({ ok: true }) : json({ error: said.error }, said.status);
  } catch (error) {
    if (error instanceof QualityError) return json({ error: error.message }, error.status === 404 ? 404 : 503);
    console.error("[Tensor Quality] Saying something in a thread failed", error);
    return json({ error: "Tensor could not post that." }, 503);
  }
}

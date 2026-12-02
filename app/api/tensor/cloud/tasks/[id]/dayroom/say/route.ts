import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { readTensorCloudConfig } from "@/lib/tensor-cloud";
import { authenticateProjectRequest } from "@/lib/tensor-cloud-project-auth";
import { readTask } from "@/lib/tensor-cloud-tasks";
import { dayroomVoice, sayInRoom } from "@/lib/tensor-dayroom-inbox";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/**
 * Tensor talking in a Dayroom thread while it works (`dayroom.mjs say`, lib/tensor-dayroom-inbox.ts):
 * `{ thread, text }`, only in a thread Tensor is in on this project.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const id = (await context.params).id;
  const session = await authenticateProjectRequest(request, id, ["POST"]);
  if (session === "forbidden") return json({ error: "That is not this project's." }, 403);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const cloud = readTensorCloudConfig();
  const voice = cloud ? dayroomVoice(session.admin, cloud) : null;
  if (!voice) return json({ error: "Dayroom is not available yet." }, 503);
  const body = (await request.json().catch(() => null)) as { thread?: unknown; text?: unknown } | null;
  if (!body) return json({ error: "That request is invalid." }, 400);
  try {
    const task = await readTask(session.admin, session.user.id, id);
    if (!task) return json({ error: "That project does not exist." }, 404);
    const said = await sayInRoom(session.admin, voice, id, body);
    return said.ok ? json({ ok: true }) : json({ error: said.error }, said.status);
  } catch (error) {
    console.error("[Tensor Dayroom] Saying something in a thread failed", error);
    return json({ error: "Tensor could not post that." }, 503);
  }
}

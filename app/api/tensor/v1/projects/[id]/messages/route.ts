import { after } from "next/server";

import { apiFailure, apiJson, authenticateApi, cloudConfig, listApiTurns, queueApiTurn, readApiProject, runApiTurn, turnJson } from "@/lib/tensor-api";

// Files sent with a message are put in the project before it is answered.
export const maxDuration = 300;

type Context = { params: Promise<{ id: string }> };

/**
 * POST /api/tensor/v1/projects/:id/messages — `{ message, attachments? }`: Tensor works on the project (attachments as for POST /files, put in the project first). Answered
 * at once with the turn (202); the turn runs on after the answer. Follow it with
 * GET /v1/turns/:id, or the key's webhook (turn.completed, turn.failed).
 */
export async function POST(request: Request, context: Context) {
  try {
    const session = await authenticateApi(request);
    const task = await readApiProject(session, (await context.params).id);
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") return apiJson({ error: { code: "bad_request", message: "Send a JSON body." } }, 400);
    const config = await cloudConfig();
    const row = await queueApiTurn(session, task, body);
    after(() => runApiTurn(session.admin, config, row).catch((error) => console.error("[Tensor API] A turn failed to run", error)));
    return apiJson({ turn: turnJson(row) }, 202);
  } catch (error) {
    return apiFailure(error);
  }
}

/** GET /api/tensor/v1/projects/:id/messages — the project's turns, newest first (`?limit=`, up to 50). */
export async function GET(request: Request, context: Context) {
  try {
    const session = await authenticateApi(request);
    const task = await readApiProject(session, (await context.params).id);
    const limit = Math.max(1, Math.min(50, Number.parseInt(new URL(request.url).searchParams.get("limit") ?? "", 10) || 20));
    return apiJson({ turns: (await listApiTurns(session, task.id, limit)).map(turnJson) });
  } catch (error) {
    return apiFailure(error);
  }
}

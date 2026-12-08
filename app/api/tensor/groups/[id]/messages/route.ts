import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { botsPreview } from "@/lib/tensor-bots";

export const maxDuration = 300;

type Context = { params: Promise<{ id: string }> };

/**
 * What they say in a group of bots, answered by the bots it is for (lib/tensor-bot-groups.ts).
 * Newline-delimited JSON: {type:"message"} (theirs, kept), then for each bot that answers
 * {type:"turn", botId}, {type:"delta", botId, text} as its words come, {type:"done", botId,
 * message}; or {type:"error"}.
 */
export async function POST(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  const json = (body: unknown, status: number) => NextResponse.json(body, { headers: noStoreHeaders(), status });
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  if (!botsPreview(session.user)) return json({ error: "Bots are not available on this account yet." }, 403);
  const body = (await request.json().catch(() => null)) as { content?: unknown } | null;
  const text = typeof body?.content === "string" ? body.content.trim().slice(0, 20_000) : "";
  if (!text) return json({ error: "Write a message first." }, 400);
  const groups = await import("@/lib/tensor-bot-groups");
  const group = await groups.readGroup(session.admin, session.user.id, (await context.params).id).catch(() => null);
  if (!group) return json({ error: "That group was not found." }, 404);

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: unknown) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // The reader left; the bots still answer, and their messages are kept.
        }
      };
      try {
        await groups.answerInGroup(session.admin, session.user.id, group, text, emit);
      } catch (error) {
        console.error("[Tensor Groups] Answering in a group failed", error);
        emit({ type: "error", error: "The group could not answer just now." });
      } finally {
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      }
    },
  });
  return new Response(stream, { headers: { ...noStoreHeaders(), "content-type": "application/x-ndjson; charset=utf-8" } });
}

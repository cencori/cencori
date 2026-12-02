import { NextRequest } from "next/server";
import { waitUntil } from "@vercel/functions";
import { learnFromTurn, recordTurn } from "@/lib/tensor-memory";
import { memoryCaller, memoryJson, memorySpeaker, text, threadPlace } from "@/lib/tensor-memory-request";

/**
 * A finished turn, reported by the sandbox's memory hook: kept so other chats can find it, and
 * read for facts worth remembering. Answers at once; the reading happens after.
 *
 * Body: `{ threadId, turnId, prompt, answer }`.
 */
export async function POST(request: NextRequest) {
  const caller = await memoryCaller(request.headers.get("authorization"));
  if (!caller) return memoryJson({ error: "Not signed in." }, 401);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return memoryJson({ error: "That request is invalid." }, 400);
  }
  const place = threadPlace(caller, body.threadId);
  const turnId = text(body.turnId, 120);
  const prompt = text(body.prompt, 20_000);
  const answer = text(body.answer, 60_000);
  if (!place || place.kind !== "project" || !turnId || !prompt || !answer) return memoryJson({ kept: false });

  // A turn on the site's comments is Tensor's own working conversation: what was said in each
  // thread is kept as that thread's conversation instead (lib/tensor-quality-inbox.ts), not the
  // instructions it was given.
  const { data: onComments } = await caller.admin
    .from("tensor_cloud_background_turns")
    .select("id")
    .eq("task_id", place.taskId)
    .eq("thread_id", place.threadId)
    .eq("source", "quality")
    .limit(1);
  if ((onComments ?? []).length > 0) return memoryJson({ kept: false });

  // Who the chat is with: a teammate's chat in a team's project is theirs (memorySpeaker).
  const speaker = await memorySpeaker(caller, body.threadId);
  const kept = await recordTurn(caller.admin, {
    userId: speaker.userId,
    place,
    turnKey: `project:${place.taskId}:${place.threadId}:${turnId}`,
    prompt,
    answer,
  });
  if (kept) {
    waitUntil(
      learnFromTurn(caller.admin, { userId: speaker.userId, taskId: place.taskId, prompt, answer, source: "project-chat" }),
    );
  }
  return memoryJson({ kept });
}

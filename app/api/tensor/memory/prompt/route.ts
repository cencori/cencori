import { NextRequest } from "next/server";
import { desktopNote } from "@/lib/tensor-device";
import { promptContext } from "@/lib/tensor-memory";
import { memoryCaller, memoryJson, memorySpeaker, text, threadPlace } from "@/lib/tensor-memory-request";

/**
 * What Tensor remembers that bears on a message, asked for as the message is sent (the sandbox's
 * memory hook, before the agent reads it). On a chat's first message, also the most important of
 * what is known about the person and the project, and earlier chats about the same thing.
 *
 * Body: `{ threadId, prompt, first, known, device }`, `known` being the ids already given in this
 * chat, `device` the desktop app's system: its agent is told where it is on a chat's first message.
 * Answers `{ context, ids }`; `context` is empty when there is nothing to say.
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
  const prompt = text(body.prompt, 4000);
  if (!prompt) return memoryJson({ context: "", ids: [] });
  const device = !caller.taskId && body.first === true ? desktopNote(body.device) : "";
  const known = Array.isArray(body.known) ? body.known.filter((id): id is string => typeof id === "string").slice(0, 500) : [];
  try {
    // Who the chat is with: a teammate's chat in a team's project is theirs (memorySpeaker).
    const speaker = await memorySpeaker(caller, body.threadId);
    const result = await promptContext(caller.admin, {
      userId: speaker.userId,
      taskId: caller.taskId,
      prompt,
      first: body.first === true,
      known,
      place: threadPlace(caller, body.threadId),
    });
    return memoryJson({ ...result, context: [device, result.context].filter(Boolean).join("\n\n") });
  } catch (error) {
    console.error("[Tensor Memory] Building a message's context failed", error);
    return memoryJson({ context: device, ids: [] });
  }
}

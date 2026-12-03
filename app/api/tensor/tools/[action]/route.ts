import { NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { authenticateTensorCloudTask } from "@/lib/tensor-cloud-tasks";
import { memoryJson, memorySpeaker, text } from "@/lib/tensor-memory-request";
import { callProjectTool, PROJECT_TOOLS, projectInstructions, type ProjectCaller } from "@/lib/tensor-project-tools";

type Context = { params: Promise<{ action: string }> };

/**
 * Tensor's own tools and instructions for a project's sandbox (lib/tensor-project-tools.ts), asked
 * by the image's tools server and hook with the task's credential:
 *
 *   POST list    the tools it offers
 *   POST call    { tool, input, threadId }: one call, as the chat's person
 *   POST prompt  { threadId, first }: what Tensor is told with a message
 *
 * A research run's own sandbox gets nothing: research is not started from inside research.
 */
export async function POST(request: NextRequest, context: Context) {
  const { action } = await context.params;
  const admin = createAdminClient();
  const task = await authenticateTensorCloudTask(admin, request.headers.get("authorization"));
  if (!task) return memoryJson({ error: "This workspace's credential is not valid." }, 401);
  const { data: row } = await admin.from("tensor_cloud_tasks").select("purpose").eq("id", task.taskId).maybeSingle();
  const research = (row as { purpose?: string } | null)?.purpose === "research";

  let body: Record<string, unknown> = {};
  try {
    body = ((await request.json()) as Record<string, unknown>) ?? {};
  } catch {
    // An empty body is a list.
  }
  const threadId = text(body.threadId, 120) || null;
  // In a team's project the chat's person is not always the owner: the run and its count are theirs.
  const speaker = await memorySpeaker({ admin, userId: task.userId, taskId: task.taskId }, threadId);
  const caller: ProjectCaller = { admin, userId: speaker.userId, taskId: task.taskId, threadId };

  try {
    if (action === "list") return memoryJson({ tools: research ? [] : PROJECT_TOOLS });
    if (action === "prompt") {
      if (research) return memoryJson({ context: "" });
      return memoryJson({ context: await projectInstructions(caller, body.first === true) });
    }
    if (action === "call") {
      if (research) return memoryJson({ isError: true, text: "Not available here." });
      const input = body.input && typeof body.input === "object" ? (body.input as Record<string, unknown>) : {};
      return memoryJson(await callProjectTool(caller, text(body.tool, 64), input));
    }
    return memoryJson({ error: "There is no such action." }, 404);
  } catch (error) {
    console.error(`[Tensor Tools] ${action} failed`, error);
    return memoryJson({ isError: true, text: "That did not work just now. Carry on without it.", error: "Failed." }, 503);
  }
}

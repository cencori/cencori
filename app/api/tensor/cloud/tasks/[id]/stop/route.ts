import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { readTensorCloudConfig } from "@/lib/tensor-cloud";
import { readTask, updateTask } from "@/lib/tensor-cloud-tasks";
import { SandboxMachines } from "@/lib/tensor-agent37";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/** Stops a task's sandbox. Its files are kept, and connecting to the task starts it again. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const config = readTensorCloudConfig();
  if (!config) return json({ error: "Tensor on the web is not available yet." }, 503);

  try {
    const task = await readTask(session.admin, session.user.id, (await context.params).id);
    if (!task) return json({ error: "That chat does not exist." }, 404);
    if (!task.machine_id || task.status === "failed") {
      return json({ error: "This chat has nothing running." }, 409);
    }

    // Marked before the machine is asked to stop, so its credential is refused from now on.
    await updateTask(session.admin, task.id, { status: "stopped" });
    const stopped = await new SandboxMachines(config).stop(task.machine_id);
    if (!stopped.ok) {
      console.error(
        `[Tensor Cloud] Stopping sandbox ${task.machine_id} of task ${task.id} failed (${stopped.status}): ${stopped.error}`,
      );
      return json({ error: "Tensor could not pause this chat. Try again shortly." }, 503);
    }
    return json({ stopped: true });
  } catch (error) {
    console.error("[Tensor Cloud] Stopping a task failed", error);
    return json({ error: "Tensor could not pause this chat." }, 503);
  }
}

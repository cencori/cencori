import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { isAgent37Machine, SandboxMachines } from "@/lib/tensor-agent37";
import { readTensorCloudConfig } from "@/lib/tensor-cloud";
import { authenticateTensorCloudTask, updateTask } from "@/lib/tensor-cloud-tasks";

/**
 * A computer asking to be put to sleep: its idle watchdog (cloud/sandbox/entrypoint.sh in the
 * Tensor repo) has seen nothing happen for a while, and on Agent37 a sleeping computer keeps its
 * memory and wakes in about a second, so it sleeps rather than stopping. Asked with the task's
 * own credential, so a computer can put only itself to sleep.
 *
 * The answer may never arrive: the computer is asleep by the time it is sent. The watchdog knows.
 */
export async function POST(request: NextRequest) {
  const admin = createAdminClient();
  const task = await authenticateTensorCloudTask(admin, request.headers.get("authorization"));
  if (!task) return NextResponse.json({ error: "This workspace's credential is not valid." }, { status: 401 });
  const config = readTensorCloudConfig();
  if (!config) return NextResponse.json({ error: "Tensor Cloud is not set up here." }, { status: 503 });

  const { data } = await admin.from("tensor_cloud_tasks").select("machine_id").eq("id", task.taskId).maybeSingle();
  const machineId = (data as { machine_id?: string | null } | null)?.machine_id ?? null;
  // Only a computer that can sleep is put to sleep; any other stops itself, as it always has.
  if (!machineId || !isAgent37Machine(machineId)) {
    return NextResponse.json({ error: "This computer cannot sleep." }, { status: 409 });
  }

  // Off as far as the running slot goes, from now: opening it again wakes it (lib/tensor-cloud-connect.ts).
  await updateTask(admin, task.taskId, { status: "stopped" });
  const slept = await new SandboxMachines(config).stop(machineId);
  if (!slept.ok) {
    console.error(`[Tensor Cloud] Putting computer ${machineId} of task ${task.taskId} to sleep failed (${slept.status}): ${slept.error}`);
    await updateTask(admin, task.taskId, { status: "ready" });
    return NextResponse.json({ error: "It could not be put to sleep." }, { status: 502 });
  }
  return NextResponse.json({ asleep: true });
}

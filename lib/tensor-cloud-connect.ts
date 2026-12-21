import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import { signGatewayTicket, type TensorCloudConfig } from "@/lib/tensor-cloud";
import {
  listRunningFor,
  makeRoomFor,
  makeRoomForApi,
  readCloudAccess,
  readTask,
  reconcileTasks,
  RunningTaskLimitError,
  startSandbox,
  updateTask,
} from "@/lib/tensor-cloud-tasks";
import { SandboxMachines } from "@/lib/tensor-agent37";

type Admin = ReturnType<typeof createAdminClient>;

/** Said when another conversation's turn is in progress, which is the one thing not interrupted. */
export const STILL_WORKING = "Tensor is still working in another chat. Let it finish, then try again.";

export type SandboxConnection =
  | { ok: true; url: string }
  | { ok: false; status: number; error: string; code?: "archived" | "plan_required" | "running_limit" | "moving" };

/**
 * Where a project's runtime can be reached, through the gateway, with a ticket for it: what a
 * page asks for before it opens a chat (app/api/tensor/cloud/tasks/[id]/connect), and what
 * Cencori asks for itself when it runs a turn with no page open (lib/tensor-background-turn.ts).
 *
 * A stopped sandbox is started first, so a ticket is only ever made for a machine that is up. The
 * ticket lasts a minute and works once.
 */
export async function connectSandbox(
  admin: Admin,
  config: TensorCloudConfig,
  userId: string,
  taskId: string,
  /** The runtime (a chat), or the computer's screen (its live view, watched or taken control of). */
  to: "runtime" | "screen" = "runtime",
): Promise<SandboxConnection> {
  try {
    const found = await readTask(admin, userId, taskId);
    if (!found) return { ok: false, status: 404, error: "That chat does not exist." };
    // A project still in a folder of a bot's computer is moved onto a computer of its own first
    // (lib/tensor-move-out.ts); opening it waits for that.
    const host = (found as { host_task_id?: string | null }).host_task_id;
    if (host && host !== taskId) {
      const { moveOutNow } = await import("@/lib/tensor-move-out");
      void moveOutNow(admin, config, taskId).catch((failure: unknown) => console.error("[Tensor Move Out] Moving on open failed", failure));
      return { ok: false, status: 409, code: "moving", error: "Tensor is moving this project onto its own computer. It is ready in a minute or two." };
    }
    // Its computer is being moved to a faster one (lib/tensor-computer-move.ts): what was opened
    // now would be left behind on the old one.
    const { isMoving } = await import("@/lib/tensor-computer-move");
    if (isMoving(found)) {
      if (to === "screen") return { ok: false, status: 409, code: "moving", error: "Moving to a computer with a screen. It is ready in a few minutes." };
      return { ok: false, status: 409, error: "Tensor is moving this project to a faster computer. It is back in a few minutes." };
    }
    if (found.archived_at) {
      return { ok: false, status: 409, code: "archived", error: "This project is archived. Unarchive it to continue." };
    }
    // A plan that has lapsed keeps its tasks but cannot run them. A team's project runs on its
    // owner's plan (lib/tensor-teams.ts), not on the plan of the member opening it.
    if (!(await readCloudAccess(admin, found.user_id)).tasks) {
      return {
        ok: false,
        status: 402,
        code: "plan_required",
        error: "Tensor on the web is part of Tensor's paid plans. Choose a plan to continue.",
      };
    }

    // The sandbox may have stopped itself since the row was last written.
    const fly = new SandboxMachines(config);
    const [task] = (await reconcileTasks(admin, fly, [found])) as [typeof found];
    if (!task.machine_id || task.status === "failed" || task.status === "creating") {
      return { ok: false, status: 409, error: "This chat could not be opened. Start a new one." };
    }

    if (task.status === "stopped") {
      // One running project per person: what makes room is this person's own other one, never a
      // teammate's (a team's projects all belong to its owner).
      // A bot's computer runs beside everything else; only a project makes room among projects.
      // A project made through the Tensor API makes room only among those (makeRoomForApi).
      const api = Boolean(task.api_key_id);
      const mine = task.kind === "computer" || api ? [] : await reconcileTasks(admin, fly, await listRunningFor(admin, userId));
      if (!(await makeRoomFor(admin, fly, mine, task.id)) || (api && !(await makeRoomForApi(admin, fly, task.user_id, task.id)))) {
        return { ok: false, status: 409, code: "running_limit", error: STILL_WORKING };
      }
      // The running slot is taken in the database before the machine is started, so two tasks
      // opened at once cannot both start: the second fails here, before it costs anything.
      await updateTask(admin, task.id, { status: "ready", running_for: userId });
      const started = await startSandbox(fly, config.sandboxImage, task.machine_id);
      // Already on its way up (a project just made starts its machine; a second open races the
      // first): that is not a failure, it is waited for below.
      const coming = started.ok
        ? true
        : await fly
            .get(task.machine_id)
            .then((machine) => machine.ok && ["starting", "started"].includes(machine.value.state))
            .catch(() => false);
      if (!started.ok && !coming) {
        console.error(
          `[Tensor Cloud] Starting sandbox ${task.machine_id} of task ${task.id} failed (${started.status}): ${started.error}`,
        );
        await updateTask(admin, task.id, { status: "stopped" });
        return { ok: false, status: 503, error: "Tensor could not reopen this chat. Try again shortly." };
      }
    }
    const ready = await fly.waitFor(task.machine_id, "started");
    if (!ready.ok) return { ok: false, status: 503, error: "This chat is still getting ready. Try again in a moment." };
    await updateTask(admin, task.id, { last_connected_at: new Date().toISOString() });

    const ticket = signGatewayTicket({ userId, taskId: task.id, machineId: task.machine_id }, config.ticketSecret);
    return { ok: true, url: `${config.gatewayUrl}/v1/${to === "screen" ? "screen" : "connect"}?ticket=${encodeURIComponent(ticket)}` };
  } catch (error) {
    if (error instanceof RunningTaskLimitError) {
      return { ok: false, status: 409, code: "running_limit", error: STILL_WORKING };
    }
    throw error;
  }
}

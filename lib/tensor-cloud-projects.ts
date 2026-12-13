import "server-only";

import { waitUntil } from "@vercel/functions";
import type { createAdminClient } from "@/lib/supabaseAdmin";
import { sandboxMachineRequest, type TensorCloudConfig } from "@/lib/tensor-cloud";
import {
  claimSpare,
  ensureSpare,
  insertChat,
  insertTask,
  listRunningFor,
  makeRoomFor,
  makeRoomForApi,
  reconcileTasks,
  updateTask,
  type TensorCloudChat,
  type TensorCloudTask,
} from "@/lib/tensor-cloud-tasks";
import { SandboxMachines } from "@/lib/tensor-agent37";

type Admin = ReturnType<typeof createAdminClient>;

/** Said when another conversation's turn is in progress, which is the one thing not interrupted. */
export const STILL_WORKING = "Tensor is still working in another chat. Let it finish, then try again.";

/** Runs ensureSpare where a failure is nobody's problem but the log's: it is an optimisation. */
export async function prepareSpare(admin: Admin, config: TensorCloudConfig, userId: string): Promise<void> {
  try {
    const machines = new SandboxMachines(config, userId);
    // A computer on Agent37 is made in a second or two: nobody waits for one, so none is kept spare.
    if (machines.onAgent37) return;
    await ensureSpare(admin, machines, config, userId);
  } catch (error) {
    console.error("[Tensor Cloud] Preparing a spare sandbox failed", error);
  }
}

export type MadeProject =
  | { ok: true; task: TensorCloudTask; chat: TensorCloudChat | null }
  | { ok: false; status: number; error: string; code?: string };

/**
 * Makes a project: a row, then its volume and machine on Fly (or the account's spare workspace,
 * already made). A title asks for its first chat too. Plan access and the kept-projects limit are
 * the caller's to check first. Used by the projects route and by making a bot (lib/tensor-bots.ts).
 */
export async function createProject(
  admin: Admin,
  config: TensorCloudConfig,
  input: {
    owner: string;
    viewer: string;
    title: string | null;
    projectName: string;
    repositoryUrl: string | null;
    repositoryRef: string | null;
    /** For a private repository: a token for the hour, to clone it with. */
    gitToken?: string | null;
    /** A bot's own computer: it runs beside everything else, so nothing is put to sleep for it. */
    kind?: "project" | "computer";
    /** Made through this Tensor API key: room is made among the account's API projects only. */
    apiKeyId?: string | null;
  },
): Promise<MadeProject> {
  const { owner, viewer, title, projectName, repositoryUrl, repositoryRef, gitToken } = input;
  const computer = input.kind === "computer";
  // The machine acts for the project's owner, and is made where the owner's computers are.
  const fly = new SandboxMachines(config, owner);
    // One running project per person: making this one puts the person's own other one to sleep.
    const api = Boolean(input.apiKeyId);
    const running = computer || api ? [] : await reconcileTasks(admin, fly, await listRunningFor(admin, viewer));
    if (!(await makeRoomFor(admin, fly, running, null)) || (api && !(await makeRoomForApi(admin, fly, owner, null)))) {
      return { ok: false, status: 409, error: STILL_WORKING, code: "running_limit" };
    }

    // A chat that starts from nothing takes the account's spare workspace when there is one:
    // the machine already exists and only has to start. An imported repository cannot, because
    // a machine is told what to clone when it is created. A team's project is made fresh.
    if (!repositoryUrl && owner === viewer && !fly.onAgent37 && !computer && !api) {
      const claimed = await claimSpare(admin, config, {
        userId: viewer,
        title,
        projectName,
      });
      if (claimed?.machine_id) {
        // Not waited for: opening the chat waits for the machine, and it may already be up.
        const started = await fly.start(claimed.machine_id);
        if (!started.ok) {
          console.error(
            `[Tensor Cloud] Starting claimed sandbox ${claimed.machine_id} of task ${claimed.id} failed (${started.status}): ${started.error}`,
          );
        }
        const chat = title
          ? await insertChat(admin, { taskId: claimed.id, userId: viewer, title })
          : null;
        waitUntil(prepareSpare(admin, config, viewer));
        return { ok: true, task: claimed, chat };
      }
    }

    const task = await insertTask(admin, {
      userId: owner,
      runningFor: viewer,
      title,
      projectName,
      repositoryUrl,
      repositoryRef,
      ...(computer ? { kind: "computer" as const } : {}),
      ...(api ? { apiKeyId: input.apiKeyId } : {}),
    });
    // The volume first: the machine is created with it mounted, in the same region.
    const volume = await fly.createVolume(task.id);
    if (!volume.ok) {
      console.error(`[Tensor Cloud] Creating a volume failed (${volume.status}): ${volume.error}`);
      await updateTask(admin, task.id, { status: "failed" });
      return { ok: false, status: 503, error: "Tensor could not get this chat ready. Try again shortly." };
    }
    await updateTask(admin, task.id, { volume_id: volume.value.id });

    const created = await fly.create(
      sandboxMachineRequest(
        {
          taskId: task.id,
          // The machine acts as the project's owner: its credential is good only for them.
          userId: owner,
          volumeId: volume.value.id,
          repositoryUrl,
          repositoryRef,
          gitToken,
        },
        config,
      ),
    );
    if (!created.ok) {
      console.error(`[Tensor Cloud] Creating a sandbox failed (${created.status}): ${created.error}`);
      await updateTask(admin, task.id, { status: "failed" });
      // Nothing was ever written to it, and an unused volume is still billed.
      const removed = await fly.destroyVolume(volume.value.id);
      if (removed.ok) await updateTask(admin, task.id, { volume_id: null });
      else console.error(`[Tensor Cloud] Volume ${volume.value.id} of failed task ${task.id} was not removed: ${removed.error}`);
      return { ok: false, status: 503, error: "Tensor could not get this chat ready. Try again shortly." };
    }
    await updateTask(admin, task.id, {
      machine_id: created.value.id,
      region: created.value.region,
      status: "ready",
    });
    const ready = { ...task, status: "ready" as const };
    const chat = title
      ? await insertChat(admin, { taskId: task.id, userId: viewer, title })
      : null;
    if (owner === viewer) waitUntil(prepareSpare(admin, config, viewer));
    return { ok: true, task: ready, chat };
}

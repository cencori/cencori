import "server-only";

import { createAdminClient } from "@/lib/supabaseAdmin";
import { runApiTurn } from "@/lib/tensor-api";
import { adoptOrphanedTurns } from "@/lib/tensor-background-turn";
import { readTensorCloudConfig } from "@/lib/tensor-cloud";
import { adoptOrphanedResearch } from "@/lib/tensor-research";
import { runAdoptedDayroomTurn, sweepDayroomInbox } from "@/lib/tensor-dayroom-inbox";
import { runAdoptedTurn, sweepQualityInbox } from "@/lib/tensor-quality-inbox";
import { runDueCheckIns } from "@/lib/tensor-check-ins";
import { runDueSchedules } from "@/lib/tensor-schedules";

/**
 * Once a minute, on every server (started from instrumentation.ts): turns and comments that the
 * server holding them dropped (a deploy, a restart) are taken up again, and scheduled tasks that
 * are due are started, and Tensor texts first where it is time to. Turns are claimed one by
 * one, so servers running side by side during a deploy never take the same one.
 */

const EVERY_MS = 60_000;
/** A moment after start, so a deploy's new server is serving before it takes anything on. */
const FIRST_AFTER_MS = 20_000;

let started = false;

export function startBackgroundSweep(): void {
  if (started) return;
  started = true;
  const sweep = async () => {
    const cloud = readTensorCloudConfig();
    if (!cloud) return;
    const admin = createAdminClient();
    try {
      const adopted = await adoptOrphanedTurns(admin, cloud, (row) =>
        row.source === "dayroom"
          ? runAdoptedDayroomTurn(admin, cloud, row)
          : row.source === "api"
            ? runApiTurn(admin, cloud, row)
            : runAdoptedTurn(admin, cloud, row),
      );
      if (adopted) console.info(`[Tensor Background] Took up ${adopted} turn(s) left by another server`);
      const research = await adoptOrphanedResearch(admin, cloud);
      if (research) console.info(`[Tensor Research] Took up ${research} research run(s) left by another server`);
      await sweepQualityInbox(admin, cloud);
      await sweepDayroomInbox(admin, cloud);
    } catch (error) {
      console.error("[Tensor Background] Sweep failed", error);
    }
    // Work started from a chat, left by a server that went away (lib/tensor-project-work.ts).
    try {
      const { adoptLeftWork } = await import("@/lib/tensor-project-work");
      const work = await adoptLeftWork(admin);
      if (work) console.info(`[Tensor Work] Took up ${work} job(s) left by another server`);
    } catch (error) {
      console.error("[Tensor Work] Sweep failed", error);
    }
    // Work on their own computers that went to sleep or were closed (lib/tensor-mac-work.ts).
    try {
      const { settleQuietMacWork } = await import("@/lib/tensor-mac-work");
      const quiet = await settleQuietMacWork(admin);
      if (quiet) console.info(`[Tensor Mac] Settled ${quiet} job(s) whose computer went away`);
    } catch (error) {
      console.error("[Tensor Mac] Sweep failed", error);
    }
    // Apart, so neither holds the other up when it fails.
    try {
      const ran = await runDueSchedules(admin);
      if (ran) console.info(`[Tensor Schedules] Started ${ran} scheduled task(s)`);
    } catch (error) {
      console.error("[Tensor Schedules] Sweep failed", error);
    }
    // Computers still on Fly moved to Agent37, one at a time (lib/tensor-computer-move.ts). Not
    // waited for: a move takes minutes, and the rest of the sweep goes on each minute meanwhile.
    void import("@/lib/tensor-computer-move")
      .then(({ moveComputers }) => moveComputers(admin, cloud))
      .then((moved) => {
        if (moved && !("skipped" in moved && moved.skipped)) console.info("[Tensor Move] Swept", moved);
      })
      .catch((error: unknown) => console.error("[Tensor Move] Sweep failed", error));
    // Published apps on a Fly machine each moved to shared ones, one at a time (lib/tensor-site-move.ts).
    void import("@/lib/tensor-site-move")
      .then(({ moveSites }) => moveSites(admin, cloud))
      .then((moved) => {
        if (moved && !("skipped" in moved && moved.skipped)) console.info("[Tensor Site Move] Swept", moved);
      })
      .catch((error: unknown) => console.error("[Tensor Site Move] Sweep failed", error));
    // Gmail watched for the people who connected it, so important mail is told as it comes (lib/tensor-mail-alerts.ts).
    void import("@/lib/tensor-mail-alerts")
      .then(({ syncMailWatches }) => syncMailWatches(admin))
      .catch((error: unknown) => console.error("[Tensor Mail] Sweep failed", error));
    // Mailboxes that send no word of new mail, for the people who asked to be told (lib/tensor-mail-polls.ts).
    void import("@/lib/tensor-mail-polls")
      .then(({ pollMail }) => pollMail(admin))
      .catch((error: unknown) => console.error("[Tensor Mail] Looking for new mail failed", error));
    // Orders on their way to them, asked after until they are there (lib/tensor-orders.ts). Before the
    // texting below, so what just happened is told in this same minute.
    await import("@/lib/tensor-orders")
      .then(({ sweepOrders }) => Promise.race([sweepOrders(admin), new Promise<void>((done) => setTimeout(done, 20_000).unref?.())]))
      .catch((error: unknown) => console.error("[Tensor Orders] Sweep failed", error));
    // Tensor texting first: in the morning, or after a quiet while (lib/tensor-check-ins.ts).
    try {
      const checked = await runDueCheckIns(admin);
      if (checked) console.info(`[Tensor Check-in] Texting ${checked} first`);
    } catch (error) {
      console.error("[Tensor Check-in] Sweep failed", error);
    }
  };
  setTimeout(() => {
    void sweep();
    setInterval(() => void sweep(), EVERY_MS).unref?.();
  }, FIRST_AFTER_MS).unref?.();
}

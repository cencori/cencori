import { NextRequest, NextResponse } from "next/server";
import { cronDisabled } from "@/lib/cron";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { readTensorCloudConfig } from "@/lib/tensor-cloud";
import { accountsWithApps, applyPlanToApps } from "@/lib/tensor-cloud-tasks";
import { chargeApiDisks } from "@/lib/tensor-api";
import { syncTeamPlans } from "@/lib/tensor-team-plan";

// Once a day, everything published from Tensor is brought in line with its owner's plan as it is
// now: new allowances when the plan changed, paused when it lapsed or no longer includes it,
// served again when it does. An app paused for 30 days is deleted, with its data, after a warning
// by email a week before (lib/tensor-cloud-tasks.ts, applyPlanToApps). And each Tensor API
// project's disk is charged for the day (lib/tensor-api.ts, chargeApiDisks). Before all that, every
// running team plan is put on the accounts of its people that may have it now.

async function run(request: NextRequest) {
  const off = cronDisabled();
  if (off) return off;
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "Server misconfiguration" }, { status: 503 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const config = readTensorCloudConfig();
  if (!config) return NextResponse.json({ skipped: "Tensor cloud is not set up here." });

  const admin = createAdminClient();
  // Team plans first: someone whose own plan ended since yesterday moves onto their team's, and
  // their apps below are then measured against it (lib/tensor-team-plan.ts).
  const teams = await syncTeamPlans(admin).catch((error) => {
    console.error("[Cron] Syncing Tensor team plans failed", error);
    return { teams: 0, accounts: 0, failed: -1 };
  });
  console.log("[Cron] Tensor team plans synced", teams);
  const totals = { accounts: 0, applied: 0, paused: 0, warned: 0, deleted: 0, failed: 0 };
  for (const userId of await accountsWithApps(admin)) {
    try {
      const done = await applyPlanToApps(admin, config, userId);
      totals.accounts += 1;
      totals.applied += done.applied;
      totals.paused += done.paused;
      totals.warned += done.warned;
      totals.deleted += done.deleted;
      totals.failed += done.failed;
    } catch (error) {
      totals.failed += 1;
      console.error(`[Cron] Applying plans to the Tensor apps of ${userId} failed`, error);
    }
  }
  console.log("[Cron] Tensor apps brought in line with plans", totals);
  // The day's charge for each Tensor API project's disk (once a day, however often this runs).
  const disks = await chargeApiDisks(admin).catch((error) => {
    console.error("[Cron] Charging Tensor API disks failed", error);
    return { charged: 0, failed: -1 };
  });
  console.log("[Cron] Tensor API disks charged", disks);
  return NextResponse.json({ success: true, ...totals, disks, teams, timestamp: new Date().toISOString() });
}

export const GET = run;
export const POST = run;

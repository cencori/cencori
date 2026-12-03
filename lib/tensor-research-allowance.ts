import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import { effectiveTensorPlan, getOrCreateTensorBillingAccount } from "@/lib/tensor-billing";
import { researchWindow, RESEARCH_RUNS_PER_MONTH } from "@/lib/tensor-research-plans";

type Admin = ReturnType<typeof createAdminClient>;

export type ResearchAllowance = {
  /** Runs the plan includes each month; 0 when it includes none. */
  included: number;
  /** Runs started in this month of the plan. */
  used: number;
  /** When the month's runs come back, or null without a pass. */
  resetsAt: string | null;
};

/**
 * How many deep research runs the person has this month (decided 2026-12-02: Pro 2, Max 3,
 * Ultra 4, none below Pro). A month is counted from the day their pass started, as the plan is
 * billed. Every run started counts, whether it finished or was stopped, except one that failed (a
 * run that broke on Tensor's side is not the person's to pay for) and an academic version of
 * research already done in the chat (it is that research, rewritten).
 */
export async function readResearchAllowance(admin: Admin, userId: string, now = new Date()): Promise<ResearchAllowance> {
  const account = await getOrCreateTensorBillingAccount(admin, userId);
  const plan = effectiveTensorPlan(account, now);
  const included = RESEARCH_RUNS_PER_MONTH[plan] ?? 0;
  const window = researchWindow(account.entitlement_starts_at, now);
  if (included === 0 || !window) return { included, used: 0, resetsAt: window?.endsAt ?? null };
  const { count, error } = await admin
    .from("tensor_chat_research_runs")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .neq("status", "failed")
    .or("format.neq.academic,follows_run_id.is.null")
    .gte("created_at", window.startsAt);
  if (error) throw error;
  return { included, used: count ?? 0, resetsAt: window.endsAt };
}

import "server-only";

import { sendTensorBillingEmail } from "@/lib/tensor-billing-email";
import { queueEvent } from "@/lib/tensor-check-ins";
import { payUrl } from "@/lib/tensor-renewals";
import type { createAdminClient } from "@/lib/supabaseAdmin";

/**
 * Renewal reminders for a Tensor month that will not renew by itself.
 *
 * A subscription renews, and so does a plan with a card kept for it or enough in its balance
 * (lib/tensor-renewals.ts): neither needs reminding. Any other is a single month that ends unless
 * it is paid for again, so its owner is emailed three days before, the day before, and once when
 * it has ended, and Tensor tells them before it does. Each goes once for a given end date, claimed in the
 * database before it is sent, so the hourly job can run as often or as late as it likes.
 */

type Admin = ReturnType<typeof createAdminClient>;

export type RenewalReminder = "ends_3" | "ends_1" | "ended";

const DAY_MS = 24 * 60 * 60 * 1000;
const ORDER: RenewalReminder[] = ["ends_3", "ends_1", "ended"];
/** Said wherever a payment link is: a card used there is kept (openCheckout on the website). */
const CARD_KEPT = "If you pay by card, we keep it to renew your plan each month; you can turn that off in Billing.";
/** A month that ended longer ago than this is past reminding. */
const ENDED_REMIND_DAYS = 2;

/** The reminder a month ending at `endsAt` has reached, if any. */
export function renewalReminderDue(endsAt: string | null, now = Date.now()): RenewalReminder | null {
  const end = endsAt ? Date.parse(endsAt) : Number.NaN;
  if (Number.isNaN(end)) return null;
  if (now >= end) return now < end + ENDED_REMIND_DAYS * DAY_MS ? "ended" : null;
  const left = end - now;
  if (left <= DAY_MS) return "ends_1";
  if (left <= 3 * DAY_MS) return "ends_3";
  return null;
}

export function renewalReminderText(
  kind: RenewalReminder,
  planName: string,
): { title: string; body: string } {
  switch (kind) {
    case "ends_3":
      return {
        title: `Your Tensor ${planName} plan ends in 3 days`,
        body: "Pay for another month now and it is added to the end of this one, so you lose none of the days you have left.",
      };
    case "ends_1":
      return {
        title: `Your Tensor ${planName} plan ends tomorrow`,
        body: "Pay for another month now and it is added to the end of this one, so nothing is interrupted.",
      };
    case "ended":
      return {
        title: `Your Tensor ${planName} plan has ended`,
        body: "You are back on the trial. Choose a plan to pick up where you left off.",
      };
  }
}

/** The hourly job: every month's reminder that is due and has not been sent. */
export async function sendTensorRenewalReminders(
  db: Admin,
  now = Date.now(),
  /** Accounts that renew by themselves (runRenewals), told of it there. */
  handled: ReadonlySet<string> = new Set(),
): Promise<{ sent: number }> {
  const from = new Date(now - ENDED_REMIND_DAYS * DAY_MS).toISOString();
  const to = new Date(now + 3 * DAY_MS).toISOString();
  const { data: accounts, error } = await db
    .from("basecode_billing_accounts")
    .select("id, user_id, plan_code, entitlement_ends_at")
    .neq("plan_code", "free")
    .eq("status", "active")
    .gte("entitlement_ends_at", from)
    .lte("entitlement_ends_at", to)
    .limit(5_000);
  // No table or column yet (migration not applied): send nothing rather than fail the whole job.
  if (error || !accounts?.length) return { sent: 0 };

  const ids = accounts.map((account) => account.id as string);
  const [{ data: subscriptions }, { data: plans }] = await Promise.all([
    db.from("basecode_subscriptions").select("account_id, status").in("account_id", ids),
    db.from("basecode_plans").select("code, name"),
  ]);
  // A subscription still being collected on renews, or is retried, by Bachs.
  const renewing = new Set(
    ((subscriptions ?? []) as Array<{ account_id: string; status: string }>)
      .filter((row) => ["active", "trialing", "past_due"].includes(row.status))
      .map((row) => row.account_id),
  );
  const names = new Map(
    ((plans ?? []) as Array<{ code: string; name: string }>).map((plan) => [plan.code, plan.name]),
  );

  let sent = 0;
  for (const account of accounts as Array<{
    id: string;
    user_id: string;
    plan_code: string;
    entitlement_ends_at: string | null;
  }>) {
    if (renewing.has(account.id) || handled.has(account.id)) continue;
    const kind = renewalReminderDue(account.entitlement_ends_at, now);
    if (!kind) continue;
    try {
      // Reaching a later reminder covers the earlier ones it skipped.
      const { data: claimed, error: claimError } = await db.rpc("basecode_claim_renewal_reminder", {
        p_account_id: account.id,
        p_kinds: ORDER.slice(0, ORDER.indexOf(kind) + 1),
      });
      if (claimError || claimed !== true) continue;

      const text = renewalReminderText(kind, names.get(account.plan_code) ?? "paid");
      const url = payUrl(account.plan_code);
      const delivered = await sendTensorBillingEmail(account.user_id, { ...text, body: `${text.body} ${CARD_KEPT}`, button: { label: kind === "ended" ? "Choose a plan" : "Pay for another month", url } });
      // And from Tensor itself, in its own words: in their chat, and on WhatsApp when it can.
      if (kind !== "ended") {
        await queueEvent(db as never, {
          userId: account.user_id,
          key: "plan-ending",
          about: `Their Tensor ${names.get(account.plan_code) ?? "paid"} plan ends ${kind === "ends_1" ? "tomorrow" : "in 3 days"} and nothing is set to renew it. Another month is added to the end, so they lose no days. They pay here, by card, transfer or OPay (give them the whole link): ${url} . In Billing they can also pay for several months ahead, so it renews by itself. A card they use is kept to renew the plan each month, unless they turn that off in Billing: say so. One short text, no pressure.`,
        }).catch((cause) => console.error("[Tensor Billing] Telling them in chat failed", cause instanceof Error ? cause.message : cause));
      }
      if (delivered) sent++;
    } catch (cause) {
      console.error("[Tensor Billing] Renewal reminder failed", cause instanceof Error ? cause.message : cause);
    }
  }
  return { sent };
}

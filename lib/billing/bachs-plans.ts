/**
 * Who may start Pro, the org's Bachs customer (naira), and checking a Bachs
 * charge against the plan's price. Dollar cards are on Stripe: ./stripe.ts.
 */

import type { createAdminClient } from "@/lib/supabaseAdmin";
import { createCustomer } from "@/lib/bachsClient";
import {
  CENCORI_PAID_PLANS,
  type PaidPlanTier,
  type PlanBillingInterval,
} from "@/lib/billing/plans";

type AdminClient = ReturnType<typeof createAdminClient>;

/** Only Pro is sold. Team is kept for existing subscribers and isn't sold. */
export type BachsPlanTier = Extract<PaidPlanTier, "pro">;

export type BachsCustomerOrg = {
  id: string;
  slug: string;
  name: string | null;
  billing_email: string | null;
  bachs_customer_id: string | null;
};

/**
 * The org's Bachs customer, created and saved on first use. One customer per
 * org, so every webhook (subscription, invoice, charge) can be traced back to
 * the org by customer id even when Bachs leaves metadata out.
 */
export async function ensureBachsCustomer(
  admin: AdminClient,
  org: BachsCustomerOrg,
  fallback: { email: string; name: string },
): Promise<string> {
  if (org.bachs_customer_id) return org.bachs_customer_id;

  const customer = await createCustomer({
    email: org.billing_email || fallback.email,
    name: org.name || fallback.name,
    metadata: { org_id: org.id, org_slug: org.slug },
  });

  // Only claim it if no concurrent request saved one first.
  const { data: saved, error } = await admin
    .from("organizations")
    .update({ bachs_customer_id: customer.customer_id })
    .eq("id", org.id)
    .is("bachs_customer_id", null)
    .select("bachs_customer_id")
    .maybeSingle();
  if (error) throw new Error(`Could not save the Bachs customer: ${error.message}`);
  if (saved?.bachs_customer_id) return saved.bachs_customer_id as string;

  const { data: current, error: readError } = await admin
    .from("organizations")
    .select("bachs_customer_id")
    .eq("id", org.id)
    .maybeSingle();
  if (readError || !current?.bachs_customer_id) {
    throw new Error("Could not save the Bachs customer");
  }
  return current.bachs_customer_id as string;
}

export type CardCheckoutOrg = {
  subscription_tier?: string | null;
  subscription_status?: string | null;
  subscription_id?: string | null;
  subscription_current_period_end?: string | null;
  billing_provider?: string | null;
};

const LIVE_SUBSCRIPTION_STATUSES = new Set(["active", "trialing", "past_due", "unpaid"]);

/**
 * Whether the org may start a Pro subscription by card, on Stripe: Free orgs, orgs whose card
 * subscription is still on Bachs (it is replaced), and naira-pass orgs whose prepaid period has
 * ended. An org with a live Stripe subscription or prepaid naira time left can't, or it would pay
 * twice.
 */
export function canStartCardSubscription(
  org: CardCheckoutOrg | null | undefined,
  now: Date = new Date(),
): { ok: true } | { ok: false; reason: "already_subscribed" | "naira_period_running" | "not_self_serve" } {
  const tier = org?.subscription_tier ?? "free";
  if (tier === "free") return { ok: true };
  if (tier === "enterprise") return { ok: false, reason: "not_self_serve" };
  if (org?.billing_provider === "stripe") {
    return LIVE_SUBSCRIPTION_STATUSES.has(org.subscription_status ?? "")
      ? { ok: false, reason: "already_subscribed" }
      : { ok: true };
  }
  if (org?.billing_provider === "bachs") {
    if (org.subscription_id) return { ok: true };
    const end = org.subscription_current_period_end ? Date.parse(org.subscription_current_period_end) : NaN;
    return Number.isFinite(end) && end > now.getTime()
      ? { ok: false, reason: "naira_period_running" }
      : { ok: true };
  }
  return { ok: false, reason: "already_subscribed" };
}

const PAID_CHARGE_STATUSES = new Set(["succeeded", "successful", "paid"]);

/**
 * Whether a charge fetched back from Bachs pays for this plan subscription:
 * paid, in US dollars, at least the plan's price for the interval.
 */
export function verifySubscriptionCharge(params: {
  charge: { charge_id?: string; status?: string; currency?: string; amount?: string } | null | undefined;
  chargeId: string;
  tier: BachsPlanTier;
  interval: PlanBillingInterval;
}): { ok: true } | { ok: false; reason: string } {
  const { charge, chargeId, tier, interval } = params;
  if (!charge || charge.charge_id !== chargeId) return { ok: false, reason: "charge_id_mismatch" };
  if (!PAID_CHARGE_STATUSES.has(String(charge.status ?? "").toLowerCase())) {
    return { ok: false, reason: "unsettled_status" };
  }
  if (String(charge.currency ?? "").toUpperCase() !== "USD") return { ok: false, reason: "currency_mismatch" };
  const cents = Math.round(Number(String(charge.amount ?? "").replace(/,/g, "")) * 100);
  if (!Number.isFinite(cents) || cents <= 0) return { ok: false, reason: "invalid_amount" };
  if (cents < CENCORI_PAID_PLANS[tier].prices[interval]) return { ok: false, reason: "amount_below_price" };
  return { ok: true };
}

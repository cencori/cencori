/**
 * Credits: usage topped up on a paid plan, in any amount within limits. See
 * database/brimble/3100_tensor_refills.sql for how it is spent: after each period's own share,
 * and never expiring.
 *
 * The rate is the plan's own, made dearer by REFILL_PREMIUM: a plan sells its month's model
 * ceiling for its price, so a refill sells the same usage for half as much again. Every naira of
 * a refill therefore buys less usage than a naira of the plan, which keeps every refill earning
 * above what it lets through, and makes refilling often dearer than the next plan up.
 */
import type { BachsCollectionData } from "@/lib/bachsClient";
import type { createAdminClient } from "@/lib/supabaseAdmin";
import { tensorPlanPriceMinor, type TensorPlanRow } from "@/lib/tensor-billing";

type Admin = ReturnType<typeof createAdminClient>;
type Currency = "NGN" | "USD";
type PlanForRefill = Pick<TensorPlanRow, "code" | "price_ngn_minor" | "price_usd_minor" | "pass_budget_microusd" | "billing_period_days">;

export const REFILL_PREMIUM = 1.5;
/** The least and most one refill may be: enough to be worth a payment's fees, and no more than a month's worth. */
export const REFILL_LIMITS_MINOR = { NGN: { min: 50_000, max: 10_000_000 }, USD: { min: 100, max: 10_000 } } as const;
/** Suggested amounts are rounded up to these: 50 naira, and 50 cents. */
const STEP_MINOR = { NGN: 5000, USD: 50 } as const;

/** The usage an amount buys on a plan, in microdollars of model cost; null where it cannot be refilled. */
export function refillCreditMicrousd(plan: PlanForRefill, amountMinor: number, currency: Currency): number | null {
  if (plan.code === "free" || !plan.pass_budget_microusd || plan.pass_budget_microusd <= 0) return null;
  const month = tensorPlanPriceMinor(plan, currency);
  if (!month || amountMinor <= 0) return null;
  return Math.floor((amountMinor * plan.pass_budget_microusd) / (month * REFILL_PREMIUM));
}

/** What a credit balance is worth at the plan's top-up rate, in minor units: what it would cost to buy again. */
export function creditValueMinor(plan: PlanForRefill, microusd: number, currency: Currency): number | null {
  if (!plan.pass_budget_microusd || plan.pass_budget_microusd <= 0) return null;
  const month = tensorPlanPriceMinor(plan, currency);
  if (!month) return null;
  return Math.floor((microusd * month * REFILL_PREMIUM) / plan.pass_budget_microusd);
}

/** What a week of the plan's usage costs as a refill, rounded up: the unit the page suggests amounts in. */
export function refillWeekMinor(plan: PlanForRefill, currency: Currency): number | null {
  if (plan.code === "free" || !plan.pass_budget_microusd) return null;
  const month = tensorPlanPriceMinor(plan, currency);
  if (!month) return null;
  const raw = (month * 7 * REFILL_PREMIUM) / (plan.billing_period_days || 30);
  return Math.ceil(raw / STEP_MINOR[currency]) * STEP_MINOR[currency];
}

/** Whether an amount may be bought: whole naira (or cents), within the limits. */
export function refillAmountAllowed(amountMinor: unknown, currency: Currency): amountMinor is number {
  if (typeof amountMinor !== "number" || !Number.isInteger(amountMinor)) return false;
  if (currency === "NGN" && amountMinor % 100 !== 0) return false;
  const { min, max } = REFILL_LIMITS_MINOR[currency];
  return amountMinor >= min && amountMinor <= max;
}

/** What the billing page is told: a week's price and the limits, per currency, for a paid plan. */
export function refillOffer(plan: PlanForRefill) {
  const ngn = refillWeekMinor(plan, "NGN");
  const usd = refillWeekMinor(plan, "USD");
  if (ngn === null && usd === null) return null;
  return {
    ngn: ngn === null ? null : { weekMinor: ngn, ...REFILL_LIMITS_MINOR.NGN },
    usd: usd === null ? null : { weekMinor: usd, ...REFILL_LIMITS_MINOR.USD },
  };
}

export function refillReference(id: string): string {
  return `refill-${id.replaceAll("-", "")}`;
}

/** The refill a paid charge is for: by the id we put in its metadata, its reference, or Bachs's checkout id. */
async function findRefill(
  admin: Admin,
  charge: { reference?: string | null; checkout_id?: string | null; metadata?: Record<string, string> | null },
  data: Pick<BachsCollectionData, "reference" | "checkout_id" | "metadata">,
) {
  const columns = "id, account_id, plan_code, expected_amount_minor, currency, status";
  const ours = charge.metadata?.refill_id ?? data.metadata?.refill_id;
  if (ours) {
    const { data: row } = await admin.from("tensor_refills").select(columns).eq("id", ours).maybeSingle();
    if (row) return row;
  }
  const reference = charge.reference || data.reference;
  if (reference) {
    const { data: row } = await admin.from("tensor_refills").select(columns).eq("reference", reference).maybeSingle();
    if (row) return row;
  }
  const theirs = charge.checkout_id ?? data.checkout_id;
  if (theirs) {
    const { data: row } = await admin.from("tensor_refills").select(columns).eq("provider_checkout_id", theirs).maybeSingle();
    if (row) return row;
  }
  return null;
}

/**
 * A refill's payment, verified with Bachs by the caller. The usage it buys is worked out again
 * from what was actually paid, at the plan's refill rate, so nothing on the page decides it.
 * Thrown errors make Bachs try again.
 */
export async function applyRefillPayment(
  admin: Admin,
  payment: {
    charge: { charge_id: string; reference?: string | null; checkout_id?: string | null; metadata?: Record<string, string> | null };
    amountMinor: number;
    currency: Currency;
  },
  data: Pick<BachsCollectionData, "reference" | "checkout_id" | "metadata">,
): Promise<void> {
  const refill = await findRefill(admin, payment.charge, data);
  if (!refill) throw new Error("Tensor refill not found for this charge.");
  if (refill.status === "paid") return;
  if (payment.currency === refill.currency && payment.amountMinor < Number(refill.expected_amount_minor)) {
    throw new Error("Refill payment is below its amount.");
  }

  const { data: plan, error: planError } = await admin
    .from("basecode_plans")
    .select("code, price_ngn_minor, price_usd_minor, pass_budget_microusd, billing_period_days")
    .eq("code", refill.plan_code)
    .single();
  if (planError || !plan) throw new Error("The refill's plan could not be read.");
  const credit = refillCreditMicrousd(plan as PlanForRefill, payment.amountMinor, payment.currency);
  if (!credit) throw new Error("The refill has no rate in the payment's currency.");

  const { data: applied, error } = await admin.rpc("tensor_apply_refill", {
    p_refill_id: refill.id,
    p_transaction_id: payment.charge.charge_id,
    p_amount_minor: payment.amountMinor,
    p_currency: payment.currency,
    p_credit_microusd: credit,
  });
  if (error) throw new Error(`Could not apply the refill: ${error.message}`);
  if ((applied as { applied?: boolean } | null)?.applied) await notePool(admin, refill.account_id, refill.id);
}

/**
 * What there is to spend now that a top-up is in: what was left, and what it bought. The credit
 * meter starts again from here (usageMeters). Without it the meter falls back to what the top-up
 * bought, so a failure here is logged and nothing more.
 */
export async function notePool(admin: Admin, accountId: string, refillId: string): Promise<void> {
  try {
    const { data: period, error: periodError } = await admin
      .rpc("basecode_allowance_period", { p_account_id: accountId })
      .single();
    if (periodError || !period) throw periodError ?? new Error("No allowance period.");
    const row = period as { starts_at: string; budget_microusd: number | string | null; cost_used_microusd: number | string | null };
    const { data: balance, error: balanceError } = await admin.rpc("tensor_credit_balance", {
      p_account_id: accountId,
      p_before: row.starts_at,
    });
    if (balanceError) throw balanceError;
    const atStart = Number(balance ?? 0) || 0;
    const budget = row.budget_microusd === null ? 0 : Number(row.budget_microusd) || 0;
    const cost = Number(row.cost_used_microusd ?? 0) || 0;
    const pool = Math.max(atStart - Math.max(cost - (budget - atStart), 0), 0);
    const { error: updateError } = await admin.from("tensor_refills").update({ pool_microusd: pool }).eq("id", refillId);
    if (updateError) throw updateError;
  } catch (error) {
    console.error("[Tensor Refills] Recording what there is to spend failed", error);
  }
}

import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createCheckoutSession } from "@/lib/bachsClient";
import { noStoreHeaders } from "@/lib/tensor-auth";
import {
  authenticateTensorBillingRequest,
  effectiveTensorPlan,
  getOrCreateTensorBillingAccount,
  getTensorPlan,
  tensorCheckoutReturnUrl,
  tensorPlanPriceMinor,
} from "@/lib/tensor-billing";
import { BALANCE_MONTHS_MAX, BALANCE_PURCHASE } from "@/lib/tensor-renewals";

const say = (error: string, status: number) => NextResponse.json({ error }, { headers: noStoreHeaders(), status });

/**
 * A checkout that puts months of the person's plan in their balance, paid by any method. Each month
 * is taken from there as the one before ends (lib/tensor-renewals.ts). The webhook adds the money
 * once Bachs confirms it (purchase_type "tensor_balance").
 */
export async function POST(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session?.user.email) return say("Your Cencori session is invalid.", 401);
  const body = (await request.json().catch(() => null)) as { months?: unknown; currency?: unknown; return_url?: unknown } | null;
  const months = body?.months;
  if (typeof months !== "number" || !Number.isInteger(months) || months < 1 || months > BALANCE_MONTHS_MAX) {
    return say(`Choose between 1 and ${BALANCE_MONTHS_MAX} months.`, 400);
  }
  const currency = body?.currency === "USD" ? "USD" : "NGN";
  const returnUrl = tensorCheckoutReturnUrl(body?.return_url);
  if (!returnUrl) return say("Open this from Tensor's billing page.", 400);

  const id = randomUUID();
  try {
    const account = await getOrCreateTensorBillingAccount(session.admin, session.user.id);
    const [{ data: seat, error: seatError }, { data: running, error: runningError }] = await Promise.all([
      session.admin.from("basecode_billing_accounts").select("team_plan_id").eq("id", account.id).maybeSingle(),
      session.admin.from("basecode_subscriptions").select("status").eq("account_id", account.id).in("status", ["active", "trialing", "past_due"]).maybeSingle(),
    ]);
    if (seatError || runningError) throw new Error("Could not read what the plan is paid by.");
    if (seat?.team_plan_id) return say("Your team pays for your plan.", 409);
    if (running) return say("Your plan already renews by subscription.", 409);
    const plan = await getTensorPlan(session.admin, effectiveTensorPlan(account));
    const price = plan.code === "free" ? null : tensorPlanPriceMinor(plan, currency);
    if (!price) return say("Choose a plan first, then pay ahead for it.", 409);

    const amountMinor = price * months;
    const reference = `balance-${id.replaceAll("-", "")}`;
    const { error: insertError } = await session.admin.from("tensor_balance_topups").insert({ id, account_id: account.id, reference, amount_minor: amountMinor, currency });
    if (insertError) throw new Error(`Could not create the top-up: ${insertError.message}`);
    const name = (session.user.user_metadata?.full_name as string | undefined) || session.user.email.split("@")[0];
    const checkout = await createCheckoutSession({
      success_url: `${returnUrl}?billing_return=balance`,
      cancel_url: `${returnUrl}?billing_cancelled=1`,
      reference,
      expires_in_minutes: 30,
      pricing: { currency, price_type: "fixed", amount: (amountMinor / 100).toFixed(2) },
      billing_currency: currency,
      customer: { email: session.user.email, name },
      metadata: { purchase_type: BALANCE_PURCHASE, topup_id: id, account_id: account.id, user_id: session.user.id },
    });
    const { error: updateError } = await session.admin.from("tensor_balance_topups").update({ provider_checkout_id: checkout.checkout_id }).eq("id", id);
    if (updateError) throw new Error("Could not save the provider checkout.");
    return NextResponse.json({ topupId: id, checkoutUrl: checkout.checkout_url, amountMinor, currency }, { headers: noStoreHeaders() });
  } catch (error) {
    console.error("[Tensor Billing] Balance checkout failed", error);
    await session.admin.from("tensor_balance_topups").update({ status: "failed" }).eq("id", id).eq("status", "pending");
    return say("Checkout is temporarily unavailable. Please try again.", 502);
  }
}

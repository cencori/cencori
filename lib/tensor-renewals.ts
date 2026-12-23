import "server-only";

/**
 * Tensor plans that renew by themselves (database/brimble/9750_tensor_renewals.sql).
 *
 * A plan is paid for a month at a time. The next month is paid for by itself in one of two ways:
 *
 *   - from their balance, money put in by any method (a transfer, OPay, mobile money, a card);
 *   - by the card they paid with, when the checkout told them it would be kept for that.
 *
 * The balance goes first. A card is charged on the plan's last day, never less than a day after an
 * email said so, and at most three times. Whoever has neither is reminded instead, with a link to
 * pay (lib/tensor-renewal-reminders.ts). The database decides whether a month may be renewed and
 * grants it, so two servers, or a payment landing at the same moment, cannot pay for it twice.
 */
import {
  chargeSavedCard,
  createCheckoutSession,
  createCustomer,
  getCharge,
  getPayment,
  removePaymentMethod,
  type BachsCollectionData,
  type BachsPaymentMethodSavedData,
  type CreateCheckoutSessionInput,
} from "@/lib/bachsClient";
import { collectedMoney } from "@/lib/billing/collected-money";
import { savedEventCustomerId } from "@/lib/billing/saved-cards";
import { paymentOutcome } from "@/lib/billing/usage-bills";
import { sendTensorBillingEmail } from "@/lib/tensor-billing-email";
import type { createAdminClient } from "@/lib/supabaseAdmin";
import { majorAmountToMinor, tensorPlanPriceMinor, type TensorCurrency, type TensorPlanRow } from "@/lib/tensor-billing";

type Admin = ReturnType<typeof createAdminClient>;

export const RENEWAL_PURCHASE = "tensor_renewal";
export const BALANCE_PURCHASE = "tensor_balance";
/** The most months one payment may put in the balance. */
export const BALANCE_MONTHS_MAX = 12;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const NOTICE_DAYS = 3;
/** A card is not tried once the plan ended this long ago; money in the balance still renews it, for longer. */
const CARD_AFTER_MS = 3 * DAY_MS;
const BALANCE_AFTER_MS = 60 * DAY_MS;
const CARD_TRIES = 3;
/** Failures another try will not fix: a new card, or another way to pay, will. */
const FINAL_FAILURES = /expired|unusable|card_required|authentication|no_saved|off_session|not_supported|unknown_outcome/i;

export type RenewalRow = {
  account_id: string;
  auto_renew: boolean;
  consented_at: string | null;
  customer_id: string | null;
  payment_method_id: string | null;
  card_brand: string | null;
  card_last4: string | null;
  card_currency: TensorCurrency | null;
  noticed_for: string | null;
  noticed_at: string | null;
};
type Tried = { for_end: string; status: string; failure_code: string | null };
type Priced = Pick<TensorPlanRow, "price_ngn_minor" | "price_usd_minor">;
export type RenewsBy = { by: "balance"; currency: TensorCurrency; priceMinor: number } | { by: "card"; currency: TensorCurrency; priceMinor: number; last4: string | null };

export function moneyText(minor: number, currency: TensorCurrency): string {
  const major = minor / 100;
  return currency === "NGN" ? `₦${major.toLocaleString("en-NG", { maximumFractionDigits: 2 })}` : `$${major.toFixed(major % 1 ? 2 : 0)}`;
}

/** What will pay for the month after `endsAt`, or null when nothing will and they must. */
export function renewsBy(
  row: RenewalRow | null | undefined,
  balance: Record<TensorCurrency, number>,
  plan: Priced,
  tried: Tried[] = [],
): RenewsBy | null {
  if (!row?.auto_renew) return null;
  for (const currency of ["NGN", "USD"] as const) {
    const priceMinor = tensorPlanPriceMinor(plan as TensorPlanRow, currency);
    if (priceMinor && balance[currency] >= priceMinor) return { by: "balance", currency, priceMinor };
  }
  if (!row.payment_method_id || !row.customer_id || !row.card_currency) return null;
  const failed = tried.filter((one) => one.status === "failed");
  if (failed.length >= CARD_TRIES || failed.some((one) => FINAL_FAILURES.test(one.failure_code ?? ""))) return null;
  const priceMinor = tensorPlanPriceMinor(plan as TensorPlanRow, row.card_currency);
  return priceMinor ? { by: "card", currency: row.card_currency, priceMinor, last4: row.card_last4 } : null;
}

const ROW = "account_id, auto_renew, consented_at, customer_id, payment_method_id, card_brand, card_last4, card_currency, noticed_for, noticed_at";

export async function planBalance(admin: Admin, accountId: string): Promise<Record<TensorCurrency, number>> {
  const [ngn, usd] = await Promise.all((["NGN", "USD"] as const).map(async (currency) => {
    const { data, error } = await admin.rpc("tensor_plan_balance", { p_account_id: accountId, p_currency: currency });
    if (error) throw new Error(`Could not read the balance: ${error.message}`);
    return Number(data ?? 0) || 0;
  }));
  return { NGN: ngn, USD: usd };
}

/** One account's renewing, as its billing page and the hourly job see it. */
export async function readRenewal(admin: Admin, accountId: string, plan: Priced, endsAt: string | null) {
  const [{ data, error }, balance, tried] = await Promise.all([
    admin.from("tensor_renewals").select(ROW).eq("account_id", accountId).maybeSingle(),
    planBalance(admin, accountId),
    endsAt
      ? admin.from("tensor_renewal_charges").select("for_end, status, failure_code").eq("account_id", accountId).eq("for_end", endsAt)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (error || tried.error) throw new Error("Could not read how the plan renews.");
  const row = data as RenewalRow | null;
  return { row, balance, by: renewsBy(row, balance, plan, (tried.data ?? []) as Tried[]) };
}

// ── Keeping a card ───────────────────────────────────────────────────────

/** The account's own Bachs customer, made on first use. A card belongs to it. */
export async function ensureTensorCustomer(
  admin: Admin,
  account: { id: string; provider_customer_id?: string | null },
  person: { userId: string; email: string; name: string },
): Promise<string> {
  if (account.provider_customer_id) return account.provider_customer_id;
  const customer = await createCustomer({
    email: person.email,
    name: person.name,
    metadata: { tensor_account_id: account.id, user_id: person.userId },
  });
  // The first one saved is kept, when two are made at once.
  const { data } = await admin.from("basecode_billing_accounts").update({ provider_customer_id: customer.customer_id })
    .eq("id", account.id).is("provider_customer_id", null).select("provider_customer_id").maybeSingle();
  if (data?.provider_customer_id) return data.provider_customer_id as string;
  const { data: current } = await admin.from("basecode_billing_accounts").select("provider_customer_id").eq("id", account.id).maybeSingle();
  if (!current?.provider_customer_id) throw new Error("Could not save the Bachs customer.");
  return current.provider_customer_id as string;
}

/**
 * Opens a checkout that keeps the card. Where Bachs cannot keep one, the same checkout opens
 * without: being able to pay matters more.
 */
export async function createSavingCheckout(input: CreateCheckoutSessionInput) {
  try {
    return await createCheckoutSession({ ...input, save_payment_method: true });
  } catch (error) {
    if (!/CANNOT_SAVE_PAYMENT_METHOD/.test(error instanceof Error ? error.message : "")) throw error;
    console.warn("[Tensor Renewals] This checkout cannot keep a card; opened without");
    return createCheckoutSession(input);
  }
}

/** They were told, on opening this checkout, that a card used in it is kept and renews the plan. */
export async function recordConsent(admin: Admin, accountId: string, currency: TensorCurrency): Promise<void> {
  const now = new Date().toISOString();
  const { error } = await admin.from("tensor_renewals")
    .upsert({ account_id: accountId, consented_at: now, consent_currency: currency, updated_at: now }, { onConflict: "account_id" });
  if (error) throw new Error(`Could not record the card's consent: ${error.message}`);
}

/** payment_method.saved for a Tensor account: the card its next months are charged to. */
export async function handleTensorCardSaved(data: BachsPaymentMethodSavedData, admin: Admin): Promise<boolean> {
  const customerId = savedEventCustomerId(data);
  if (!customerId) return false;
  const { data: account, error } = await admin.from("basecode_billing_accounts").select("id").eq("provider_customer_id", customerId).maybeSingle();
  if (error) throw new Error(`Could not find the card's account: ${error.message}`);
  if (!account) return false;
  const { data: row, error: rowError } = await admin.from("tensor_renewals").select("consented_at, consent_currency, auto_renew, payment_method_id").eq("account_id", account.id).maybeSingle();
  if (rowError) throw new Error(`Could not read the card's consent: ${rowError.message}`);
  if (!row?.consented_at || !data.payment_method_id) {
    console.warn("[Tensor Renewals] A card was saved but is not used", { consented: Boolean(row?.consented_at), named: Boolean(data.payment_method_id) });
    return true;
  }
  // Someone who had turned renewing off keeps it off, whatever card they pay with next.
  const turnedOff = Boolean(row.payment_method_id) && row.auto_renew === false;
  const { error: saveError } = await admin.from("tensor_renewals").update({
    auto_renew: !turnedOff,
    customer_id: customerId,
    payment_method_id: data.payment_method_id,
    card_brand: data.card_brand ?? null,
    card_last4: data.card_last4 ?? null,
    card_currency: row.consent_currency,
    updated_at: new Date().toISOString(),
  }).eq("account_id", account.id);
  if (saveError) throw new Error(`Could not keep the card: ${saveError.message}`);
  return true;
}

export async function setAutoRenew(admin: Admin, accountId: string, on: boolean): Promise<void> {
  const { error } = await admin.from("tensor_renewals").upsert({ account_id: accountId, auto_renew: on, updated_at: new Date().toISOString() }, { onConflict: "account_id" });
  if (error) throw new Error(`Could not change renewing: ${error.message}`);
}

/** Forgets the card, at Bachs first, so "removed" is only said once it is. */
export async function forgetCard(admin: Admin, accountId: string): Promise<void> {
  const { data } = await admin.from("tensor_renewals").select("customer_id, payment_method_id").eq("account_id", accountId).maybeSingle();
  if (!data?.payment_method_id || !data.customer_id) return;
  await removePaymentMethod(data.customer_id as string, data.payment_method_id as string).catch((error) => {
    if (!/Bachs API error 404/.test(error instanceof Error ? error.message : "")) throw error;
  });
  const { error } = await admin.from("tensor_renewals")
    .update({ payment_method_id: null, card_brand: null, card_last4: null, card_currency: null, consented_at: null, updated_at: new Date().toISOString() })
    .eq("account_id", accountId);
  if (error) throw new Error(`Could not forget the card: ${error.message}`);
}

// ── The balance ──────────────────────────────────────────────────────────

/** Money for the balance has arrived. A plan that had already ended is renewed with it at once. */
export async function handleBalanceTopup(data: BachsCollectionData, admin: Admin): Promise<void> {
  if (!data.charge_id) throw new Error("Bachs balance payment is missing a charge ID");
  const charge = await getCharge(data.charge_id);
  const id = charge?.metadata?.topup_id ?? data.metadata?.topup_id;
  if (!id) throw new Error("Bachs balance payment names no top-up");
  const { data: topup, error } = await admin.from("tensor_balance_topups").select("id, account_id, amount_minor, currency, status").eq("id", id).maybeSingle();
  if (error || !topup) throw new Error("Tensor balance top-up not found.");
  if (topup.status !== "paid") {
    const money = collectedMoney(charge);
    const amountMinor = majorAmountToMinor(money?.amount);
    if (paymentOutcome(charge.status) !== "paid" || money?.currency !== topup.currency || !amountMinor || amountMinor < Number(topup.amount_minor)) {
      console.error("[Tensor Renewals] A balance payment did not verify", {
        charge_id: data.charge_id, status: charge?.status ?? null, currency: charge?.currency ?? null, amount: charge?.amount ?? null,
        settlement_currency: charge?.settlement_currency ?? null, settlement_amount: charge?.settlement_amount ?? null,
      });
      throw new Error("Bachs balance payment did not verify");
    }
    const { error: applyError } = await admin.rpc("tensor_balance_topup_paid", { p_topup_id: topup.id, p_transaction_id: charge.charge_id });
    if (applyError) throw new Error(`Could not add to the balance: ${applyError.message}`);
  }
  const { data: account } = await admin.from("basecode_billing_accounts").select("id, entitlement_ends_at").eq("id", topup.account_id).maybeSingle();
  const endsAt = account?.entitlement_ends_at as string | null | undefined;
  if (endsAt && Date.parse(endsAt) <= Date.now()) await renewFromBalance(admin, topup.account_id as string, endsAt);
}

async function renewFromBalance(admin: Admin, accountId: string, endsAt: string): Promise<boolean> {
  for (const currency of ["NGN", "USD"] as const) {
    const { data, error } = await admin.rpc("tensor_renew_from_balance", { p_account_id: accountId, p_for_end: endsAt, p_currency: currency });
    if (error) throw new Error(`Could not renew from the balance: ${error.message}`);
    if ((data as { renewed?: boolean } | null)?.renewed) return true;
  }
  return false;
}

// ── The card ─────────────────────────────────────────────────────────────

type Begun = { id: string; plan: string; amount_minor: number; currency: TensorCurrency; customer_id: string; payment_method_id: string };
type Settled = { payment_id: string; status: string; amount?: string; currency?: string; failure_code?: string | null };

async function settle(admin: Admin, chargeId: string, payment: Settled, ask: { amount_minor: number; currency: string }): Promise<"paid" | "failed" | null> {
  const outcome = paymentOutcome(payment.status);
  if (!outcome) return null;
  const { data, error } = await admin.rpc("tensor_renewal_settle", {
    p_charge_id: chargeId,
    p_paid: outcome === "paid",
    p_payment_id: payment.payment_id || null,
    // A dollar card asked for naira may be reported in dollars: what was asked for is what it paid.
    p_amount_minor: payment.currency === ask.currency ? majorAmountToMinor(payment.amount) ?? ask.amount_minor : ask.amount_minor,
    p_currency: ask.currency,
    p_failure_code: outcome === "failed" ? payment.failure_code || "declined" : null,
  });
  if (error) throw new Error(`Could not settle a renewal: ${error.message}`);
  const result = data as { changed?: boolean; account_id?: string } | null;
  if (outcome === "failed" && result?.changed && result.account_id) await tellFailed(admin, result.account_id);
  return outcome;
}

async function chargeCard(admin: Admin, accountId: string, endsAt: string): Promise<"paid" | "failed" | "waiting" | null> {
  const { data, error } = await admin.rpc("tensor_renewal_begin", { p_account_id: accountId, p_for_end: endsAt });
  if (error) throw new Error(`Could not start a renewal: ${error.message}`);
  const begun = data as Begun | null;
  if (!begun?.id) return null;
  try {
    const payment = await chargeSavedCard({
      customer: begun.customer_id,
      payment_method: begun.payment_method_id,
      amount: (Number(begun.amount_minor) / 100).toFixed(2),
      currency: begun.currency,
      description: "Tensor, one month",
      reference: `renewal-${begun.id.replaceAll("-", "")}`,
      idempotencyKey: `tensor-renewal-${begun.id}`,
      metadata: { purchase_type: RENEWAL_PURCHASE, renewal_id: begun.id, account_id: accountId },
    });
    await admin.from("tensor_renewal_charges").update({ provider_payment_id: payment.payment_id }).eq("id", begun.id).eq("status", "processing");
    return (await settle(admin, begun.id, payment, begun)) ?? "waiting";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const refused = /Bachs API error 4\d\d/.test(message) && !/error (408|409|429)/.test(message);
    console.error("[Tensor Renewals] Charging a card failed", { renewal: begun.id, refused, message: message.slice(0, 300) });
    // Refused: no money moved. Anything else may have gone through, so it waits for Bachs to say
    // (the webhook, or runRenewals below) and is never simply sent again.
    if (!refused) return "waiting";
    const code = /"error_code":\s*"([A-Z_]+)"/.exec(message)?.[1]?.toLowerCase() ?? "refused";
    await settle(admin, begun.id, { payment_id: "", status: "failed", failure_code: code }, begun);
    return "failed";
  }
}

/** collection.succeeded / collection.failed for a renewal's charge. False when it is not one. */
export async function handleRenewalCollection(data: BachsCollectionData, succeeded: boolean, admin: Admin): Promise<boolean> {
  if (data.metadata?.purchase_type !== RENEWAL_PURCHASE || !data.metadata.renewal_id) return false;
  const { data: row, error } = await admin.from("tensor_renewal_charges").select("id, amount_minor, currency, provider_payment_id").eq("id", data.metadata.renewal_id).maybeSingle();
  if (error || !row) throw new Error("Tensor renewal not found.");
  const ask = { amount_minor: Number(row.amount_minor), currency: row.currency as string };
  if (!succeeded) {
    await settle(admin, row.id as string, { payment_id: data.charge_id ?? "", status: "failed", failure_code: data.failure_code }, ask);
    return true;
  }
  // As with every payment, only what Bachs itself says when asked grants anything.
  if (!data.charge_id) throw new Error("Bachs renewal is missing a charge ID");
  const charge = await getCharge(data.charge_id);
  if (paymentOutcome(charge?.status) !== "paid") throw new Error("Bachs renewal charge did not verify");
  await settle(admin, row.id as string, { payment_id: (row.provider_payment_id as string | null) ?? charge.charge_id, status: "succeeded", amount: charge.amount, currency: charge.currency }, ask);
  return true;
}

// ── The hourly job ───────────────────────────────────────────────────────

type Account = { id: string; user_id: string; plan_code: string; entitlement_ends_at: string; team_plan_id: string | null };

export function payUrl(planCode: string): string {
  return `https://www.tensorade.app/billing?plan=${encodeURIComponent(planCode)}`;
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "Africa/Lagos" });

async function planNamed(admin: Admin, code: string) {
  const { data } = await admin.from("basecode_plans").select("code, name, price_ngn_minor, price_usd_minor").eq("code", code).maybeSingle();
  return data as (Priced & { code: string; name: string }) | null;
}

/** The card did not pay: said once for each month's end, with another way to. */
async function tellFailed(admin: Admin, accountId: string): Promise<void> {
  try {
    const { data } = await admin.from("basecode_billing_accounts").select("id, user_id, plan_code, entitlement_ends_at").eq("id", accountId).maybeSingle();
    const account = data as Account | null;
    if (!account) return;
    const { count } = await admin.from("tensor_renewal_charges").select("id", { count: "exact", head: true })
      .eq("account_id", accountId).eq("for_end", account.entitlement_ends_at).eq("status", "failed");
    if ((count ?? 0) !== 1) return;
    const plan = await planNamed(admin, account.plan_code);
    await sendTensorBillingEmail(account.user_id, {
      title: `Your Tensor ${plan?.name ?? ""} plan didn't renew`.replace("  ", " "),
      body: `Your card didn't go through, and nothing was charged. Your plan runs until ${day(account.entitlement_ends_at)}. You can pay for the next month another way: card, transfer or OPay.`,
      button: { label: "Pay for another month", url: payUrl(account.plan_code) },
    });
  } catch (error) {
    console.error("[Tensor Renewals] Saying a renewal failed did not work", error instanceof Error ? error.message : error);
  }
}

/** Charges nobody has settled: ask Bachs, and give up on one it knows nothing of after a day. */
async function settleWaiting(admin: Admin, now: number): Promise<void> {
  const { data } = await admin.from("tensor_renewal_charges").select("id, amount_minor, currency, provider_payment_id, created_at")
    .eq("status", "processing").lt("created_at", new Date(now - 10 * 60_000).toISOString()).limit(100);
  for (const row of (data ?? []) as Array<{ id: string; amount_minor: number; currency: string; provider_payment_id: string | null; created_at: string }>) {
    try {
      const ask = { amount_minor: Number(row.amount_minor), currency: row.currency };
      if (row.provider_payment_id) await settle(admin, row.id, await getPayment(row.provider_payment_id), ask);
      // Never tried again: it may have been paid, and the webhook still counts it if it was.
      else if (now - Date.parse(row.created_at) > DAY_MS) await settle(admin, row.id, { payment_id: "", status: "failed", failure_code: "unknown_outcome" }, ask);
    } catch (error) {
      console.error("[Tensor Renewals] Settling a charge failed", { renewal: row.id, message: error instanceof Error ? error.message : error });
    }
  }
}

/**
 * Every hour: tells whoever renews by itself three days before, and renews whoever is due.
 * Answers with the accounts that are taken care of, which need no reminder to pay.
 */
export async function runRenewals(admin: Admin, now = Date.now()): Promise<{ renewed: number; failed: number; handled: Set<string> }> {
  const result = { renewed: 0, failed: 0, handled: new Set<string>() };
  await settleWaiting(admin, now);
  const { data: rows, error } = await admin.from("tensor_renewals").select(ROW).eq("auto_renew", true).limit(10_000);
  if (error || !rows?.length) return result;
  const ids = (rows as RenewalRow[]).map((row) => row.account_id);
  const accounts: Account[] = [];
  const subscribed = new Set<string>();
  for (let at = 0; at < ids.length; at += 200) {
    const some = ids.slice(at, at + 200);
    const [{ data: due, error: dueError }, { data: running, error: runningError }] = await Promise.all([
      admin.from("basecode_billing_accounts").select("id, user_id, plan_code, entitlement_ends_at, team_plan_id").in("id", some)
        .eq("status", "active").neq("plan_code", "free")
        .gte("entitlement_ends_at", new Date(now - BALANCE_AFTER_MS).toISOString())
        .lte("entitlement_ends_at", new Date(now + NOTICE_DAYS * DAY_MS).toISOString()),
      admin.from("basecode_subscriptions").select("account_id").in("account_id", some).in("status", ["active", "trialing", "past_due"]),
    ]);
    if (dueError || runningError) throw new Error("Could not read the plans due to renew.");
    accounts.push(...((due ?? []) as Account[]));
    for (const row of running ?? []) subscribed.add(row.account_id as string);
  }

  for (const account of accounts) {
    // Renewed elsewhere: by a store's subscription, or by their team.
    if (subscribed.has(account.id) || account.team_plan_id) continue;
    try {
      const plan = await planNamed(admin, account.plan_code);
      if (!plan) continue;
      const endsAt = account.entitlement_ends_at;
      const left = Date.parse(endsAt) - now;
      const { row, by } = await readRenewal(admin, account.id, plan, endsAt);
      if (!by || (by.by === "card" && left < -CARD_AFTER_MS)) continue;
      result.handled.add(account.id);

      const told = row?.noticed_for && Date.parse(row.noticed_for) === Date.parse(endsAt);
      if (!told && (left > 0 || by.by === "card")) {
        const sent = await sendTensorBillingEmail(account.user_id, {
          title: left > 0 ? `Your Tensor ${plan.name} plan renews on ${day(endsAt)}` : `Your Tensor ${plan.name} plan renews tomorrow`,
          body: by.by === "balance"
            ? `${moneyText(by.priceMinor, by.currency)} will come from your Tensor balance. There is nothing you need to do.`
            : `We'll charge ${moneyText(by.priceMinor, by.currency)}, plus the card fee, to your card${by.last4 ? ` ending ${by.last4}` : ""}. There is nothing you need to do. You can turn this off in Billing before then.`,
          button: { label: "Open Billing", url: "https://www.tensorade.app/billing" },
        });
        // Unsent, it is said again next hour; a card is not charged until it has been.
        if (sent) {
          await admin.from("tensor_renewals").update({ noticed_for: endsAt, noticed_at: new Date(now).toISOString() }).eq("account_id", account.id);
        }
      }
      if (left > DAY_MS) continue;
      if (by.by === "balance") {
        if (await renewFromBalance(admin, account.id, endsAt)) result.renewed++;
      } else {
        const outcome = await chargeCard(admin, account.id, endsAt);
        if (outcome === "paid") result.renewed++;
        if (outcome === "failed") result.failed++;
      }
    } catch (error) {
      console.error("[Tensor Renewals] Renewing an account failed", { account: account.id, message: error instanceof Error ? error.message : error });
    }
  }
  return result;
}

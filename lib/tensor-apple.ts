/**
 * Apple In-App Purchase for Tensor: the iPhone app's plans (auto-renewable subscriptions) and
 * credits (consumables), paid through the App Store.
 *
 * The app sends each signed transaction (StoreKit 2's JWS) to /api/tensor/billing/apple, and Apple
 * sends App Store Server Notifications V2 to /api/tensor/billing/apple/notifications for renewals,
 * cancellations and refunds. Both are verified against Apple's root certificate here and applied
 * to the same tables Bachs payments go to, with provider 'apple'
 * (database/brimble/9600_tensor_apple_iap.sql). Applying the same transaction twice changes nothing.
 *
 * The app sets appAccountToken to the Cencori user's id on every purchase, which is how a
 * transaction, and every notification about it, finds its account.
 */
import "server-only";
import {
  Environment,
  SignedDataVerifier,
  Type,
  VerificationException,
  VerificationStatus,
  type JWSRenewalInfoDecodedPayload,
  type JWSTransactionDecodedPayload,
  type ResponseBodyV2DecodedPayload,
} from "@apple/app-store-server-library";
import type { createAdminClient } from "@/lib/supabaseAdmin";
import {
  effectiveTensorPlan,
  getTensorPlan,
  type TensorBillingAccount,
  type TensorPaidPlanCode,
} from "@/lib/tensor-billing";
import { notePool, refillCreditMicrousd } from "@/lib/tensor-refills";

type Admin = ReturnType<typeof createAdminClient>;

/** Apple Root CA - G3 (apple.com/certificateauthority, SHA-256 63:34:3A:BF:…:3E:91:79), which signs every App Store JWS chain. */
const APPLE_ROOT_CA_G3 =
  "MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwSQXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcNMTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBSb290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9yaXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtfTjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySrMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gAMGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM6BgD56KyKA==";

/** The Tensor iPhone app (App Store Connect app 6843354787). */
const BUNDLE_ID = process.env.APPLE_IAP_BUNDLE_ID || "com.cencori.tensor";
const APP_APPLE_ID = Number(process.env.APPLE_IAP_APP_APPLE_ID || 6843354787);

/**
 * The App Store products, as created in App Store Connect. Product ids can never be reused, so
 * these are permanent; the mobile app lists the same ones (tensor-mobile src/lib/iap.ts).
 */
export const APPLE_PLAN_PRODUCTS: Record<string, TensorPaidPlanCode> = {
  "com.cencori.tensor.plan.starter": "starter",
  "com.cencori.tensor.plan.builder": "builder",
  "com.cencori.tensor.plan.pro": "pro",
  "com.cencori.tensor.plan.max": "max",
  "com.cencori.tensor.plan.ultra": "ultra",
};
/** Credit packs: what each adds, in US cents, whatever the storefront charged in its own currency. */
export const APPLE_CREDIT_PRODUCTS: Record<string, number> = {
  "com.cencori.tensor.credits.5": 500,
  "com.cencori.tensor.credits.10": 1_000,
  "com.cencori.tensor.credits.25": 2_500,
  "com.cencori.tensor.credits.50": 5_000,
};

export type AppleProduct = { kind: "plan"; plan: TensorPaidPlanCode } | { kind: "credits"; amountMinor: number };

export function appleProduct(productId: string | undefined): AppleProduct | null {
  if (!productId) return null;
  const plan = APPLE_PLAN_PRODUCTS[productId];
  if (plan) return { kind: "plan", plan };
  const amountMinor = APPLE_CREDIT_PRODUCTS[productId];
  if (amountMinor) return { kind: "credits", amountMinor };
  return null;
}

/** Whether a transaction was bought by this user: its appAccountToken is their id (UUIDs, any case). */
export function appleTokenMatches(appAccountToken: string | undefined | null, userId: string): boolean {
  return Boolean(appAccountToken) && appAccountToken!.toLowerCase() === userId.toLowerCase();
}

/**
 * What a subscription transaction means for the account now:
 * - "revoke": refunded or taken back, so the month it paid for ends now;
 * - "apply": the period it paid for is still running;
 * - "ignore": replaced by an upgrade, or a period already over.
 */
export function appleSubscriptionAction(
  tx: Pick<JWSTransactionDecodedPayload, "revocationDate" | "isUpgraded" | "expiresDate" | "purchaseDate">,
  now = Date.now(),
): "revoke" | "apply" | "ignore" {
  if (tx.revocationDate) return "revoke";
  if (tx.isUpgraded) return "ignore";
  if (!tx.expiresDate || !tx.purchaseDate || tx.expiresDate <= now) return "ignore";
  return "apply";
}

/** The plan's checks for Apple's chain, one per environment, built when first needed. */
const verifiers = new Map<Environment, SignedDataVerifier>();
function verifierFor(environment: Environment): SignedDataVerifier {
  let verifier = verifiers.get(environment);
  if (!verifier) {
    verifier = new SignedDataVerifier(
      [Buffer.from(APPLE_ROOT_CA_G3, "base64")],
      true,
      environment,
      BUNDLE_ID,
      environment === Environment.PRODUCTION ? APP_APPLE_ID : undefined,
    );
    verifiers.set(environment, verifier);
  }
  return verifier;
}

/**
 * Verifies with the production checks, then the sandbox's: TestFlight and App Review buy in the
 * sandbox, from the same release build. Anything that fails both is not Apple's.
 */
async function verifyEitherEnvironment<T>(
  verify: (verifier: SignedDataVerifier) => Promise<T>,
): Promise<{ value: T; environment: Environment }> {
  try {
    return { value: await verify(verifierFor(Environment.PRODUCTION)), environment: Environment.PRODUCTION };
  } catch (error) {
    if (!(error instanceof VerificationException) || error.status !== VerificationStatus.INVALID_ENVIRONMENT) throw error;
  }
  return { value: await verify(verifierFor(Environment.SANDBOX)), environment: Environment.SANDBOX };
}

export class AppleVerificationError extends Error {
  /** Worth sending again later: Apple's certificate status could not be checked just now. */
  readonly retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.retryable = retryable;
  }
}

function asVerificationError(error: unknown): AppleVerificationError {
  if (error instanceof VerificationException) {
    return new AppleVerificationError(
      `Apple's signature did not verify (${VerificationStatus[error.status]}).`,
      error.status === VerificationStatus.RETRYABLE_VERIFICATION_FAILURE,
    );
  }
  return new AppleVerificationError(error instanceof Error ? error.message : "Apple's signature did not verify.", false);
}

export async function verifyAppleTransaction(signed: string): Promise<JWSTransactionDecodedPayload> {
  try {
    return (await verifyEitherEnvironment((v) => v.verifyAndDecodeTransaction(signed))).value;
  } catch (error) {
    throw asVerificationError(error);
  }
}

export async function verifyAppleNotification(signedPayload: string): Promise<{
  notification: ResponseBodyV2DecodedPayload;
  transaction: JWSTransactionDecodedPayload | null;
  renewal: JWSRenewalInfoDecodedPayload | null;
}> {
  try {
    const { value: notification, environment } = await verifyEitherEnvironment((v) =>
      v.verifyAndDecodeNotification(signedPayload),
    );
    const verifier = verifierFor(environment);
    const transaction = notification.data?.signedTransactionInfo
      ? await verifier.verifyAndDecodeTransaction(notification.data.signedTransactionInfo)
      : null;
    const renewal = notification.data?.signedRenewalInfo
      ? await verifier.verifyAndDecodeRenewalInfo(notification.data.signedRenewalInfo)
      : null;
    return { notification, transaction, renewal };
  } catch (error) {
    throw asVerificationError(error);
  }
}

const ACCOUNT_COLUMNS = "id, user_id, organization_id, plan_code, status, entitlement_starts_at, entitlement_ends_at, created_at";

/** The account a transaction belongs to: by its appAccountToken, else by the subscription or top-up it continues. */
export async function findAppleAccount(
  admin: Admin,
  tx: Pick<JWSTransactionDecodedPayload, "appAccountToken" | "originalTransactionId" | "transactionId">,
): Promise<TensorBillingAccount | null> {
  if (tx.appAccountToken) {
    const { data } = await admin
      .from("basecode_billing_accounts")
      .select(ACCOUNT_COLUMNS)
      .eq("user_id", tx.appAccountToken.toLowerCase())
      .maybeSingle();
    if (data) return data as TensorBillingAccount;
  }
  let accountId: string | null = null;
  if (tx.originalTransactionId) {
    const { data } = await admin
      .from("basecode_subscriptions")
      .select("account_id")
      .eq("provider", "apple")
      .eq("provider_subscription_id", tx.originalTransactionId)
      .maybeSingle();
    accountId = (data?.account_id as string | undefined) ?? null;
  }
  if (!accountId && tx.transactionId) {
    const { data } = await admin
      .from("tensor_refills")
      .select("account_id")
      .eq("reference", `apple-${tx.transactionId}`)
      .maybeSingle();
    accountId = (data?.account_id as string | undefined) ?? null;
  }
  if (!accountId) return null;
  const { data } = await admin.from("basecode_billing_accounts").select(ACCOUNT_COLUMNS).eq("id", accountId).maybeSingle();
  return (data as TensorBillingAccount | null) ?? null;
}

export type AppleApplyResult =
  | { kind: "plan"; outcome: "applied" | "stale" | "revoked" | "ignored"; plan: TensorPaidPlanCode }
  | { kind: "credits"; outcome: "applied" | "already" | "revoked"; amountMinor: number }
  | { kind: "unknown"; outcome: "ignored" };

/** Applies one verified transaction to its account. Thrown errors are worth retrying. */
export async function applyAppleTransaction(
  admin: Admin,
  account: TensorBillingAccount,
  tx: JWSTransactionDecodedPayload,
): Promise<AppleApplyResult> {
  const product = appleProduct(tx.productId);
  if (!product || !tx.transactionId) {
    console.warn("[Tensor Apple] Transaction for an unknown product", tx.productId);
    return { kind: "unknown", outcome: "ignored" };
  }
  const payload = {
    environment: tx.environment,
    productId: tx.productId,
    transactionId: tx.transactionId,
    originalTransactionId: tx.originalTransactionId,
    price: tx.price,
    currency: tx.currency,
    storefront: tx.storefront,
    purchaseDate: tx.purchaseDate,
    expiresDate: tx.expiresDate,
    type: tx.type,
  };

  if (product.kind === "plan") {
    if (tx.type && tx.type !== Type.AUTO_RENEWABLE_SUBSCRIPTION) return { kind: "unknown", outcome: "ignored" };
    const action = appleSubscriptionAction(tx);
    if (action === "revoke") {
      await revokeAppleSubscription(admin, account.id, tx);
      return { kind: "plan", outcome: "revoked", plan: product.plan };
    }
    if (action === "ignore") return { kind: "plan", outcome: "ignored", plan: product.plan };
    const { data, error } = await admin.rpc("tensor_apply_apple_period", {
      p_account_id: account.id,
      p_plan_code: product.plan,
      p_original_transaction_id: tx.originalTransactionId ?? tx.transactionId,
      p_transaction_id: tx.transactionId,
      p_period_start: new Date(tx.purchaseDate!).toISOString(),
      p_period_end: new Date(tx.expiresDate!).toISOString(),
      p_payload: payload,
    });
    if (error) throw new Error(`Could not apply the App Store subscription: ${error.message}`);
    const stale = (data as { stale?: boolean } | null)?.stale === true;
    return { kind: "plan", outcome: stale ? "stale" : "applied", plan: product.plan };
  }

  // Credits.
  const reference = `apple-${tx.transactionId}`;
  const { data: existing, error: readError } = await admin
    .from("tensor_refills")
    .select("id, status")
    .eq("reference", reference)
    .maybeSingle();
  if (readError) throw new Error(`Could not read the App Store top-up: ${readError.message}`);

  if (tx.revocationDate) {
    if (existing && existing.status !== "refunded") {
      const { error } = await admin.from("tensor_refills").update({ status: "refunded" }).eq("id", existing.id);
      if (error) throw new Error(`Could not record the App Store refund: ${error.message}`);
    }
    return { kind: "credits", outcome: "revoked", amountMinor: product.amountMinor };
  }
  if (existing && existing.status !== "pending") {
    return { kind: "credits", outcome: "already", amountMinor: product.amountMinor };
  }

  // Priced at the account's plan's top-up rate, as any other top-up; a pack bought on the trial
  // (the app offers none there, but a purchase can land after the plan ends) at Starter's.
  const current = effectiveTensorPlan(account);
  const plan = await getTensorPlan(admin, current === "free" || current === "enterprise" ? "starter" : current);
  const credit = refillCreditMicrousd(plan, product.amountMinor, "USD");
  if (!credit) throw new Error("No top-up rate for this App Store purchase.");

  let refillId = existing?.id as string | undefined;
  if (!refillId) {
    const { data: inserted, error: insertError } = await admin
      .from("tensor_refills")
      .upsert(
        {
          account_id: account.id,
          plan_code: plan.code,
          provider: "apple",
          reference,
          expected_amount_minor: product.amountMinor,
          currency: "USD",
          credit_microusd: credit,
          // Paid already; the column is required for checkouts that may never be.
          expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
        },
        { onConflict: "reference", ignoreDuplicates: true },
      )
      .select("id")
      .maybeSingle();
    if (insertError) throw new Error(`Could not record the App Store top-up: ${insertError.message}`);
    refillId = inserted?.id as string | undefined;
    if (!refillId) {
      const { data: raced } = await admin.from("tensor_refills").select("id").eq("reference", reference).single();
      refillId = raced?.id as string | undefined;
    }
    if (!refillId) throw new Error("The App Store top-up could not be found after recording it.");
  }

  const { data: applied, error } = await admin.rpc("tensor_apply_refill", {
    p_refill_id: refillId,
    p_transaction_id: tx.transactionId,
    p_amount_minor: product.amountMinor,
    p_currency: "USD",
    p_credit_microusd: credit,
  });
  if (error) throw new Error(`Could not apply the App Store top-up: ${error.message}`);
  const didApply = (applied as { applied?: boolean } | null)?.applied === true;
  if (didApply) await notePool(admin, account.id, refillId);
  return { kind: "credits", outcome: didApply ? "applied" : "already", amountMinor: product.amountMinor };
}

/** A refunded or revoked App Store subscription: its plan ends now, and its payment is marked refunded. */
async function revokeAppleSubscription(admin: Admin, accountId: string, tx: JWSTransactionDecodedPayload) {
  const original = tx.originalTransactionId ?? tx.transactionId!;
  const { data: subscription } = await admin
    .from("basecode_subscriptions")
    .select("id")
    .eq("account_id", accountId)
    .eq("provider", "apple")
    .eq("provider_subscription_id", original)
    .maybeSingle();
  await admin
    .from("basecode_payments")
    .update({ status: "refunded" })
    .eq("provider", "apple")
    .eq("provider_transaction_id", tx.transactionId!);
  // Only the subscription the account is on now; one it has since replaced ended already.
  if (!subscription) return;
  const now = new Date().toISOString();
  const { error: subscriptionError } = await admin
    .from("basecode_subscriptions")
    .update({ status: "canceled", canceled_at: now, cancel_at_period_end: false, current_period_end: now, updated_at: now })
    .eq("id", subscription.id);
  if (subscriptionError) throw new Error(`Could not end the App Store subscription: ${subscriptionError.message}`);
  const { error: accountError } = await admin
    .from("basecode_billing_accounts")
    .update({ entitlement_ends_at: now })
    .eq("id", accountId)
    .gt("entitlement_ends_at", now);
  if (accountError) throw new Error(`Could not end the App Store plan: ${accountError.message}`);
}

/**
 * What a notification says about the subscription itself, beyond its transaction: whether it will
 * renew, and whether a renewal has failed or it has ended. Its transaction is applied separately.
 */
export async function noteAppleSubscriptionStatus(
  admin: Admin,
  accountId: string,
  notification: Pick<ResponseBodyV2DecodedPayload, "notificationType" | "subtype">,
  originalTransactionId: string,
  renewal: JWSRenewalInfoDecodedPayload | null,
): Promise<void> {
  const change: Record<string, unknown> = {};
  switch (notification.notificationType) {
    case "DID_CHANGE_RENEWAL_STATUS":
      change.cancel_at_period_end = notification.subtype === "AUTO_RENEW_DISABLED" || renewal?.autoRenewStatus === 0;
      break;
    case "DID_FAIL_TO_RENEW":
      // The plan lapses at the end of the period already paid; if Apple's retry succeeds, the
      // DID_RENEW that follows applies the new period. (Billing grace period is off in App Store
      // Connect, so no notification extends a period that was not paid for.)
      change.status = "past_due";
      break;
    case "EXPIRED":
    case "GRACE_PERIOD_EXPIRED":
      change.status = "canceled";
      change.canceled_at = new Date().toISOString();
      break;
    default:
      return;
  }
  change.updated_at = new Date().toISOString();
  const { error } = await admin
    .from("basecode_subscriptions")
    .update(change)
    .eq("account_id", accountId)
    .eq("provider", "apple")
    .eq("provider_subscription_id", originalTransactionId);
  if (error) throw new Error(`Could not record the App Store subscription's status: ${error.message}`);
}

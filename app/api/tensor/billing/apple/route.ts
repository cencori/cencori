import { NextRequest, NextResponse } from "next/server";
import {
  AppleVerificationError,
  applyAppleTransaction,
  appleTokenMatches,
  verifyAppleTransaction,
} from "@/lib/tensor-apple";
import { authenticateTensorBillingRequest, getOrCreateTensorBillingAccount } from "@/lib/tensor-billing";
import { noStoreHeaders } from "@/lib/tensor-auth";

/**
 * An App Store purchase from the iPhone app: its StoreKit 2 signed transaction, verified against
 * Apple's certificates and applied to the signed-in account (lib/tensor-apple.ts).
 *
 * Body: { transaction: "<JWS>" }. The app finishes the transaction with StoreKit only once this
 * has answered 200, so a purchase that never got here is sent again on the next launch; sending
 * one twice changes nothing. A purchase made by a different Cencori account (its appAccountToken
 * is someone else's id) is refused with 403.
 */
/**
 * The appAccountToken the app puts on every App Store purchase: the signed-in user's id, which
 * is how a transaction and Apple's notifications about it find this account.
 */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) {
    return NextResponse.json({ error: "Your Cencori session is invalid." }, { headers: noStoreHeaders(), status: 401 });
  }
  return NextResponse.json({ appAccountToken: session.user.id.toLowerCase() }, { headers: noStoreHeaders() });
}

export async function POST(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) {
    return NextResponse.json({ error: "Your Cencori session is invalid." }, { headers: noStoreHeaders(), status: 401 });
  }
  const body = (await request.json().catch(() => null)) as { transaction?: unknown } | null;
  const signed = typeof body?.transaction === "string" ? body.transaction.trim() : "";
  if (!signed || signed.length > 20_000 || signed.split(".").length !== 3) {
    return NextResponse.json({ error: "Send the App Store transaction." }, { headers: noStoreHeaders(), status: 400 });
  }

  let tx;
  try {
    tx = await verifyAppleTransaction(signed);
  } catch (error) {
    const retryable = error instanceof AppleVerificationError && error.retryable;
    console.error("[Tensor Apple] Transaction did not verify", error);
    return NextResponse.json(
      { error: retryable ? "The App Store could not be reached. Try again shortly." : "This purchase could not be verified with the App Store." },
      { headers: noStoreHeaders(), status: retryable ? 503 : 422 },
    );
  }

  if (!appleTokenMatches(tx.appAccountToken, session.user.id)) {
    console.warn("[Tensor Apple] Transaction belongs to another account", { transactionId: tx.transactionId });
    return NextResponse.json(
      { error: "This purchase was made from a different Tensor account." },
      { headers: noStoreHeaders(), status: 403 },
    );
  }

  try {
    const account = await getOrCreateTensorBillingAccount(session.admin, session.user.id);
    const result = await applyAppleTransaction(session.admin, account, tx);
    return NextResponse.json({ ok: true, ...result, transactionId: tx.transactionId }, { headers: noStoreHeaders() });
  } catch (error) {
    console.error("[Tensor Apple] Applying the purchase failed", error);
    return NextResponse.json(
      { error: "Your purchase went through, but Tensor could not record it yet. It will be retried." },
      { headers: noStoreHeaders(), status: 503 },
    );
  }
}

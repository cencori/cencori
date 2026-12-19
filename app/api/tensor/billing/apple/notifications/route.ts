import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabaseAdmin";
import {
  AppleVerificationError,
  applyAppleTransaction,
  findAppleAccount,
  noteAppleSubscriptionStatus,
  verifyAppleNotification,
} from "@/lib/tensor-apple";

/**
 * App Store Server Notifications V2 for the Tensor iPhone app: renewals, auto-renew being turned
 * off or on, failed renewals, expiry, refunds and revocations. Set as both the production and the
 * sandbox URL in App Store Connect (App Information → App Store Server Notifications).
 *
 * Body: { signedPayload: "<JWS>" }, signed by Apple and verified here. Anything but a 200 makes
 * Apple send it again (after 1, 12, 24, 48 and 72 hours), so only a failure worth retrying
 * answers otherwise; applying a notification twice changes nothing.
 */
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { signedPayload?: unknown } | null;
  const signedPayload = typeof body?.signedPayload === "string" ? body.signedPayload : "";
  if (!signedPayload) return NextResponse.json({ error: "No signedPayload." }, { status: 400 });

  let decoded;
  try {
    decoded = await verifyAppleNotification(signedPayload);
  } catch (error) {
    const retryable = error instanceof AppleVerificationError && error.retryable;
    console.error("[Tensor Apple] Notification did not verify", error);
    return NextResponse.json({ error: "Not verified." }, { status: retryable ? 503 : 401 });
  }

  const { notification, transaction, renewal } = decoded;
  const type = notification.notificationType;
  if (type === "TEST" || !transaction) {
    console.log("[Tensor Apple] Notification", type, notification.subtype ?? "", "(nothing to apply)");
    return NextResponse.json({ ok: true });
  }

  try {
    const admin = createAdminClient();
    const account = await findAppleAccount(admin, transaction);
    if (!account) {
      // Bought from an account Cencori does not know (or before it reported the purchase): the
      // app reports it on its next launch, which applies it then.
      console.warn("[Tensor Apple] No account for notification", type, transaction.originalTransactionId);
      return NextResponse.json({ ok: true, ignored: "account" });
    }
    const result = await applyAppleTransaction(admin, account, transaction);
    const original = transaction.originalTransactionId ?? renewal?.originalTransactionId;
    if (original) await noteAppleSubscriptionStatus(admin, account.id, notification, original, renewal);
    console.log("[Tensor Apple] Notification", type, notification.subtype ?? "", result);
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[Tensor Apple] Applying notification failed", type, error);
    return NextResponse.json({ error: "Not applied." }, { status: 500 });
  }
}

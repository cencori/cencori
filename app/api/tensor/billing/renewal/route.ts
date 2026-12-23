import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest, getOrCreateTensorBillingAccount } from "@/lib/tensor-billing";
import { forgetCard, setAutoRenew } from "@/lib/tensor-renewals";

const say = (error: string, status: number) => NextResponse.json({ error }, { headers: noStoreHeaders(), status });

/** Turns renewing by itself on or off: { on: boolean }. Off keeps the card and the balance. */
export async function PATCH(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return say("Your Cencori session is invalid.", 401);
  const body = (await request.json().catch(() => null)) as { on?: unknown } | null;
  if (typeof body?.on !== "boolean") return say("Say whether the plan should renew by itself.", 400);
  try {
    const account = await getOrCreateTensorBillingAccount(session.admin, session.user.id);
    await setAutoRenew(session.admin, account.id, body.on);
    return NextResponse.json({ on: body.on }, { headers: noStoreHeaders() });
  } catch (error) {
    console.error("[Tensor Billing] Changing renewal failed", error);
    return say("That could not be saved just now. Try again in a moment.", 503);
  }
}

/** Forgets the saved card. */
export async function DELETE(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return say("Your Cencori session is invalid.", 401);
  try {
    const account = await getOrCreateTensorBillingAccount(session.admin, session.user.id);
    await forgetCard(session.admin, account.id);
    return NextResponse.json({ removed: true }, { headers: noStoreHeaders() });
  } catch (error) {
    console.error("[Tensor Billing] Removing a card failed", error);
    return say("Your card could not be removed just now. Turn off renewing and it won't be charged.", 502);
  }
}

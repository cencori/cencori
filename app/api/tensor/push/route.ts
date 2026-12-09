import { NextRequest, NextResponse } from "next/server";
import { isExpoPushToken } from "@/lib/studio/push";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { removePushToken, savePushToken } from "@/lib/tensor-push";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

async function tokenOf(request: NextRequest): Promise<{ token: string; platform: string | null } | null> {
  const body = (await request.json().catch(() => null)) as { token?: unknown; platform?: unknown } | null;
  if (!isExpoPushToken(body?.token)) return null;
  return { token: body.token, platform: typeof body.platform === "string" ? body.platform : null };
}

/** Keeps this phone's push token: `{ token, platform? }`. */
export async function POST(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const asked = await tokenOf(request);
  if (!asked) return json({ error: "That is not a push token." }, 400);
  try {
    await savePushToken(session.admin, session.user.id, asked.token, asked.platform);
    return json({ saved: true });
  } catch (error) {
    console.error("[Tensor Push] Saving a token failed", error);
    return json({ error: "Tensor could not turn notifications on just now." }, 503);
  }
}

/** Forgets this phone (signed out, or notifications turned off): `{ token }`. */
export async function DELETE(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const asked = await tokenOf(request);
  if (!asked) return json({ error: "That is not a push token." }, 400);
  try {
    await removePushToken(session.admin, session.user.id, asked.token);
    return json({ removed: true });
  } catch (error) {
    console.error("[Tensor Push] Removing a token failed", error);
    return json({ error: "Tensor could not turn notifications off just now." }, 503);
  }
}

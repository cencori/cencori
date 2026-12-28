import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { isUuid } from "@/lib/tensor-chats";
import { authenticateTensorDataRequest } from "@/lib/tensor-data";
import { forgetMac, hearFromMac, readMac } from "@/lib/tensor-mac-work";

type Context = { params: Promise<{ macId: string }> };

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStoreHeaders() });

/** The desktop app, with working on this computer turned on: it is awake, and what is waiting for it? */
export async function PUT(request: NextRequest, context: Context) {
  const session = await authenticateTensorDataRequest(request.headers.get("authorization"));
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { macId } = await context.params;
  const said = readMac(await request.json().catch(() => null));
  if (!isUuid(macId) || !said) return json({ error: "That is not a computer." }, 400);
  try {
    const heard = await hearFromMac(session.admin, session.user.id, macId, said);
    return heard ? json(heard) : json({ error: "That computer is another account's." }, 409);
  } catch (error) {
    console.error("[Tensor Mac] Hearing from a computer failed", error);
    return json({ error: "Tensor could not be reached." }, 503);
  }
}

/** Turned off there. */
export async function DELETE(request: NextRequest, context: Context) {
  const session = await authenticateTensorDataRequest(request.headers.get("authorization"));
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { macId } = await context.params;
  if (!isUuid(macId)) return json({ error: "That is not a computer." }, 400);
  try {
    await forgetMac(session.admin, session.user.id, macId);
    return json({ off: true });
  } catch (error) {
    console.error("[Tensor Mac] Turning a computer off failed", error);
    return json({ error: "Tensor could not be reached." }, 503);
  }
}

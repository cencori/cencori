import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorDataRequest } from "@/lib/tensor-data";
import { signLiveTicket } from "@/lib/tensor-live";

/** A one-minute ticket to open the live stream with (../route.ts), for a browser that cannot send the session itself. */
export async function POST(request: NextRequest) {
  const session = await authenticateTensorDataRequest(request.headers.get("authorization"));
  if (!session) return NextResponse.json({ error: "Your Cencori session is invalid." }, { status: 401, headers: noStoreHeaders() });
  const ticket = signLiveTicket(session.user.id);
  if (!ticket) return NextResponse.json({ error: "Live updates are not set up here." }, { status: 503, headers: noStoreHeaders() });
  return NextResponse.json({ ticket }, { headers: noStoreHeaders() });
}

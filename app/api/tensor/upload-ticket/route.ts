import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorDataRequest } from "@/lib/tensor-data";
import { signTicket } from "@/lib/tensor-live";

/**
 * A five-minute ticket to send files to a bot's conversation with (../chats/[chatId]/files), for
 * a browser that cannot send the session itself. It sends files and nothing else.
 */
export async function POST(request: NextRequest) {
  const session = await authenticateTensorDataRequest(request.headers.get("authorization"));
  if (!session) return NextResponse.json({ error: "Your Cencori session is invalid." }, { status: 401, headers: noStoreHeaders() });
  const ticket = signTicket(session.user.id, "tensor-upload-ticket", 300);
  if (!ticket) return NextResponse.json({ error: "Sending files is not set up here." }, { status: 503, headers: noStoreHeaders() });
  return NextResponse.json({ ticket }, { headers: noStoreHeaders() });
}

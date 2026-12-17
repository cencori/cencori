import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";

/**
 * Tensor 2.0's one chat (lib/tensor-one-chat.ts): whether this account has it, and which chat it
 * is, made the first time it is asked for. Other accounts get { oneChat: false } and keep their
 * new-chat page.
 */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return NextResponse.json({ error: "Your Cencori session is invalid." }, { headers: noStoreHeaders(), status: 401 });
  const { homeChat, oneChatFor } = await import("@/lib/tensor-one-chat");
  if (!(await oneChatFor(session.user.id).catch(() => false))) return NextResponse.json({ oneChat: false }, { headers: noStoreHeaders() });
  try {
    return NextResponse.json({ oneChat: true, chatId: await homeChat(session.admin, session.user.id) }, { headers: noStoreHeaders() });
  } catch (error) {
    console.error("[Tensor Home] Finding the one chat failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "Your chat could not be opened. Try again." }, { headers: noStoreHeaders(), status: 503 });
  }
}

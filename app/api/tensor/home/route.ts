import { waitUntil } from "@vercel/functions";
import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";

/**
 * Tensor 2.0's one chat (lib/tensor-one-chat.ts): whether this account has it, and which chat it
 * is, made the first time it is asked for, with Tensor's hello then written into it. Other accounts get { oneChat: false } and keep their
 * new-chat page.
 */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return NextResponse.json({ error: "Your Cencori session is invalid." }, { headers: noStoreHeaders(), status: 401 });
  const { homeChat, oneChatFor } = await import("@/lib/tensor-one-chat");
  if (!(await oneChatFor(session.user.id).catch(() => false))) return NextResponse.json({ oneChat: false }, { headers: noStoreHeaders() });
  try {
    const chatId = await homeChat(session.admin, session.user.id);
    waitUntil(
      import("@/lib/tensor-check-ins")
        .then(({ helloWaiting }) => helloWaiting(session.admin, session.user.id, chatId))
        .catch((error: unknown) => console.error("[Tensor Check-in] Hello failed", String(error))),
    );
    return NextResponse.json({ oneChat: true, chatId }, { headers: noStoreHeaders() });
  } catch (error) {
    console.error("[Tensor Home] Finding the one chat failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "Your chat could not be opened. Try again." }, { headers: noStoreHeaders(), status: 503 });
  }
}

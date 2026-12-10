import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { markChatRead } from "@/lib/tensor-chat-reads";
import { isUuid } from "@/lib/tensor-chats";
import { authenticateTensorDataRequest } from "@/lib/tensor-data";

type Context = { params: Promise<{ chatId: string }> };

/** They have read this conversation, up to now: its bot's messages are no longer unread. */
export async function POST(request: NextRequest, context: Context) {
  const session = await authenticateTensorDataRequest(request.headers.get("authorization"));
  if (!session) return NextResponse.json({ error: "Your Cencori session is invalid." }, { status: 401, headers: noStoreHeaders() });
  const { chatId } = await context.params;
  if (!isUuid(chatId)) return NextResponse.json({ error: "That chat does not exist." }, { status: 404, headers: noStoreHeaders() });
  try {
    const marked = await markChatRead(session.admin, session.user.id, chatId);
    return NextResponse.json(marked ? { read: true } : { error: "That chat does not exist." }, { status: marked ? 200 : 404, headers: noStoreHeaders() });
  } catch (error) {
    console.error("[Tensor Chats] Marking a chat read failed", error);
    return NextResponse.json({ error: "Tensor could not mark that read." }, { status: 503, headers: noStoreHeaders() });
  }
}

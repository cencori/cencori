import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { readPlainChat } from "@/lib/tensor-chats";
import { forgetSaid } from "@/lib/tensor-said-notes";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

type Context = { params: Promise<{ chatId: string; messageId: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Deletes one of the person's own messages from a plain chat (from its menu in the bubble). */
export async function DELETE(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { chatId, messageId } = await context.params;
  if (!UUID.test(chatId) || !UUID.test(messageId)) return json({ error: "That message was not found." }, 404);
  const chat = await readPlainChat(session.admin, session.user.id, chatId).catch(() => null);
  if (!chat) return json({ error: "That chat does not exist." }, 404);
  const forgetAudio = await forgetSaid(session.admin, session.user.id, { messageId });
  const { data, error } = await session.admin
    .from("tensor_chat_messages")
    .delete()
    .eq("id", messageId)
    .eq("chat_id", chat.id)
    .eq("role", "user")
    .select("id")
    .maybeSingle();
  if (error) {
    console.error("[Tensor Chats] Deleting a message failed", error);
    return json({ error: "Tensor could not delete that message." }, 503);
  }
  if (!data) return json({ error: "That message was not found." }, 404);
  await forgetAudio();
  return json({ deleted: true });
}

import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { listChannels, makeChannel } from "@/lib/tensor-chat-channels";

/*
 * Their channels (lib/tensor-chat-channels.ts). Opened, answered, renamed, given a role or a face, and
 * deleted as any chat is, at /api/tensor/chats/[chatId].
 */

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/** Most recently used first, with what was said last in each and how much is unread. */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  try {
    return json({ channels: await listChannels(session.admin, session.user.id) });
  } catch (error) {
    console.error("[Tensor Channels] Listing failed", error);
    return json({ error: "Tensor could not load your bots." }, 503);
  }
}

export async function POST(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const body = (await request.json().catch(() => null)) as { name?: unknown; icon?: unknown; role?: unknown; avatar?: unknown } | null;
  try {
    const made = await makeChannel(session.admin, session.user.id, { name: body?.name, icon: body?.icon, role: body?.role, avatar: body?.avatar });
    if (!made.ok) return json({ error: made.error }, 400);
    if (made.existed) return json({ error: `You already have a bot called ${made.channel.name}.`, channel: made.channel }, 409);
    return json({ channel: { ...made.channel, last: null, unread: 0 } }, 201);
  } catch (error) {
    console.error("[Tensor Channels] Making one failed", error);
    return json({ error: "Tensor could not make that bot." }, 503);
  }
}

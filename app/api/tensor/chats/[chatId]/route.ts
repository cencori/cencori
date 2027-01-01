import { NextRequest, NextResponse } from "next/server";
import { forgetSaid } from "@/lib/tensor-said-notes";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { normalizeTaskTitle } from "@/lib/tensor-cloud";
import { readTask } from "@/lib/tensor-cloud-tasks";
import {
  deletePlainChat,
  isUuid,
  plainChatJson,
  plainMessageJson,
  readPlainChat,
  readPlainMessages,
  readTraces,
  type TracePart,
  updatePlainChat,
} from "@/lib/tensor-chats";
import { isAnswering } from "@/lib/tensor-turns";

type Context = { params: Promise<{ chatId: string }> };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/** A plain chat and its messages, in order. */
export async function GET(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  try {
    const chat = await readPlainChat(session.admin, session.user.id, (await context.params).chatId);
    if (!chat) return json({ error: "That chat does not exist." }, 404);
    const [messages, traces] = await Promise.all([
      readPlainMessages(session.admin, chat.id),
      // Traces are extra: a chat still opens when they cannot be read.
      readTraces(session.admin, chat.id).catch(() => new Map<string, TracePart[]>()),
    ]);
    return json({
      chat: plainChatJson(chat),
      answering: isAnswering(chat.id),
      messages: messages.map((message) => ({ ...plainMessageJson(message), parts: traces.get(message.id) ?? null })),
    });
  } catch (error) {
    console.error("[Tensor Chats] Reading a chat failed", error);
    return json({ error: "Tensor could not load this chat." }, 503);
  }
}

/** Renames a plain chat, archives it or brings it back, or records the project it was turned into. */
export async function PATCH(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "That request is invalid." }, 400);
  }
  try {
    const chat = await readPlainChat(session.admin, session.user.id, (await context.params).chatId);
    if (!chat) return json({ error: "That chat does not exist." }, 404);
    // A channel (lib/tensor-chat-channels.ts): its name, role, face and icon, any of them. Given
    // a new name, the icon (for apps from before faces) is chosen again to go with it.
    if (chat.channel_icon && [body.title, body.icon, body.role, body.avatar].some((one) => one !== undefined)) {
      const [{ cleanChannelIcon, cleanChannelName, cleanChannelRole }, { cleanAvatar }, { iconFor }] = await Promise.all([import("@/lib/tensor-chat-channels"), import("@/lib/tensor-bots"), import("@/lib/tensor-channel-icon-pick")]);
      const title = body.title === undefined ? undefined : cleanChannelName(body.title);
      if (title === null) return json({ error: "A bot needs a name." }, 400);
      const role = body.role === undefined ? undefined : cleanChannelRole(body.role);
      if (body.role !== undefined && role === undefined) return json({ error: "A role is said in words." }, 400);
      const avatar = body.avatar === undefined ? undefined : cleanAvatar(body.avatar);
      if (body.avatar !== undefined && avatar === undefined) return json({ error: "That is not a face." }, 400);
      const icon = body.icon !== undefined ? cleanChannelIcon(body.icon) : title && title !== chat.title ? ((await iconFor(title)) ?? undefined) : undefined;
      if (icon === null) return json({ error: "A channel's icon is one emoji." }, 400);
      await updatePlainChat(session.admin, chat.id, { title, icon, role, avatar });
      return json({
        ok: true,
        title: title ?? chat.title,
        icon: icon ?? chat.channel_icon,
        role: role === undefined ? (chat.channel_role ?? null) : role,
        avatar: avatar === undefined ? (chat.channel_avatar ?? null) : avatar,
      });
    }
    if (body.title !== undefined) {
      const title = normalizeTaskTitle(body.title);
      if (!title) return json({ error: "A chat needs a name." }, 400);
      await updatePlainChat(session.admin, chat.id, { title });
      return json({ ok: true, title });
    }
    // The project this chat was turned into: one of this account's own.
    if (body.projectTaskId !== undefined) {
      const taskId = body.projectTaskId;
      if (!isUuid(taskId)) return json({ error: "That request is invalid." }, 400);
      const task = await readTask(session.admin, session.user.id, taskId);
      if (!task?.project_name) return json({ error: "That project does not exist." }, 404);
      await updatePlainChat(session.admin, chat.id, { projectTaskId: taskId });
      return json({ ok: true });
    }
    if (body.archived !== undefined) {
      if (typeof body.archived !== "boolean") return json({ error: "That request is invalid." }, 400);
      await updatePlainChat(session.admin, chat.id, { archived: body.archived });
      return json({ ok: true });
    }
    return json({ error: "That request is invalid." }, 400);
  } catch (error) {
    console.error("[Tensor Chats] Updating a chat failed", error);
    return json({ error: "Tensor could not update this chat." }, 503);
  }
}

/** Deletes a plain chat and its messages. */
export async function DELETE(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  try {
    const chat = await readPlainChat(session.admin, session.user.id, (await context.params).chatId);
    if (!chat) return json({ error: "That chat does not exist." }, 404);
    const forgetAudio = await forgetSaid(session.admin, session.user.id, { chatId: chat.id });
    await deletePlainChat(session.admin, chat.id);
    await forgetAudio();
    return json({ ok: true });
  } catch (error) {
    console.error("[Tensor Chats] Deleting a chat failed", error);
    return json({ error: "Tensor could not delete this chat." }, 503);
  }
}

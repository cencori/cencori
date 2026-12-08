import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { botsPreview } from "@/lib/tensor-bots";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

type Context = { params: Promise<{ id: string }> };

/**
 * One group of bots:
 *
 *   GET     the group and its members (its messages are its chat's: /api/tensor/chats/:chatId)
 *   PATCH   { name?, add?: [botId], remove?: [botId] }
 *   DELETE  the group and its conversation
 */
async function opened(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return { error: json({ error: "Your Cencori session is invalid." }, 401) };
  if (!botsPreview(session.user)) return { error: json({ error: "Bots are not available on this account yet." }, 403) };
  return { session, groups: await import("@/lib/tensor-bot-groups") };
}

export async function GET(request: NextRequest, context: Context) {
  const open = await opened(request);
  if ("error" in open) return open.error;
  const group = await open.groups.readGroup(open.session.admin, open.session.user.id, (await context.params).id).catch(() => null);
  return group ? json({ group: open.groups.groupJson(group) }) : json({ error: "That group was not found." }, 404);
}

export async function PATCH(request: NextRequest, context: Context) {
  const open = await opened(request);
  if ("error" in open) return open.error;
  const body = (await request.json().catch(() => null)) as { name?: unknown; add?: unknown; remove?: unknown } | null;
  const changed = await open.groups.updateGroup(open.session.admin, open.session.user.id, (await context.params).id, body ?? {});
  return changed.ok ? json({ group: open.groups.groupJson(changed.group) }) : json({ error: changed.error }, 400);
}

export async function DELETE(request: NextRequest, context: Context) {
  const open = await opened(request);
  if ("error" in open) return open.error;
  const gone = await open.groups.deleteGroup(open.session.admin, open.session.user.id, (await context.params).id);
  return gone ? json({ deleted: true }) : json({ error: "That group was not found." }, 404);
}

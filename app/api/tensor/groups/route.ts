import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { botsPreview } from "@/lib/tensor-bots";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/**
 * Their groups of bots (lib/tensor-bot-groups.ts):
 *
 *   GET    the groups, each with its members
 *   POST   { name, bots: [botId, …] }: a new group of at least two of their bots
 */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  if (!botsPreview(session.user)) return json({ groups: [] });
  const { listGroups, groupJson } = await import("@/lib/tensor-bot-groups");
  try {
    return json({ groups: (await listGroups(session.admin, session.user.id)).map(groupJson) });
  } catch (error) {
    console.error("[Tensor Groups] Listing groups failed", error);
    return json({ error: "Tensor could not load your groups." }, 503);
  }
}

export async function POST(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  if (!botsPreview(session.user)) return json({ error: "Bots are not available on this account yet." }, 403);
  const body = (await request.json().catch(() => null)) as { name?: unknown; bots?: unknown } | null;
  const { createGroup, groupJson } = await import("@/lib/tensor-bot-groups");
  try {
    const made = await createGroup(session.admin, session.user.id, { name: body?.name, bots: body?.bots });
    return made.ok ? json({ group: groupJson(made.group) }, 201) : json({ error: made.error }, 400);
  } catch (error) {
    console.error("[Tensor Groups] Making a group failed", error);
    return json({ error: "Tensor could not make that group." }, 503);
  }
}

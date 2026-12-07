import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { botJson, listBots, makeBot } from "@/lib/tensor-bots";

/**
 * Whether this account sees the bots layout yet: TENSOR_BOTS_PREVIEW lists the accounts (ids or
 * emails, comma separated), or "all". Until it is "all", everyone else keeps today's layout.
 */
function previewing(user: { id: string; email?: string | null }): boolean {
  const list = (process.env.TENSOR_BOTS_PREVIEW ?? "").split(",").map((one) => one.trim().toLowerCase()).filter(Boolean);
  if (list.includes("all")) return true;
  return list.includes(user.id.toLowerCase()) || (!!user.email && list.includes(user.email.toLowerCase()));
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/** The account's bots, Tensor first: the rail. */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  // Not yet on the bots layout: nothing is made or changed for them, and they keep today's.
  if (!previewing(session.user)) return json({ bots: [], layout: "classic" });
  try {
    const bots = await listBots(session.admin, session.user.id);
    return json({ bots: bots.map(botJson), layout: "bots" });
  } catch (error) {
    console.error("[Tensor Bots] Listing bots failed", error);
    return json({ error: "Tensor could not load your bots." }, 503);
  }
}

/** Makes a bot. Usually Tensor does this from its conversation; this is the same, by hand. */
export async function POST(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "That request is invalid." }, 400);
  }
  try {
    const made = await makeBot(session.admin, {
      userId: session.user.id,
      name: body.name,
      role: body.role,
      personality: body.personality,
      abilities: body.abilities,
      brief: body.brief,
    });
    if (!made.ok) return json({ error: made.error, ...(made.code ? { code: made.code } : {}) }, made.code === "plan_required" ? 402 : made.code ? 409 : 400);
    return json({ bot: botJson(made.bot) }, 201);
  } catch (error) {
    console.error("[Tensor Bots] Making a bot failed", error);
    return json({ error: "Tensor could not make that bot. Try again shortly." }, 503);
  }
}

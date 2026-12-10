import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { botJson, botsPreview, listBots, makeBot } from "@/lib/tensor-bots";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/** The account's bots, Tensor first: the rail. */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  // Not yet on the bots layout: nothing is made or changed for them, and they keep today's.
  if (!botsPreview(session.user)) return json({ bots: [], layout: "classic" });
  try {
    const bots = await listBots(session.admin, session.user.id);
    // Each conversation at a glance, for the list: its newest message, and what is unread.
    const { glanceChats } = await import("@/lib/tensor-chat-reads");
    const glances = await glanceChats(session.admin, session.user.id, bots.flatMap((bot) => (bot.plain_chat_id ? [bot.plain_chat_id] : []))).catch((error) => {
      console.error("[Tensor Bots] Reading what is unread failed", error);
      return new Map();
    });
    return json({
      bots: bots.map((bot) => {
        const glance = bot.plain_chat_id ? glances.get(bot.plain_chat_id) : undefined;
        return { ...botJson(bot), last: glance?.last ?? null, unread: glance?.unread ?? 0 };
      }),
      layout: "bots",
    });
  } catch (error) {
    console.error("[Tensor Bots] Listing bots failed", error);
    return json({ error: "Tensor could not load your bots." }, 503);
  }
}

/** Makes a bot. Usually Tensor does this from its conversation; this is the same, by hand. */
export async function POST(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  if (!botsPreview(session.user)) return json({ error: "Bots are not available on this account yet." }, 403);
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
      avatar: body.avatar,
    });
    if (!made.ok) return json({ error: made.error, ...(made.code ? { code: made.code } : {}) }, made.code === "plan_required" ? 402 : made.code ? 409 : 400);
    return json({ bot: botJson(made.bot) }, 201);
  } catch (error) {
    console.error("[Tensor Bots] Making a bot failed", error);
    return json({ error: "Tensor could not make that bot. Try again shortly." }, 503);
  }
}

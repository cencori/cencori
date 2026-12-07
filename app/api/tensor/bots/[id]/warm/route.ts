import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { botsPreview, readBot, warmBotComputer } from "@/lib/tensor-bots";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

type Context = { params: Promise<{ id: string }> };

/** Wakes a bot's computer behind the answer: its conversation was opened, work may follow. */
export async function POST(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  if (!botsPreview(session.user)) return json({ error: "Bots are not available on this account yet." }, 403);
  const { id } = await context.params;
  const bot = await readBot(session.admin, session.user.id, id).catch(() => null);
  if (!bot) return json({ error: "That bot was not found." }, 404);
  const { waitUntil } = await import("@vercel/functions");
  waitUntil(warmBotComputer(session.admin, bot).catch((error) => console.error("[Tensor Bots] Warming a computer failed", error)));
  return json({ warming: true }, 202);
}

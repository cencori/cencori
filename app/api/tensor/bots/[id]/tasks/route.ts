import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { botsPreview, readBot } from "@/lib/tensor-bots";
import { describeWhen, listSchedules } from "@/lib/tensor-schedules";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

type Context = { params: Promise<{ id: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A bot's standing tasks: the schedules kept in its conversation (lib/tensor-schedules.ts). */
export async function GET(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  if (!botsPreview(session.user)) return json({ error: "Bots are not available on this account yet." }, 403);
  const { id } = await context.params;
  if (!UUID.test(id)) return json({ error: "That bot was not found." }, 404);
  try {
    const bot = await readBot(session.admin, session.user.id, id);
    if (!bot) return json({ error: "That bot was not found." }, 404);
    const rows = await listSchedules(session.admin, session.user.id);
    const mine = rows.filter((row) => (bot.kind === "tensor" ? !!bot.plain_chat_id && row.chat_id === bot.plain_chat_id : !!bot.chat_id && row.cloud_chat_id === bot.chat_id));
    return json({
      tasks: mine.map((row) => ({
        id: row.id,
        title: row.title,
        task: row.task,
        when: describeWhen(row),
        timeZone: row.time_zone,
        status: row.status,
        email: row.email,
        nextRunAt: row.status === "active" ? row.next_run_at : null,
        lastRunAt: row.last_run_at,
        lastError: row.last_error,
      })),
    });
  } catch (error) {
    console.error("[Tensor Bots] Listing a bot's tasks failed", error);
    return json({ error: "Tensor could not load the tasks." }, 503);
  }
}

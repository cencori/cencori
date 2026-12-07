import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { botChannels, botJson, botProjects, botsPreview, deleteBot, ensureBotChat, ensureTensorComputer, ensureTensorThread, linkProject, readBot, updateBot } from "@/lib/tensor-bots";
import { readTaskWithRole } from "@/lib/tensor-cloud-tasks";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

type Context = { params: Promise<{ id: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One bot, with the projects it works on. Opening Tensor makes its conversation if it has none. */
export async function GET(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  if (!botsPreview(session.user)) return json({ error: "Bots are not available on this account yet." }, 403);
  const { id } = await context.params;
  if (!UUID.test(id)) return json({ error: "That bot was not found." }, 404);
  try {
    let bot = await readBot(session.admin, session.user.id, id);
    if (!bot) return json({ error: "That bot was not found." }, 404);
    // Tensor gets its own computer the first time it is opened (where the account can have one);
    // otherwise it keeps its plain chat.
    if (bot.kind === "tensor") bot = await ensureTensorComputer(session.admin, bot);
    if (bot.kind === "tensor" && !bot.task_id && !bot.plain_chat_id) bot = { ...bot, plain_chat_id: await ensureTensorThread(session.admin, bot) };
    bot = await ensureBotChat(session.admin, bot);
    const [projects, channels] = await Promise.all([botProjects(session.admin, bot.id), botChannels(session.admin, bot)]);
    return json({ bot: { ...botJson(bot), projects, channels } });
  } catch (error) {
    console.error("[Tensor Bots] Reading a bot failed", error);
    return json({ error: "Tensor could not load that bot." }, 503);
  }
}

/** Changes a bot: its name, role, personality, picture, abilities, place in the rail, archived; links projects. */
export async function PATCH(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  if (!botsPreview(session.user)) return json({ error: "Bots are not available on this account yet." }, 403);
  const { id } = await context.params;
  if (!UUID.test(id)) return json({ error: "That bot was not found." }, 404);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "That request is invalid." }, 400);
  }
  try {
    const bot = await readBot(session.admin, session.user.id, id);
    if (!bot) return json({ error: "That bot was not found." }, 404);
    const changed = await updateBot(session.admin, bot, body);
    if ("error" in changed) return json({ error: changed.error }, 400);
    // { project: id, linked: true|false } links a project it works on; only one the person can work in.
    if (typeof body.project === "string" && UUID.test(body.project)) {
      const found = await readTaskWithRole(session.admin, session.user.id, body.project).catch(() => null);
      if (!found) return json({ error: "That project was not found." }, 404);
      await linkProject(session.admin, bot.id, body.project, body.linked !== false);
    }
    return json({ bot: { ...botJson(changed), projects: await botProjects(session.admin, bot.id) } });
  } catch (error) {
    console.error("[Tensor Bots] Changing a bot failed", error);
    return json({ error: "Tensor could not change that bot." }, 503);
  }
}

/** Deletes a bot for good: its computer, files, site, conversation and tasks (lib/tensor-bots.ts). */
export async function DELETE(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  if (!botsPreview(session.user)) return json({ error: "Bots are not available on this account yet." }, 403);
  const { id } = await context.params;
  if (!UUID.test(id)) return json({ error: "That bot was not found." }, 404);
  try {
    const bot = await readBot(session.admin, session.user.id, id);
    if (!bot) return json({ error: "That bot was not found." }, 404);
    const done = await deleteBot(session.admin, bot);
    if (!done.ok) return json({ error: done.error }, 400);
    return json({ deleted: true });
  } catch (error) {
    console.error("[Tensor Bots] Deleting a bot failed", error);
    return json({ error: "Tensor could not delete that bot." }, 503);
  }
}

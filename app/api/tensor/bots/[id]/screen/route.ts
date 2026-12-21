import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { botsPreview, ensureBotComputer, ensureTensorBot, readBot } from "@/lib/tensor-bots";
import { readTensorCloudConfig } from "@/lib/tensor-cloud";
import { connectSandbox } from "@/lib/tensor-cloud-connect";
import { syncDesktopNow } from "@/lib/tensor-computer-desktop";
import { lacksScreen, renewComputerNow } from "@/lib/tensor-computer-move";
import { isMidTurn, readTask } from "@/lib/tensor-cloud-tasks";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

type Context = { params: Promise<{ id: string }> };

/**
 * A computer's screen, live: the gateway's address for its stream, with a ticket for it, to watch
 * the bot work or take control (cloud/sandbox/screen). `tensor` is Tensor's own computer, which
 * the classic layout has too; any other id is one of their bots. The computer is made if it has
 * none yet, and woken if it sleeps. The page asks again each time it connects.
 */
export async function POST(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const config = readTensorCloudConfig();
  if (!config) return json({ error: "Tensor on the web is not available yet." }, 503);
  const { id } = await context.params;

  try {
    let bot;
    if (id === "tensor") bot = await ensureTensorBot(session.admin, session.user.id);
    else {
      if (!botsPreview(session.user)) return json({ error: "Bots are not available on this account yet." }, 403);
      bot = await readBot(session.admin, session.user.id, id);
    }
    if (!bot) return json({ error: "That bot was not found." }, 404);
    const ready = await ensureBotComputer(session.admin, bot);
    if (!ready.task_id) {
      return json({ error: "A computer comes with Tensor's paid plans. Choose a plan to use it.", code: "plan_required" }, 402);
    }
    // A computer made before screens moves to one that has one: Tensor's computer always has a screen.
    const task = await readTask(session.admin, session.user.id, ready.task_id);
    if (task && !isMidTurn(task) && (await lacksScreen(config, task.machine_id))) {
      renewComputerNow(session.admin, config, ready.task_id);
      return json({ moving: "Moving to a computer with a screen. It is ready in a few minutes." }, 202);
    }
    const connection = await connectSandbox(session.admin, config, session.user.id, ready.task_id, "screen");
    if (connection.ok) {
      // Its projects, as folders on its desktop (lib/tensor-computer-desktop.ts): kept in step as it opens.
      if (task) syncDesktopNow(session.admin, config, task);
      return json({ url: connection.url });
    }
    if (connection.code === "moving") return json({ moving: connection.error }, 202);
    return json({ error: connection.error, ...(connection.code ? { code: connection.code } : {}) }, connection.status);
  } catch (error) {
    console.error("[Tensor Bots] Opening a computer's screen failed", error);
    return json({ error: "Tensor could not open this computer's screen." }, 503);
  }
}

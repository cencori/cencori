import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { jobJson, readJob, settleIfStalled } from "@/lib/tensor-bot-jobs";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

type Context = { params: Promise<{ jobId: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Where a bot's job on its computer is, for its card in the conversation. */
export async function GET(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { jobId } = await context.params;
  if (!UUID.test(jobId)) return json({ error: "That job was not found." }, 404);
  let job = await readJob(session.admin, session.user.id, jobId).catch(() => null);
  if (!job) return json({ error: "That job was not found." }, 404);
  // Followed by the apps every few seconds: a job that stopped without a word is settled here,
  // and the bot says so in the conversation (lib/tensor-bot-jobs.ts settleIfStalled).
  if (await settleIfStalled(session.admin, job).catch(() => false)) job = (await readJob(session.admin, session.user.id, jobId).catch(() => null)) ?? job;
  return json({ job: jobJson(job) });
}

/** Stop, pressed on the card of work on their own computer (lib/tensor-mac-work.ts). */
export async function DELETE(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { jobId } = await context.params;
  if (!UUID.test(jobId)) return json({ error: "That job was not found." }, 404);
  try {
    const { stopMacWork } = await import("@/lib/tensor-mac-work");
    await stopMacWork(session.admin, session.user.id, jobId);
    const job = await readJob(session.admin, session.user.id, jobId);
    return job ? json({ job: jobJson(job) }) : json({ error: "That job was not found." }, 404);
  } catch (error) {
    console.error("[Tensor Mac] Stopping a job failed", error);
    return json({ error: "It could not be stopped just now." }, 503);
  }
}

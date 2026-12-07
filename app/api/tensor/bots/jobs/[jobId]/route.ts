import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { jobJson, readJob } from "@/lib/tensor-bot-jobs";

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
  const job = await readJob(session.admin, session.user.id, jobId).catch(() => null);
  if (!job) return json({ error: "That job was not found." }, 404);
  return json({ job: jobJson(job) });
}

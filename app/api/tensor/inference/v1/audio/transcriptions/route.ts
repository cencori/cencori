/**
 * Voice input for Tensor (desktop, web, voice mode): what the person said, as text.
 *
 * Its own route rather than an entry in the catch-all proxy beside it, because the proxy reads
 * every body as text to add the caller, and audio is bytes. It does what the proxy does for any
 * call: authenticates the signed-in user, keeps the product key here, and hands the call to the
 * gateway's own transcription handler under that key, so usage is logged and billed as Tensor's.
 *
 * The desktop sends the recording as the raw body. A dictated prompt is seconds to a couple of
 * minutes, so the size cap is far under the gateway's 25 MB, and a daily count keeps one account
 * from spending the product key on transcription at scale. It is not checked against the plan:
 * speaking a prompt should not cost a task, and the transcript only becomes one when it is sent.
 */

import { NextRequest, NextResponse } from "next/server";
import { authenticateTensorInferenceRequest } from "@/lib/tensor-cloud-tasks";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { hear } from "@/lib/tensor-hearing";

function json(body: unknown, status: number) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

export async function POST(req: NextRequest): Promise<Response> {
  const session = await authenticateTensorInferenceRequest(req.headers.get("authorization"));
  if (!session) {
    return json({ error: "Sign in to Tensor to use voice.", code: "unauthenticated" }, 401);
  }
  const heard = await hear(session.user.id, await req.arrayBuffer(), req.headers.get("content-type") ?? "", {
    origin: new URL(req.url).origin,
    ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "",
    signal: req.signal,
  });
  if (!heard.ok) {
    const code = heard.code === "unconfigured" ? "gateway_unconfigured" : `tensor_voice_${heard.code}`;
    return json({ error: heard.error, code }, heard.status);
  }
  return json({ text: heard.text }, 200);
}

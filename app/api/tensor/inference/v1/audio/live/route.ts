/**
 * Live voice input for Tensor: a one-time ticket for ElevenLabs' realtime Scribe, so the words
 * appear in the box while the person is still speaking.
 *
 * The browser streams its microphone straight to ElevenLabs over a WebSocket; only this ticket
 * passes through here. It is single use, expires in fifteen minutes if unused, and its session
 * closes itself after MAX_SECONDS, the same five minutes the composer's mic records at most. Each
 * ticket counts as one voice call against the daily limit the recorded path uses
 * (transcriptions/route.ts beside this one); like that path, it is not checked against the plan.
 *
 * The audio never passes the gateway, so these sessions are not in the gateway's usage log:
 * ElevenLabs bills them to the product key's account at its realtime rate.
 */

import { NextRequest, NextResponse } from "next/server";
import { authenticateTensorInferenceRequest } from "@/lib/tensor-cloud-tasks";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { countTensorVoiceCall } from "@/lib/config-cache";

const ELEVENLABS_KEY = process.env.ELEVENLABS_API_KEY?.trim();
const VOICE_DAILY_LIMIT = 300;
const MAX_SECONDS = 300;
const MODEL = "scribe_v2_realtime";

function json(body: unknown, status: number) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

export async function POST(req: NextRequest): Promise<Response> {
  const session = await authenticateTensorInferenceRequest(req.headers.get("authorization"));
  if (!session) {
    return json({ error: "Sign in to Tensor to use voice.", code: "unauthenticated" }, 401);
  }
  if (!ELEVENLABS_KEY) {
    console.error("[TensorVoice] ELEVENLABS_API_KEY is not configured");
    return json({ error: "Voice is not available right now.", code: "voice_unconfigured" }, 503);
  }
  const count = await countTensorVoiceCall(session.user.id);
  if (count !== null && count > VOICE_DAILY_LIMIT) {
    return json({ error: "Voice input is paused until tomorrow.", code: "tensor_voice_limit" }, 429);
  }

  try {
    const response = await fetch(
      `https://api.elevenlabs.io/v1/single-use-token/realtime_scribe?max_session_duration_seconds=${MAX_SECONDS}`,
      { method: "POST", headers: { "xi-api-key": ELEVENLABS_KEY }, signal: AbortSignal.timeout(10_000) },
    );
    const body = (await response.json().catch(() => null)) as { token?: unknown } | null;
    if (!response.ok || typeof body?.token !== "string") {
      console.error("[TensorVoice] live ticket failed", response.status, JSON.stringify(body).slice(0, 300));
      return json({ error: "Live voice is not available right now.", code: "tensor_voice_live_failed" }, 502);
    }
    return json({ token: body.token, model: MODEL, maxSeconds: MAX_SECONDS }, 200);
  } catch (error) {
    console.error("[TensorVoice] live ticket failed", error);
    return json({ error: "Live voice is not available right now.", code: "tensor_voice_live_failed" }, 502);
  }
}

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
import { countTensorVoiceCall } from "@/lib/config-cache";

/** The product's own Cencori key. Server-only: it is never sent to a client. */
const PRODUCT_KEY = process.env.BASECODE_GATEWAY_API_KEY?.trim();
/** About ten minutes of Opus speech, far more than a prompt. */
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const VOICE_DAILY_LIMIT = 300;
/** ElevenLabs Scribe (lib/audio/transcribe.ts): Tensor's voice is ElevenLabs, both ways. */
const MODEL = "scribe_v3";
const AUDIO_TYPES: Record<string, string> = {
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/webm": "webm",
};

function json(body: unknown, status: number) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

export async function POST(req: NextRequest): Promise<Response> {
  const session = await authenticateTensorInferenceRequest(req.headers.get("authorization"));
  if (!session) {
    return json({ error: "Sign in to Tensor to use voice.", code: "unauthenticated" }, 401);
  }
  if (!PRODUCT_KEY) {
    console.error("[TensorVoice] BASECODE_GATEWAY_API_KEY is not configured");
    return json({ error: "Voice is not available right now.", code: "gateway_unconfigured" }, 503);
  }

  const type = (req.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const extension = AUDIO_TYPES[type];
  if (!extension) {
    return json({ error: "That recording format is not supported.", code: "tensor_voice_format" }, 415);
  }
  const audio = await req.arrayBuffer();
  if (!audio.byteLength) {
    return json({ error: "Nothing was recorded.", code: "tensor_voice_empty" }, 400);
  }
  if (audio.byteLength > MAX_AUDIO_BYTES) {
    return json({ error: "That recording is too long. Keep it under ten minutes.", code: "tensor_voice_too_long" }, 413);
  }

  // An uncounted call (no Redis) goes through: it is already capped in size.
  const count = await countTensorVoiceCall(session.user.id);
  if (count !== null && count > VOICE_DAILY_LIMIT) {
    return json({ error: "Voice input is paused until tomorrow.", code: "tensor_voice_limit" }, 429);
  }

  const form = new FormData();
  form.append("file", new File([audio], `voice.${extension}`, { type }));
  form.append("model", MODEL);
  form.append("response_format", "json");
  const { POST: transcribe } = await import("@/app/api/ai/audio/transcriptions/route");
  const headers: Record<string, string> = {
    Authorization: `Bearer ${PRODUCT_KEY}`,
    "X-Cencori-User-IP": req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "",
  };
  const upstream = await transcribe(
    new NextRequest(`${new URL(req.url).origin}/api/ai/audio/transcriptions`, {
      method: "POST",
      headers,
      body: form,
      signal: req.signal,
    }),
  );
  if (!upstream.ok) {
    console.error("[TensorVoice] transcription failed", upstream.status, await upstream.text().catch(() => ""));
    return json({ error: "Tensor could not hear that. Try again.", code: "tensor_voice_failed" }, 502);
  }
  const result = (await upstream.json().catch(() => null)) as { text?: unknown } | null;
  const text = typeof result?.text === "string" ? result.text.trim() : "";
  return json({ text }, 200);
}

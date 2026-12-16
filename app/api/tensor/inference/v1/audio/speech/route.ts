/**
 * Tensor's voice: a passage of its reply, spoken, for reading a reply aloud and for voice mode.
 *
 * As the transcription route beside it: authenticates the signed-in user, keeps the product key
 * here, and hands the call to the gateway's own speech handler under that key, so usage is logged
 * and billed as Tensor's. ElevenLabs Flash v2.5, streamed as it is made, so the first words play
 * while the rest is still being spoken. The client sends a reply a few sentences at a time.
 *
 * In the voice they chose (lib/tensor-voices.ts, kept on their profile), or the default.
 *
 * A passage is capped, and a day's characters are counted per person: reading aloud is not
 * checked against the plan, as speaking a prompt is not, and the count keeps one account from
 * spending the product key at scale.
 */

import { NextRequest, NextResponse } from "next/server";
import { authenticateTensorInferenceRequest } from "@/lib/tensor-cloud-tasks";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { countTensorSpeechChars } from "@/lib/config-cache";

/** The product's own Cencori key. Server-only: it is never sent to a client. */
const PRODUCT_KEY = process.env.BASECODE_GATEWAY_API_KEY?.trim();
const MODEL = "eleven_flash_v2_5";
/** One passage: a few paragraphs. The client sends a reply in pieces. */
const MAX_CHARS = 2_500;
/** About 40 minutes of speech a day ($2.40 at ElevenLabs' list price). */
const DAILY_CHARS = 60_000;

function json(body: unknown, status: number) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

export async function POST(req: NextRequest): Promise<Response> {
  const session = await authenticateTensorInferenceRequest(req.headers.get("authorization"));
  if (!session) {
    return json({ error: "Sign in to Tensor to use voice.", code: "unauthenticated" }, 401);
  }
  if (!PRODUCT_KEY) {
    console.error("[TensorSpeech] BASECODE_GATEWAY_API_KEY is not configured");
    return json({ error: "Voice is not available right now.", code: "gateway_unconfigured" }, 503);
  }

  const body = (await req.json().catch(() => null)) as { text?: unknown } | null;
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text) return json({ error: "Nothing to say.", code: "tensor_speech_empty" }, 400);
  if (text.length > MAX_CHARS) {
    return json({ error: "That passage is too long to read at once.", code: "tensor_speech_too_long" }, 413);
  }

  // An uncounted call (no Redis) goes through: it is already capped in size.
  const total = await countTensorSpeechChars(session.user.id, text.length);
  if (total !== null && total > DAILY_CHARS) {
    return json({ error: "Tensor's voice is resting until tomorrow.", code: "tensor_speech_limit" }, 429);
  }

  const { readProfileRow } = await import("@/lib/tensor-profile");
  const { elevenLabsVoiceFor } = await import("@/lib/tensor-voices");
  const { createAdminClient } = await import("@/lib/supabaseAdmin");
  const profile = await readProfileRow(createAdminClient(), session.user.id).catch(() => null);
  const voice = elevenLabsVoiceFor(profile?.tensor_voice);

  const { POST: speak } = await import("@/app/api/ai/audio/speech/route");
  const upstream = await speak(
    new NextRequest(`${new URL(req.url).origin}/api/ai/audio/speech`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${PRODUCT_KEY}`,
        "Content-Type": "application/json",
        "X-Cencori-User-IP": req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "",
      },
      body: JSON.stringify({ input: text, model: MODEL, voice, response_format: "mp3", stream: true }),
      signal: req.signal,
    }),
  );
  if (!upstream.ok || !upstream.body) {
    console.error("[TensorSpeech] speech failed", upstream.status, await upstream.text().catch(() => ""));
    return json({ error: "Tensor could not speak that. Try again.", code: "tensor_speech_failed" }, 502);
  }
  return new Response(upstream.body, {
    headers: { ...noStoreHeaders(), "Content-Type": upstream.headers.get("content-type") ?? "audio/mpeg" },
  });
}

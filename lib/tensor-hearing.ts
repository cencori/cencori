import "server-only";

import { NextRequest } from "next/server";
import { countTensorVoiceCall } from "@/lib/config-cache";

/*
 * What someone said to Tensor, as text: their mic in the apps and their voice notes on WhatsApp.
 * The gateway's own transcription handler does the work under the product's key, so usage is
 * logged and billed as Tensor's; a daily count per person keeps one account from spending it.
 */

/** The product's own Cencori key. Server-only: it is never sent to a client. */
const PRODUCT_KEY = process.env.BASECODE_GATEWAY_API_KEY?.trim();
/** About ten minutes of Opus speech. */
export const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const VOICE_DAILY_LIMIT = 300;
/** ElevenLabs Scribe (lib/audio/transcribe.ts): Tensor's voice is ElevenLabs, both ways. */
const MODEL = "scribe_v3";
export const AUDIO_TYPES: Record<string, string> = {
  "audio/mp4": "m4a",
  "audio/aac": "m4a",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/opus": "ogg",
  "audio/wav": "wav",
  "audio/webm": "webm",
};

export type Heard =
  | { ok: true; text: string }
  | { ok: false; code: "unconfigured" | "format" | "empty" | "too_long" | "limit" | "failed"; status: number; error: string };

export async function hear(
  userId: string,
  audio: ArrayBuffer,
  mimeType: string,
  options: { origin?: string; ip?: string; signal?: AbortSignal } = {},
): Promise<Heard> {
  if (!PRODUCT_KEY) {
    console.error("[TensorVoice] BASECODE_GATEWAY_API_KEY is not configured");
    return { ok: false, code: "unconfigured", status: 503, error: "Voice is not available right now." };
  }
  const type = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const extension = AUDIO_TYPES[type];
  if (!extension) return { ok: false, code: "format", status: 415, error: "That recording format is not supported." };
  if (!audio.byteLength) return { ok: false, code: "empty", status: 400, error: "Nothing was recorded." };
  if (audio.byteLength > MAX_AUDIO_BYTES) return { ok: false, code: "too_long", status: 413, error: "That recording is too long. Keep it under ten minutes." };

  // An uncounted call (no Redis) goes through: it is already capped in size.
  const count = await countTensorVoiceCall(userId);
  if (count !== null && count > VOICE_DAILY_LIMIT) return { ok: false, code: "limit", status: 429, error: "Voice input is paused until tomorrow." };

  const form = new FormData();
  form.append("file", new File([audio], `voice.${extension}`, { type: type === "audio/opus" ? "audio/ogg" : type }));
  form.append("model", MODEL);
  form.append("response_format", "json");
  const { POST: transcribe } = await import("@/app/api/ai/audio/transcriptions/route");
  const upstream = await transcribe(
    new NextRequest(`${options.origin ?? "http://localhost"}/api/ai/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${PRODUCT_KEY}`, "X-Cencori-User-IP": options.ip ?? "" },
      body: form,
      signal: options.signal,
    }),
  );
  if (!upstream.ok) {
    console.error("[TensorVoice] transcription failed", upstream.status, await upstream.text().catch(() => ""));
    return { ok: false, code: "failed", status: 502, error: "Tensor could not hear that. Try again." };
  }
  const result = (await upstream.json().catch(() => null)) as { text?: unknown } | null;
  return { ok: true, text: typeof result?.text === "string" ? result.text.trim() : "" };
}

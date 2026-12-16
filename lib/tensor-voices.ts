/**
 * Tensor's voices: the ElevenLabs voices a person can choose for Tensor to speak in (reading a
 * reply aloud, voice mode). Chosen by Bola from ElevenLabs' voices on 2026-12-15; River is
 * everyone's until they choose. A person's choice is kept by its key on their profile
 * (user_profiles.tensor_voice), so a voice's ElevenLabs id can change here without touching them.
 *
 * Ify and Fisayo are from ElevenLabs' shared library: their makers can withdraw them, with 730
 * days' notice. The web app keeps the same keys and names for its picker
 * (tensor-web: app/(account)/settings/voice-section.tsx).
 */

export type TensorVoice = { key: string; name: string; elevenLabsId: string; about: string };

export const TENSOR_VOICES: readonly TensorVoice[] = [
  { key: "river", name: "River", elevenLabsId: "SAz9YHcvj6GT2YYXdXww", about: "Relaxed, neutral, American" },
  { key: "george", name: "George", elevenLabsId: "JBFqnCBsd6RMkjVDRZzb", about: "Warm storyteller, British" },
  { key: "matilda", name: "Matilda", elevenLabsId: "XrExE9yKIg1WjnnlVkGX", about: "Knowledgeable, professional, American" },
  { key: "ify", name: "Ify", elevenLabsId: "b8XX4QShLFkd3yZQlz8T", about: "Clear, confident, Nigerian" },
  { key: "fisayo", name: "Fisayo", elevenLabsId: "it5NMxoQQ2INIh4XcO44", about: "Warm, smooth and deep, Nigerian" },
];

export const DEFAULT_TENSOR_VOICE = "river";

/** One of Tensor's voices by its key, if it is one. */
export function tensorVoice(key: unknown): TensorVoice | null {
  return typeof key === "string" ? (TENSOR_VOICES.find((voice) => voice.key === key.trim().toLowerCase()) ?? null) : null;
}

/** The ElevenLabs voice Tensor speaks in for this choice: theirs, or the default. */
export function elevenLabsVoiceFor(key: unknown): string {
  return (tensorVoice(key) ?? tensorVoice(DEFAULT_TENSOR_VOICE)!).elevenLabsId;
}

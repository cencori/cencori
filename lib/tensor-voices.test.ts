import { describe, expect, it } from "vitest";
import { DEFAULT_TENSOR_VOICE, elevenLabsVoiceFor, TENSOR_VOICES, tensorVoice } from "@/lib/tensor-voices";

describe("Tensor's voices", () => {
  it("are five, with River as everyone's to begin with", () => {
    expect(TENSOR_VOICES.map((voice) => voice.key)).toEqual(["river", "george", "matilda", "ify", "fisayo"]);
    expect(DEFAULT_TENSOR_VOICE).toBe("river");
  });

  it("finds a voice by its key, however it is written", () => {
    expect(tensorVoice(" Ify ")?.elevenLabsId).toBe("b8XX4QShLFkd3yZQlz8T");
    expect(tensorVoice("rachel")).toBeNull();
    expect(tensorVoice(null)).toBeNull();
  });

  it("speaks in the default voice when none, or no longer a voice, was chosen", () => {
    const river = tensorVoice("river")!.elevenLabsId;
    expect(elevenLabsVoiceFor(null)).toBe(river);
    expect(elevenLabsVoiceFor("gone")).toBe(river);
    expect(elevenLabsVoiceFor("george")).toBe("JBFqnCBsd6RMkjVDRZzb");
  });
});

import { describe, expect, it } from "vitest";
import { isWav, readSaid } from "@/lib/tensor-said-notes";

const note = { id: "3F2B8C1E-1d2a-4b3c-8d4e-5f6a7b8c9d0e", seconds: 12.345, wave: "1234567890".repeat(4) };

describe("a voice note they send", () => {
  it("is read as their app sent it", () => {
    expect(readSaid(note)).toEqual({ id: "3f2b8c1e-1d2a-4b3c-8d4e-5f6a7b8c9d0e", seconds: 12.3, wave: note.wave });
  });
  it("is nothing when any of it is not right", () => {
    for (const wrong of [null, "x", {}, { ...note, id: "../../x" }, { ...note, seconds: 0 }, { ...note, seconds: 9999 }, { ...note, seconds: Number.NaN }, { ...note, wave: "12" }, { ...note, wave: "a".repeat(40) }]) {
      expect(readSaid(wrong)).toBeNull();
    }
  });
  it("only keeps a WAV recording", () => {
    const wav = new Uint8Array(60);
    wav.set([..."RIFF"].map((one) => one.charCodeAt(0)), 0);
    wav.set([..."WAVE"].map((one) => one.charCodeAt(0)), 8);
    expect(isWav(wav)).toBe(true);
    expect(isWav(new Uint8Array(60))).toBe(false);
    expect(isWav(wav.subarray(0, 20))).toBe(false);
  });
});

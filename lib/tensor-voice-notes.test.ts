import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { mayOffer, spokenWords, type SentNote } from "@/lib/tensor-voice-notes";
import { isFileBucket } from "@/lib/storage/files";

const LAGOS = "Africa/Lagos";
const now = new Date("2026-12-18T14:00:00Z");
const sent = (created_at: string, more: Partial<SentNote> = {}): SentNote => ({ created_at, played_at: created_at, unprompted: true, ...more });
const may = (list: SentNote[], more: Partial<Parameters<typeof mayOffer>[0]> = {}) => mayOffer({ now, timeZone: LAGOS, off: false, sent: list, ...more });

describe("how often a voice note comes unasked", () => {
  it("is one a day and two a week", () => {
    expect(may([])).toEqual({ ok: true });
    expect(may([sent("2026-12-18T09:00:00Z")])).toMatchObject({ why: "one today already" });
    expect(may([sent("2026-12-17T09:00:00Z")])).toEqual({ ok: true });
    expect(may([sent("2026-12-17T09:00:00Z"), sent("2026-12-14T09:00:00Z")])).toMatchObject({ why: "enough this week" });
    expect(may([sent("2026-12-17T09:00:00Z"), sent("2026-12-10T09:00:00Z")])).toEqual({ ok: true });
  });
  it("does not count the ones they asked for", () => {
    expect(may([sent("2026-12-18T09:00:00Z", { unprompted: false }), sent("2026-12-17T09:00:00Z", { unprompted: false })])).toEqual({ ok: true });
  });
  it("stops after two unplayed, until they play one or ask for one", () => {
    const ignored = [sent("2026-12-09T09:00:00Z", { played_at: null }), sent("2026-12-06T09:00:00Z", { played_at: null })];
    expect(may(ignored)).toMatchObject({ why: "not listened to" });
    expect(may([{ ...ignored[0]!, played_at: "2026-12-10T09:00:00Z" }, ignored[1]!])).toEqual({ ok: true });
    expect(may([sent("2026-12-16T09:00:00Z", { unprompted: false, played_at: null }), ...ignored])).toEqual({ ok: true });
  });
  it("keeps to the day where they are, and to their choice", () => {
    expect(may([], { now: new Date("2026-12-18T20:30:00Z") })).toMatchObject({ why: "not at this hour" });
    expect(may([], { off: true })).toMatchObject({ why: "off" });
  });
});

describe("what can be said", () => {
  it("is words, without marks or emoji", () => {
    expect(spokenWords("**Hey** Ada 🎉 go\nshine.", true)).toEqual({ words: "Hey Ada go shine." });
  });
  it("is never a link or a list, nor long", () => {
    expect(spokenWords("Look at https://x.com", true)).toHaveProperty("error");
    expect(spokenWords("- one\n- two", true)).toHaveProperty("error");
    expect(spokenWords("a ".repeat(300), true)).toHaveProperty("error");
    expect(spokenWords("a ".repeat(300), false)).toHaveProperty("words");
  });
});

it("is not among the files anyone can fetch", () => {
  expect(isFileBucket("tensor-voice")).toBe(false);
  expect(isFileBucket("tensor-images")).toBe(true);
});

describe("making one", () => {
  // Fifty silent MPEG-1 mono frames (128 kbps, 44.1 kHz), and one that says something.
  const frame = (gain: number) => {
    const bytes = new Uint8Array(417);
    bytes.set([0xff, 0xfb, 0x90, 0xc0]);
    // The first granule: how much it holds (12 bits), big values (9), its gain (8), after 18 bits.
    const write = (at: number, count: number, value: number) => {
      for (let bit = 0; bit < count; bit += 1) if ((value >> (count - 1 - bit)) & 1) bytes[(at + bit) >> 3]! |= 1 << (7 - ((at + bit) & 7));
    };
    if (gain) {
      write(32 + 18, 12, 500);
      write(32 + 18 + 21, 8, gain);
    }
    return bytes;
  };
  const speech = () => {
    const frames = Array.from({ length: 80 }, (_, index) => frame(index < 40 ? 0 : 200));
    const all = new Uint8Array(frames.length * 417);
    frames.forEach((one, index) => all.set(one, index * 417));
    return all;
  };
  const kept = { files: [] as string[], rows: [] as Array<Record<string, unknown>>, asked: [] as unknown[] };
  const admin = { from: () => ({ insert: async (row: Record<string, unknown>) => (kept.rows.push(row), { error: null }) }) } as never;

  it("speaks the words, keeps the audio under its person, and is not sent yet", async () => {
    vi.stubEnv("BASECODE_GATEWAY_API_KEY", "test");
    vi.doMock("@/lib/config-cache", () => ({ countTensorSpeechChars: async () => 10 }));
    vi.doMock("@/lib/tensor-profile", () => ({ readProfileRow: async () => ({ tensor_voice: "ify" }) }));
    vi.doMock("@/app/api/ai/audio/speech/route", () => ({ POST: async (request: Request) => (kept.asked.push(await request.json()), new Response(speech())) }));
    vi.doMock("@/lib/storage/files", () => ({ putFile: async (bucket: string, key: string) => (kept.files.push(`${bucket}/${key}`), { error: null }) }));
    const { makeVoiceNote } = await import("@/lib/tensor-voice-notes");
    const made = await makeVoiceNote(admin, { userId: "u1", chatId: "c1", text: "You've got this \u{1F389}", unprompted: true });
    if (!made.ok) throw new Error(made.error);
    expect(kept.asked[0]).toMatchObject({ input: "You've got this", voice: "b8XX4QShLFkd3yZQlz8T", response_format: "mp3" });
    expect(kept.files).toEqual([`tensor-voice/u1/${made.note.id}.mp3`]);
    expect(kept.rows[0]).toMatchObject({ id: made.note.id, unprompted: true, words: "You've got this" });
    expect(kept.rows[0]).not.toHaveProperty("message_id");
    expect(made.note.seconds).toBeCloseTo((80 * 1152) / 44100, 2);
    expect(made.note.wave).toBe("0".repeat(20) + "9".repeat(20));
  });
});

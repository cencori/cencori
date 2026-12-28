import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { cleanManner, gettingToKnowNote, helloInstructions, homeGreetingNote, mannerLine, whoseName } = await import("@/lib/tensor-one-chat");
const { cleanTensorName } = await import("@/lib/tensor-profile");

const today = new Date("2026-12-16T12:00:00Z");

describe("Tensor's name", () => {
  it("keeps a name they choose, and treats Tensor or nothing as no name", () => {
    expect(cleanTensorName("  Ada  ")).toBe("Ada");
    expect(cleanTensorName("tensor")).toBeNull();
    expect(cleanTensorName("")).toBeNull();
    expect(cleanTensorName("<script>")).toBeUndefined();
    expect(cleanTensorName("x".repeat(25))).toBeUndefined();
  });
});

describe("the one chat's hello", () => {
  it("asks someone new their name first, and what to be called only once it has it", () => {
    const note = homeGreetingNote({ name: null, returning: false, latest: null, tensorName: null }, today);
    expect(note).toContain("ask their name");
    expect(note).toContain("Only that for now");
    expect(note).toContain("do not ask what they need");
    // "What should I call you, or should I keep answering to Tensor?" was once asked of someone it had just greeted by name.
    const met = homeGreetingNote({ name: "Roy", returning: false, latest: null, tensorName: null }, today);
    expect(met).toContain("give you, the assistant, a name");
    expect(met).toContain("you know they are Roy, so do not ask what to call them");
  });

  it("is written from short instructions, under the name they gave it", () => {
    expect(helloInstructions({ tensorName: "Ada" })).toContain("You are Ada");
    expect(helloInstructions({ tensorName: null }).length).toBeLessThan(1000);
  });

  it("welcomes someone back by name with their latest project", () => {
    const note = homeGreetingNote({ name: "Bola", returning: true, latest: { name: "Porfolio", updatedAt: "2026-12-14T10:00:00Z" }, tensorName: null }, today);
    expect(note).toContain("hello again, by name (Bola)");
    expect(note).toContain('"Porfolio"');
    expect(note).not.toContain("ask their name");
  });

  it("does not offer a new name once they gave one", () => {
    const note = homeGreetingNote({ name: "Bola", returning: true, latest: null, tensorName: "Ada" }, today);
    expect(note).not.toContain("rename_yourself");
  });
});

describe("the one chat's daily check-in", () => {
  it("is due once the last message is from an earlier day where they are", async () => {
    const { checkInDue } = await import("@/lib/tensor-one-chat");
    const now = new Date("2026-12-17T08:00:00Z");
    expect(checkInDue("2026-12-16T21:00:00Z", now, "Africa/Lagos")).toBe(true);
    expect(checkInDue("2026-12-17T07:30:00Z", now, "Africa/Lagos")).toBe(false);
    // Still the 16th in Los Angeles.
    expect(checkInDue("2026-12-16T21:00:00Z", new Date("2026-12-17T07:00:00Z"), "America/Los_Angeles")).toBe(false);
    expect(checkInDue(null, now, "Africa/Lagos")).toBe(false);
  });

  it("asks for a check-in in Tensor's own words, about them", async () => {
    const { dailyCheckInNote } = await import("@/lib/tensor-one-chat");
    const note = dailyCheckInNote({ name: "Bola", returning: true, latest: { name: "Porfolio", updatedAt: "2026-12-14T10:00:00Z" }, tensorName: "Tea" }, today, "Africa/Lagos");
    expect(note).toContain("Bola");
    expect(note).toContain("Porfolio");
    expect(note).toContain("in your own words");
    expect(note).toContain("Do not mention this note.]");
  });
});

describe("getting to know someone", () => {
  const roy = { name: "Roy", tensorName: null, returning: false };

  it("remembers its own hello, asks to be named, and leaves work for later", () => {
    const note = gettingToKnowNote(roy, "Hey, I'm Tensor. What's your name?", 1);
    expect(note).toContain("Hey, I'm Tensor. What's your name?");
    expect(note).toContain("ask whether they want to give you a name of their own");
    expect(note).toContain("Do not steer to work");
  });

  it("saves a name it does not have yet, and does not ask to be named again once it is", () => {
    expect(gettingToKnowNote({ ...roy, name: null }, null, 1)).toContain("save_their_name");
    expect(gettingToKnowNote({ ...roy, tensorName: "Ada" }, null, 2)).not.toContain("rename_yourself");
  });

  it("takes a name given to its own question as its own, never as theirs", () => {
    expect(gettingToKnowNote(roy, "Hello, Roy. What should I go by?", 1)).toContain("is YOUR name, not theirs");
    expect(gettingToKnowNote({ ...roy, name: null }, null, 1)).not.toContain("YOUR name");
    expect(whoseName(roy, "Ted", undefined)).toContain("rename_yourself");
    expect(whoseName(roy, "Ted", true)).toBeNull();
    expect(whoseName(roy, "roy", undefined)).toBeNull();
    expect(whoseName({ ...roy, tensorName: "Ada" }, "Ted", undefined)).toBeNull();
    expect(whoseName({ ...roy, name: null }, "Ted", undefined)).toBeNull();
    expect(whoseName(null, "Ted", undefined)).toBeNull();
  });

  it("is over after a few texts, and never treats someone who knows Tensor as a stranger", () => {
    expect(gettingToKnowNote(roy, null, 9)).toBe("");
    expect(gettingToKnowNote({ ...roy, returning: true }, null, 1)).not.toContain("only just met");
    expect(gettingToKnowNote({ ...roy, returning: true, tensorName: "Ada" }, null, 1)).toBe("");
  });

  it("keeps its notes on how to be with them trimmed and capped", () => {
    expect(cleanManner("  Playful, short.  ")).toBe("Playful, short.");
    expect(cleanManner(" ")).toBeNull();
    expect(cleanManner("x".repeat(5000))).toHaveLength(1200);
    expect(mannerLine(null)).toBe("");
    expect(mannerLine("Playful.")).toContain("Playful.");
  });
});

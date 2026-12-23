import { describe, expect, it } from "vitest";
import { capabilitiesNote, nextLesson } from "@/lib/tensor-capabilities";

describe("what Tensor knows it can do", () => {
  it("names only what the turn's tools can do, and always the app's own abilities", () => {
    const note = capabilitiesNote(["web_search", "connect_app", "work_on_computer"]);
    expect(note).toContain("live web");
    expect(note).toContain("Chowdeck");
    expect(note).toContain("websites");
    expect(note).toContain("voice mode");
    expect(note).not.toContain("Deep research");
    expect(note).not.toContain("WhatsApp: they can text you");
  });
});

describe("what to show someone next", () => {
  const now = new Date("2026-12-23T12:00:00Z");
  it("is never what they use or were shown lately, and leaves paid things for last", () => {
    const shown: Array<{ topic: string; taught_at: string }> = [];
    const plans: boolean[] = [];
    for (let next = nextLesson(["web_search"], shown, now); next; next = nextLesson(["web_search"], shown, now)) {
      shown.push({ topic: next.topic, taught_at: "2026-12-22T12:00:00Z" });
      plans.push(next.plan);
    }
    const topics = shown.map((one) => one.topic);
    expect(new Set(topics).size).toBe(topics.length);
    expect(topics).not.toContain("web");
    expect(topics).toContain("browser");
    expect(plans).toEqual([...plans].sort((a, b) => Number(a) - Number(b)));
    // Shown again after a long while.
    expect(nextLesson(["web_search"], shown, new Date("2027-03-01T12:00:00Z"))).not.toBeNull();
  });
});

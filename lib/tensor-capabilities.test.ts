import { describe, expect, it } from "vitest";
import { capabilitiesNote } from "@/lib/tensor-capabilities";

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

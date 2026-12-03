import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { researchAnnouncement } from "@/lib/tensor-research-elsewhere";

describe("researchAnnouncement", () => {
  it("posts the bottom line and a link to the whole report", () => {
    const text = researchAnnouncement({
      error: null,
      id: "run-1",
      question: "How much sleep do adults need?",
      report: "# Sleep\n\n**Bottom line:** Seven to nine hours.\n\n## Method\nLots.",
      status: "completed",
    });
    expect(text).toContain('Research done: "How much sleep do adults need?"');
    expect(text).toContain("Seven to nine hours.");
    expect(text).not.toContain("Method");
    expect(text).toContain("https://www.tensorade.app/research/run-1");
  });

  it("says when it did not finish", () => {
    expect(researchAnnouncement({ error: "The research did not finish.", id: "r", question: "Q", report: null, status: "failed" })).toBe(
      'The research on "Q" didn\'t finish: The research did not finish. Ask me again and I\'ll pick it up.',
    );
  });
});

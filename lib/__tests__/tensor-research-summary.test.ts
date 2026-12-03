import { describe, expect, it } from "vitest";
import { reportSummary } from "../tensor-research-summary";

describe("reportSummary", () => {
  it("is the bottom line section, without its heading or what follows", () => {
    const report = [
      "# Social media and teen sleep",
      "",
      "## Bottom line",
      "",
      "Late-night use hurts sleep [1].",
      "",
      "Daytime use matters little [2].",
      "",
      "## What the studies show",
      "",
      "Long detail.",
    ].join("\n");
    expect(reportSummary(report)).toBe("Late-night use hurts sleep [1].\n\nDaytime use matters little [2].");
  });

  it("keeps a bold inline bottom line's words", () => {
    const report = "# Title\n\n**Bottom line:** Bedtime phones cut sleep.\n\nMore of it here.\n\n## Detail\n\nNot this.";
    expect(reportSummary(report)).toBe("Bedtime phones cut sleep.\n\nMore of it here.");
  });

  it("falls back to the opening before the first section", () => {
    expect(reportSummary("# Title\n\nOpening words.\n\n## Section\n\nLater.")).toBe("Opening words.");
  });

  it("ends at a paragraph when the bottom line runs long", () => {
    const long = "a".repeat(1_000);
    const summary = reportSummary(`## Bottom line\n\n${long}\n\n${long}\n\n## Next`);
    expect(summary).toBe(long);
  });

  it("is the abstract of the academic version", () => {
    const report = "*Prepared with Tensor as a research foundation.*\n\n# A review\n\n## Abstract\n\nThis review finds a small effect.\n\n## 1. Introduction\n\nNot this.";
    expect(reportSummary(report)).toBe("This review finds a small effect.");
  });

  it("says something when there is nothing to summarise", () => {
    expect(reportSummary("")).toMatch(/full report/);
  });
});

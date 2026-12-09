import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { pushBody } from "@/lib/tensor-push";

describe("what a notification shows of a message", () => {
  it("is its plain start, one line, without Markdown or quotes", () => {
    expect(pushBody("> your question\n\n**Done.** The site is up at [marlow](https://x.y).")).toBe("Done. The site is up at marlow.");
    expect(pushBody("a ".repeat(200)).length).toBeLessThanOrEqual(160);
    expect(pushBody("```\ncode\n```")).toBe("");
  });
});

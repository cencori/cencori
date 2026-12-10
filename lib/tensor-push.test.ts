import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { faceUrlFor, pushBody } from "@/lib/tensor-push";

describe("what a notification shows of a message", () => {
  it("is its plain start, one line, without Markdown or quotes", () => {
    expect(pushBody("> your question\n\n**Done.** The site is up at [marlow](https://x.y).")).toBe("Done. The site is up at marlow.");
    expect(pushBody("a ".repeat(200)).length).toBeLessThanOrEqual(160);
    expect(pushBody("```\ncode\n```")).toBe("");
  });

  it("knows a bot's face as a picture: its chosen one, its starting one, or Tensor's", () => {
    expect(faceUrlFor({ id: "b1", kind: "bot", avatar: { person: "Woman", tone: "Medium-Dark", background: "#ffd6a5" } })).toBe(
      "https://www.tensorade.app/api/face/avatar?person=Woman&tone=Medium-Dark&bg=%23ffd6a5",
    );
    expect(faceUrlFor({ id: "b2", kind: "bot", avatar: null })).toBe("https://www.tensorade.app/api/face/avatar?seed=b2");
    expect(faceUrlFor({ id: "t", kind: "tensor", avatar: null })).toBe("https://www.tensorade.app/api/face/avatar?tensor=1");
  });
});

import { describe, expect, it } from "vitest";
import { noDashes, noDashesStreaming } from "@/lib/tensor-no-dashes";

describe("no em dashes", () => {
  it("mends em and en dashes used as a pause into commas", () => {
    expect(noDashes("Yeah, of course — chatting doesn't block anything.")).toBe("Yeah, of course, chatting doesn't block anything.");
    expect(noDashes("Morning—what's on your mind?")).toBe("Morning, what's on your mind?");
    expect(noDashes("Nice – I'm all yours.")).toBe("Nice, I'm all yours.");
  });
  it("leaves code alone, and a dash starting a line becomes a list dash", () => {
    expect(noDashes("Run `a — b` now — then wait")).toBe("Run `a — b` now, then wait");
    expect(noDashes("```\nx — y\n```")).toBe("```\nx — y\n```");
    expect(noDashes("Two things:\n— one\n— two")).toBe("Two things:\n- one\n- two");
  });
  it("mends a streamed piece, but not inside code", () => {
    expect(noDashesStreaming(" — then", "Done")).toBe(", then");
    expect(noDashesStreaming("x — y", "```\n")).toBe("x — y");
  });
});

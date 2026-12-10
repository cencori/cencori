import { describe, expect, it } from "vitest";
import { glanceText } from "@/lib/tensor-chat-reads";

describe("a conversation at a glance", () => {
  it("shows a message's start plain, on one line, without its quote or marks", () => {
    expect(glanceText("> Thank*\n\nYou're **welcome**. See [the site](https://x.y).")).toBe("You're welcome. See the site.");
    expect(glanceText("x ".repeat(200)).length).toBeLessThanOrEqual(140);
  });
});

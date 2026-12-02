import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { afterWords, plainChatInstructions } from "@/lib/tensor-chats";

describe("A plain chat's answer around a tool call", () => {
  it("leaves a tool's result as it is when nothing was written before the call", () => {
    expect(afterWords({ saved: true }, "")).toEqual({ saved: true });
    expect(afterWords({ saved: true }, "  \n")).toEqual({ saved: true });
  });

  it("reminds the model its words are on screen, so it does not answer twice (seen 2026-12-01)", () => {
    const said = "You're an engineer, a deep-tech founder.";
    expect(afterWords({ saved: true }, said)).toMatchObject({ saved: true, shown: expect.stringContaining("Do not answer again") });
    expect(afterWords([1, 2], said)).toMatchObject({ result: [1, 2], shown: expect.any(String) });
    expect(afterWords(null, said)).toMatchObject({ result: null });
  });

  it("fixes a correction with correct_memory, not by saving one more note", () => {
    expect(plainChatInstructions([], new Date("2026-12-01T10:00:00Z"))).toContain("fix it with correct_memory");
  });

  it("tells the model never to answer again after a tool", () => {
    expect(plainChatInstructions([], new Date("2026-12-01T10:00:00Z"))).toContain("never answer again after a tool");
  });
});

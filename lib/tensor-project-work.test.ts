import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { chatWorkFor, workPrompt } from "@/lib/tensor-project-work";

describe("who has Tensor's long work in classic chats", () => {
  const before = process.env.TENSOR_CHAT_WORK;
  afterEach(() => {
    if (before === undefined) delete process.env.TENSOR_CHAT_WORK;
    else process.env.TENSOR_CHAT_WORK = before;
  });

  it("everyone when it is on for all", async () => {
    process.env.TENSOR_CHAT_WORK = "all";
    expect(await chatWorkFor("someone")).toBe(true);
  });

  it("nobody when it is off", async () => {
    process.env.TENSOR_CHAT_WORK = "off";
    expect(await chatWorkFor("someone")).toBe(false);
  });
});

describe("what work on a project is told", () => {
  it("how to publish, that a push does not, and to look at the live site", () => {
    const prompt = workPrompt("Add the gallery and publish it.", "Shop");
    expect(prompt).toContain("node /data/home/tools/tensor.mjs publish");
    expect(prompt).toContain("a git push does not publish");
    expect(prompt).toContain("fetch the live address");
    expect(prompt.endsWith("Add the gallery and publish it.")).toBe(true);
  });
});

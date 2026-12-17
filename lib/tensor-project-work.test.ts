import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { chatWorkFor } from "@/lib/tensor-project-work";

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

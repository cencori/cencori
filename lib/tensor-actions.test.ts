import { beforeEach, describe, expect, it, vi } from "vitest";

const SECRET = "test-secret-for-actions-0123456789";

vi.mock("@/lib/tensor-cloud", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tensor-cloud")>();
  return { ...actual, readTensorCloudConfig: () => ({ taskTokenSecret: SECRET }) };
});

import { signActingToken, verifyActingToken } from "@/lib/tensor-cloud";
import { doAction, listActions } from "@/lib/tensor-actions";

/** The conversation's newest message from them, as the confirmation reads it. */
let latest = "message-1";
const admin = {
  from: () => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => ({ data: { id: latest } }),
    };
    return chain;
  },
} as never;

describe("acting tokens", () => {
  it("hold for the person they were made for, and only while fresh", () => {
    const now = 1_000_000;
    const token = signActingToken("user-1", SECRET, now);
    expect(verifyActingToken(token, SECRET, now + 60)).toBe("user-1");
    expect(verifyActingToken(token, SECRET, now + 121)).toBeNull();
    expect(verifyActingToken(token, "another-secret-entirely-0000000000", now)).toBeNull();
    expect(verifyActingToken(token.replace("tac_", "tch_"), SECRET, now)).toBeNull();
  });
});

describe("tensor actions", () => {
  beforeEach(() => {
    latest = "message-1";
  });

  it("lists actions by area, saying which ask first", () => {
    const memory = listActions("memory");
    expect(memory.map((one) => one.name)).toEqual(["memory.list", "memory.forget", "memory.switch"]);
    expect(memory.find((one) => one.name === "memory.forget")?.asks_first).toBe(true);
    expect(listActions().some((one) => one.name === "project.quality")).toBe(true);
  });

  it("refuses an unknown action, and one missing what it needs", async () => {
    expect(await doAction(admin, "user-1", "chat-1", { action: "billing.cancel" })).toHaveProperty("error");
    expect((await doAction(admin, "user-1", "chat-1", { action: "project.quality", input: { project: "Nigeria" } })).error).toMatch(/on/);
  });

  it("waits for their yes before an action that asks first, and only in a later message", async () => {
    const asked = await doAction(admin, "user-1", "chat-1", { action: "memory.forget", input: { memory: "mem_x" } });
    expect(asked.asks_first).toBe(true);
    const confirm = asked.confirm as string;

    // In the same turn, before they have written: not done.
    expect((await doAction(admin, "user-1", "chat-1", { confirm })).error).toMatch(/not answered/);
    // In another conversation, or altered: not done.
    latest = "message-2";
    expect((await doAction(admin, "user-1", "chat-2", { confirm })).error).toMatch(/does not hold/);
    expect((await doAction(admin, "user-1", "chat-1", { confirm: `${confirm.slice(0, -2)}xx` })).error).toMatch(/does not hold/);
  });
});

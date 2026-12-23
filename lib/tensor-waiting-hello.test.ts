import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const post = vi.fn(async () => new Response(`${JSON.stringify({ type: "done", message: { id: "m", content: "Hey!" } })}\n`));
vi.mock("@/app/api/tensor/chats/[chatId]/messages/route", () => ({ POST: post }));
vi.mock("@/lib/tensor-cloud", async (real) => ({ ...(await real<typeof import("@/lib/tensor-cloud")>()), readTensorCloudConfig: () => ({ taskTokenSecret: "x".repeat(48) }) }));

const { helloWaiting } = await import("@/lib/tensor-check-ins");
const { dailyCheckInNote, homeGreetingNote } = await import("@/lib/tensor-one-chat");

const adminWith = (rows: { said?: boolean; off?: boolean }) =>
  ({
    from: (table: string) => {
      const data = table === "tensor_chat_messages" ? (rows.said ? { id: "m" } : null) : { check_ins_off: rows.off ?? false };
      const query = { select: () => query, eq: () => query, limit: () => query, maybeSingle: async () => ({ data, error: null }) };
      return query;
    },
  }) as never;

const known = { name: null, returning: true, latest: null, tensorName: null };

describe("Tensor's hello, waiting in Units", () => {
  beforeEach(() => post.mockClear());

  it("is written once, however many pages ask", async () => {
    await Promise.all([helloWaiting(adminWith({}), "a", "c"), helloWaiting(adminWith({}), "a", "c")]);
    await helloWaiting(adminWith({}), "a", "c");
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("is not written over a conversation, nor for someone who asked not to be texted", async () => {
    await helloWaiting(adminWith({ said: true }), "b", "c");
    await helloWaiting(adminWith({ off: true }), "d", "c");
    expect(post).not.toHaveBeenCalled();
  });

  it("knows whether they are there to read it", () => {
    expect(homeGreetingNote(known, new Date(), true)).toContain("have not opened this conversation yet");
    expect(homeGreetingNote({ ...known, returning: false }, new Date())).toContain("They just arrived");
  });

  it("introduces itself and offers the naming when a daily text is the first thing there", () => {
    const context = { mode: "morning" as const, explored: [], recent: [], firstHere: true };
    expect(dailyCheckInNote(known, new Date(), "Africa/Lagos", context)).toMatch(/introduce it before anything else[\s\S]*rename_yourself/);
    expect(dailyCheckInNote({ ...known, tensorName: "Ada" }, new Date(), "Africa/Lagos", context)).not.toContain("rename_yourself");
  });
});

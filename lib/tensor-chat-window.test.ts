import { describe, expect, it } from "vitest";
import { contextMessages, leftOutOfContext } from "@/lib/tensor-chats";

const say = (index: number) => ({ role: (index % 2 ? "assistant" : "user") as "user" | "assistant", content: `message ${index}`, status: "complete" as const });

describe("the conversation's window", () => {
  it("leaves nothing out of a short conversation", () => {
    const messages = Array.from({ length: 6 }, (_, index) => say(index));
    expect(leftOutOfContext(messages)).toBe(0);
    expect(contextMessages(messages)).toHaveLength(6);
  });

  it("says how many of the oldest fell out of a long one", () => {
    const messages = Array.from({ length: 50 }, (_, index) => say(index));
    expect(leftOutOfContext(messages)).toBe(10);
    expect(contextMessages(messages)[0]?.content).toBe("message 10");
  });

  it("counts empty messages at the start as nothing left out", () => {
    const messages = [{ role: "user" as const, content: "", status: "complete" as const }, ...Array.from({ length: 4 }, (_, index) => say(index))];
    expect(leftOutOfContext(messages)).toBe(0);
  });
});

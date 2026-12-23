import { describe, expect, it } from "vitest";
import { readStream } from "@/lib/tensor-chats-stream";

const body = (deltas: unknown[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const delta of deltas) controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`));
      controller.close();
    },
  });

describe("a chat's streamed answer", () => {
  it("gives the model's thinking apart from its words", async () => {
    const events = [];
    for await (const event of readStream(body([{ reasoning_content: "They said hello." }, { content: "Hey!" }]), new AbortController().signal)) events.push(event);
    expect(events).toEqual([{ kind: "thought", text: "They said hello." }, { kind: "text", text: "Hey!" }]);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { gatherSteps, STEPS_KEPT, type WorkStep } from "@/lib/tensor-work-steps";

const said = (method: string, item: Record<string, unknown>) => ({ method, params: { item, threadId: "t", turnId: "u" } });

describe("the steps of work, for its chat", () => {
  let kept: WorkStep[][];
  beforeEach(() => {
    vi.useFakeTimers();
    kept = [];
  });
  afterEach(() => vi.useRealTimers());
  const gather = (before?: WorkStep[]) => gatherSteps(async (steps) => void kept.push(steps), before);

  it("keeps a step once, as it last was, and none of what a command printed or a file holds", async () => {
    const steps = gather();
    steps.hear(said("item/started", { type: "commandExecution", id: "c1", command: "python total.py", status: "inProgress", exitCode: null }));
    steps.hear(said("item/completed", { type: "commandExecution", id: "c1", command: "python total.py", status: "completed", exitCode: 0, aggregatedOutput: "private" }));
    steps.hear(said("item/completed", { type: "fileChange", id: "f1", status: "completed", changes: [{ path: "/data/repo/a.py", kind: { type: "add" }, diff: "+private" }] }));
    steps.hear(said("item/completed", { type: "agentMessage", id: "m1", text: " Adding it up. " }));
    steps.hear(said("item/completed", { type: "reasoning", id: "r1", text: "private" }));
    steps.hear({ method: "item/agentMessage/delta", params: { delta: "x" } });
    await steps.end();
    expect(kept).toEqual([[
      { type: "commandExecution", id: "c1", command: "python total.py", status: "completed", exitCode: 0 },
      { type: "fileChange", id: "f1", status: "completed", changes: [{ path: "/data/repo/a.py", kind: { type: "add" } }] },
      { type: "agentMessage", id: "m1", text: "Adding it up." },
    ]]);
  });

  it("saves now and then rather than at every step, goes on from what was kept, and holds the newest", async () => {
    const steps = gather([{ type: "agentMessage", id: "old", text: "Before the restart" }]);
    steps.hear(said("item/completed", { type: "agentMessage", id: "m0", text: "0" }));
    steps.hear(said("item/completed", { type: "agentMessage", id: "m1", text: "1" }));
    expect(kept).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(kept.map((one) => one.map((step) => step.id))).toEqual([["old", "m0", "m1"]]);
    for (let i = 2; i < 200; i += 1) steps.hear(said("item/completed", { type: "agentMessage", id: `m${i}`, text: String(i) }));
    await steps.end();
    expect(kept).toHaveLength(2);
    expect(kept[1]).toHaveLength(STEPS_KEPT);
    expect(kept[1]!.at(-1)!.id).toBe("m199");
  });

  it("says which file a step opened for them", async () => {
    const steps = gather();
    const show = (id: string, path: string, exitCode = 0) => steps.hear(said("item/completed", { type: "commandExecution", id, command: "node tensor.mjs show", exitCode, aggregatedOutput: `tensor-show:${JSON.stringify({ path })}\nIt opens beside the chat.` }));
    show("a", "/data/repo/Ledger.xlsx");
    show("b", "/etc/passwd");
    show("c", "/data/repo/Gone.xlsx", 1);
    await steps.end();
    expect(kept[0]!.map((step) => (step as { shows?: string }).shows)).toEqual(["Ledger.xlsx", undefined, undefined]);
  });

  it("hides keys on a command's line", async () => {
    const steps = gather();
    for (const [id, command] of Object.entries({ a: "curl -H 'Authorization: Bearer abc123456' x.com", b: "API_KEY=sk_live_123456 node a.js", c: "git clone https://me:hunter22@x.com/r", d: "tool --token abcdef123", e: "python keyboard.py report" })) steps.hear(said("item/started", { type: "commandExecution", id, command }));
    await steps.end();
    const commands = kept[0]!.map((step) => (step as { command: string }).command);
    expect(commands.join("\n")).not.toMatch(/abc123456|sk_live|hunter22|abcdef123/);
    expect(commands[4]).toBe("python keyboard.py report");
  });
});

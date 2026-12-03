import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/tensor-helper-call", () => ({ serverChatCall: vi.fn() }));
vi.mock("@/lib/tensor-chat-web", () => ({ readPage: vi.fn(), searchTheWeb: vi.fn() }));
vi.mock("@/lib/tensor-memory", () => ({ answerMemoryNote: vi.fn(), readChat: vi.fn(), rememberFact: vi.fn(async () => ({ ok: true, id: "m" })), searchChats: vi.fn(async () => []) }));
vi.mock("@/lib/tensor-research-begin", () => ({ beginResearch: vi.fn(async () => ({ ok: true, runId: "run-1" })) }));

import { answerInRoom, roomChatInstructions, type RoomChatInput } from "@/lib/tensor-room-chat";
import { rememberFact } from "@/lib/tensor-memory";
import { beginResearch } from "@/lib/tensor-research-begin";

const input: RoomChatInput = {
  author: "Bola Banjo",
  elsewhere: "dayroom:inst:room:1",
  isOwner: true,
  memory: "",
  message: "who won the match last night?",
  owner: "Bola Banjo",
  projects: [{ id: "p1", name: "Paystack" }],
  thread: [],
  userId: "u1",
  where: "#studio in the Cencori workspace",
};

const call = (name: string, args: Record<string, unknown>) => ({ content: null, tool_calls: [{ function: { arguments: JSON.stringify(args), name }, id: `c-${name}`, type: "function" as const }] });

function deps(replies: unknown[]) {
  const finish = vi.fn(async () => undefined);
  const seen: unknown[][] = [];
  return {
    finish,
    seen,
    overrides: {
      call: vi.fn(async (messages: unknown[], tools: Array<{ function: { name: string } }>) => {
        seen.push(tools.map((tool) => tool.function.name));
        return replies.shift() as never;
      }),
      read: vi.fn(async () => ({ content: "page", title: "T", url: "https://x" })),
      reserve: vi.fn(async () => ({ allowed: true, finish })),
      search: vi.fn(async () => ({ results: [{ snippet: "Arsenal won 2-1", title: "Match", url: "https://news" }] })),
    },
  };
}

describe("answerInRoom", () => {
  it("searches the web, then answers, and closes the turn", async () => {
    const d = deps([call("web_search", { query: "match last night" }), { content: "Arsenal won 2-1 ([Match](https://news))." }]);
    expect(await answerInRoom({} as never, input, d.overrides)).toEqual({ kind: "say", text: "Arsenal won 2-1 ([Match](https://news))." });
    expect(d.overrides.search).toHaveBeenCalledWith(1, "match last night");
    expect(d.finish).toHaveBeenCalled();
  });

  it("chooses the project they named, and leaves work for the project", async () => {
    expect(await answerInRoom({} as never, { ...input, message: "the paystack one" }, deps([call("use_project", { project: "paystack" })]).overrides)).toMatchObject({
      kind: "use",
      project: { id: "p1" },
    });
    expect(await answerInRoom({} as never, { ...input, message: "fix the footer" }, deps([call("start_work", {})]).overrides)).toEqual({ kind: "work" });
  });

  it("starts research that reports in this thread", async () => {
    const d = deps([call("deep_research", { brief: "b", question: "How much sleep?" }), { content: "Started researching that." }]);
    expect(await answerInRoom({} as never, input, d.overrides)).toEqual({ kind: "say", text: "Started researching that." });
    expect(vi.mocked(beginResearch).mock.calls[0][2]).toEqual({ id: "dayroom:inst:room:1", kind: "elsewhere" });
  });

  it("gives memory tools only to the owner", async () => {
    const teammate = deps([call("remember", { fact: "Bola likes tea" }), { content: "ok" }]);
    await answerInRoom({} as never, { ...input, author: "Ada", isOwner: false }, teammate.overrides);
    expect(teammate.seen[0]).not.toContain("remember");
    expect(vi.mocked(rememberFact)).not.toHaveBeenCalled();
    expect(roomChatInstructions({ ...input, author: "Ada", isOwner: false }, new Date())).toMatch(/keep anything personal about them to yourself/);

    const owner = deps([call("remember", { fact: "Bola likes tea" }), { content: "NONE" }]);
    expect(await answerInRoom({} as never, input, owner.overrides)).toEqual({ kind: "nothing" });
    expect(vi.mocked(rememberFact)).toHaveBeenCalled();
  });

  it("says so when the plan is used up", async () => {
    const d = deps([]);
    d.overrides.reserve = vi.fn(async () => ({ allowed: false, finish: d.finish }));
    expect(await answerInRoom({} as never, input, d.overrides)).toMatchObject({ kind: "say", text: expect.stringMatching(/allowance/) });
  });
});

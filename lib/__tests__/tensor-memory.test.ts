import { describe, expect, it } from "vitest";
import { anyOf, elsewhereThread, parseNoteReply, projectScopeKey, readChat, searchChats, snippetOf, sortFacts } from "@/lib/tensor-memory";

describe("Tensor memory", () => {
  it("sorts tagged facts into the person's and the project's", () => {
    const facts = [
      { content: "[you] Prefers pnpm over npm.", importance: 0.8 },
      { content: "[project] The bakery site uses terracotta and cream.", importance: 0.7 },
      { content: "Works in Lagos.", importance: 0.6 },
    ];
    expect(sortFacts(facts, true)).toEqual({
      you: [
        { content: "Prefers pnpm over npm.", importance: 0.8 },
        { content: "Works in Lagos.", importance: 0.6 },
      ],
      project: [{ content: "The bakery site uses terracotta and cream.", importance: 0.7 }],
    });
  });

  it("keeps project facts as the person's in a plain chat", () => {
    const sorted = sortFacts([{ content: "[project] Building a bakery site.", importance: 0.7 }], false);
    expect(sorted.project).toEqual([]);
    expect(sorted.you).toEqual([{ content: "Building a bakery site.", importance: 0.7 }]);
  });

  it("drops a tag with nothing after it", () => {
    expect(sortFacts([{ content: "[you]  ", importance: 0.9 }], true)).toEqual({ you: [], project: [] });
  });

  it("searches any of the meaningful words when all of them find nothing", () => {
    expect(anyOf("What did we decide about the bakery colours?")).toBe("decide or bakery or colours");
    expect(anyOf("the and")).toBe("");
  });

  it("shows the part of a turn around what was searched for", () => {
    const text = `${"intro ".repeat(80)}we picked terracotta for the hero ${"tail ".repeat(80)}`;
    const snippet = snippetOf(text, "terracotta");
    expect(snippet).toContain("terracotta");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.length).toBeLessThanOrEqual(224);
  });

  it("reads a conversation held elsewhere (a Quality thread) by its own id, like a chat", async () => {
    const id = elsewhereThread("quality", "9f21f136-7a9c-4326-bf15-98bcfcdbbb63");
    expect(id).toBe("quality:9f21f136-7a9c-4326-bf15-98bcfcdbbb63");
    const turns = [
      { answer: "Done, Roy: it's live.", created_at: "2026-12-01T10:01:00Z", prompt: "In a comment thread on Home:\nBola: add my LinkedIn", task_id: "task_1", thread_id: id },
    ];
    const asked: Array<[string, unknown]> = [];
    const chain = (rows: unknown[]) => {
      const self: Record<string, unknown> = {
        eq: (column: string, value: unknown) => (asked.push([column, value]), self),
        limit: async () => ({ data: rows }),
        maybeSingle: async () => ({ data: { project_name: "Porfolio" } }),
        order: () => self,
        select: () => self,
      };
      return self;
    };
    const admin = { from: (table: string) => chain(table === "tensor_memory_turns" ? turns : []) } as never;
    const chat = await readChat(admin, { chatId: id, userId: "user_1" });
    expect(chat).toEqual({
      project: "Porfolio",
      title: "Conversation in the comments on the live site (Quality)",
      turns: [{ answer: "Done, Roy: it's live.", at: "2026-12-01T10:01:00Z", prompt: "In a comment thread on Home:\nBola: add my LinkedIn" }],
    });
    expect(asked).toEqual(expect.arrayContaining([["user_id", "user_1"], ["thread_id", id]]));
    // Anything else that is not a chat id is still nothing.
    expect(await readChat(admin, { chatId: "elsewhere:1", userId: "user_1" })).toBeNull();
  });

  it("keys a project's facts by its task", () => {
    expect(projectScopeKey("abc")).toBe("tensor-project-abc");
  });
});

describe("Waking a sandbox", () => {
  const fly = (image: string) => {
    const calls: unknown[][] = [];
    return {
      calls,
      get: async (id: string) => {
        calls.push(["get", id]);
        return { ok: true as const, value: { id, state: "stopped", region: "jnb", config: { image, env: { A: "1" } } } };
      },
      update: async (id: string, request: unknown) => {
        calls.push(["update", id, request]);
        return { ok: true as const, value: { id, state: "stopped", region: "jnb" } };
      },
      start: async (id: string) => {
        calls.push(["start", id]);
        return { ok: true as const, value: {} };
      },
    };
  };

  it("moves a machine made from an older image to the current one, then starts it", async () => {
    const { startSandbox } = await import("@/lib/tensor-cloud-tasks");
    const old = fly("registry.fly.io/tensor-sandbox:old");
    await startSandbox(old, "registry.fly.io/tensor-sandbox:new", "m1");
    expect(old.calls).toEqual([
      ["get", "m1"],
      ["update", "m1", { config: { image: "registry.fly.io/tensor-sandbox:new", env: { A: "1" } }, skipLaunch: true }],
      ["start", "m1"],
    ]);
  });

  it("only starts a machine already on the current image", async () => {
    const { startSandbox } = await import("@/lib/tensor-cloud-tasks");
    const current = fly("registry.fly.io/tensor-sandbox:new");
    await startSandbox(current, "registry.fly.io/tensor-sandbox:new", "m1");
    expect(current.calls).toEqual([["get", "m1"], ["start", "m1"]]);
  });
});

describe("parseNoteReply", () => {
  it("reads the reply, the facts to save and the ids to forget, inside a code fence too", () => {
    const raw = '```json\n{"reply":"Updated.","remember":["Cencori was founded in November 2025."," "],"forget":["mem_1"]}\n```';
    expect(parseNoteReply(raw)).toEqual({ reply: "Updated.", remember: ["Cencori was founded in November 2025."], forget: ["mem_1"] });
  });
  it("gives nothing for a reply that is not JSON", () => {
    expect(parseNoteReply("Sure, done!")).toBeNull();
  });
});

describe("searching and reading their chats", () => {
  const turn = (id: string, chat: string, prompt: string, day: number) => ({ id, plain_chat_id: chat, task_id: null, thread_id: null, prompt, answer: "ok", created_at: `2026-12-${String(day).padStart(2, "0")}T09:00:00Z` });
  const chain = (rows: unknown[], one: unknown = null) => {
    const self: Record<string, unknown> = { then: (done: (value: unknown) => void) => done({ data: rows }), maybeSingle: async () => ({ data: one }) };
    for (const step of ["select", "eq", "in", "order", "textSearch"]) self[step] = () => self;
    self.limit = (most: number) => chain(rows.slice(0, most), one);
    // The two sides of the turn it is read around.
    self.lte = (_: string, at: string) => chain((rows as { created_at: string }[]).filter((row) => row.created_at <= at).sort((a, b) => b.created_at.localeCompare(a.created_at)));
    self.gt = (_: string, at: string) => chain((rows as { created_at: string }[]).filter((row) => row.created_at > at).sort((a, b) => a.created_at.localeCompare(b.created_at)));
    return self;
  };
  const turns = [turn("3", "main", "generator noise at the party", 20), turn("2", "main", "Mantrac generator quote is 780k per MW", 10), turn("1", "ch", "a quote from a book", 5)];
  const admin = {
    from: (table: string) =>
      table === "tensor_memory_turns" ? chain(turns)
      : table === "user_profiles" ? chain([], { home_chat_id: "main" })
      : chain([{ id: "main", title: "Tensor", channel_icon: null }, { id: "ch", title: "Books", channel_icon: "📚" }], { id: "main", title: "Tensor" }),
  } as never;

  it("puts the closest match first, not the newest, and names the chats as they know them", async () => {
    const [first, second] = await searchChats(admin, { userId: "u", query: "Mantrac generator quote", limit: 6 });
    expect(first).toMatchObject({ chatId: "main", title: "Main chat" });
    expect(first!.snippet).toContain("780k per MW");
    expect(first!.more?.[0]?.snippet).toContain("party");
    expect(second).toMatchObject({ title: "Channel: Books" });
  });

  it("reads a long chat around what is being looked for", async () => {
    const id = "9f21f136-7a9c-4326-bf15-98bcfcdbbb63";
    const read = await readChat(admin, { userId: "u", chatId: id, about: "Mantrac quote", turns: 2 });
    expect(read!.turns.map((one) => one.prompt)).toEqual(["Mantrac generator quote is 780k per MW", "generator noise at the party"]);
  });
});

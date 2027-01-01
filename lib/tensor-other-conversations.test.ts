import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
let remembers = true;
vi.mock("@/lib/tensor-memory", async () => ({ anyOf: (text: string) => text.split(/\W+/).filter((word) => word.length > 3).join(" or "), memoryEnabled: async () => remembers }));

const { exchangesOf, otherConversations } = await import("@/lib/tensor-other-conversations");
const { bestPart, nearest, wantedFrom } = await import("@/lib/tensor-relevance");

type Said = { chat_id: string; role: string; content: string; created_at: string };
const at = (minute: number) => new Date(Date.UTC(2026, 11, 28, 9, minute)).toISOString();
const channel = (id: string, name: string) => ({ id, name, icon: "💬", role: null, avatar: null, createdAt: at(0), updatedAt: at(0) });
const arcie = channel("arcie", "Arcie Industries");
const research = channel("research", "Research");

/** The tables it reads, with every filter asked of them kept. */
function database(messages: Said[], turns: object[] = [], wait = 0) {
  const asked: Array<[string, string, unknown]> = [];
  const from = (table: string) => {
    let chat = "";
    let most = 1000;
    const read: Record<string, unknown> = {
      select: () => read, order: () => read, in: (column: string, value: unknown) => (asked.push([table, column, value]), read),
      textSearch: (_: string, words: string) => (asked.push([table, "words", words]), read),
      eq: (column: string, value: string) => (asked.push([table, column, value]), column === "chat_id" && (chat = value), read),
      limit: (count: number) => ((most = count), read),
      maybeSingle: async () => ({ data: { home_chat_id: "main" } }),
      then: (done: (value: unknown) => void) =>
        void setTimeout(() => done({ data: table === "tensor_chat_messages" ? messages.filter((one) => one.chat_id === chat).reverse().slice(0, most) : turns }), wait),
    };
    return read;
  };
  return { asked, admin: { from } as never };
}

const main: Said[] = [
  { chat_id: "main", role: "user", content: "Mantrac quoted $780k per MW for the gas generators, lead time 26 weeks", created_at: at(1) },
  { chat_id: "main", role: "assistant", content: "Noted. That puts the 10MW plant at $7.8M before switchgear.", created_at: at(2) },
  ...Array.from({ length: 30 }, (_, index) => ({ chat_id: "main", role: index % 2 ? "assistant" : "user", content: index % 2 ? "Dinner at eight works." : "Book dinner with Ada", created_at: at(3 + index) })),
];

beforeEach(() => void (remembers = true));

describe("their other conversations", () => {
  it("brings what was said in the main chat into a channel, past newer talk of other things", async () => {
    const { admin } = database(main);
    const note = await otherConversations(admin, { userId: "u", here: { id: "arcie", channel: arcie }, channels: [arcie], prompt: "What did the generator quote come to?", before: [] });
    expect(note).toContain("$780k per MW");
    expect(note).toContain("$7.8M");
    expect(note.split("close to what you are talking about")[1]).not.toContain("Book dinner");
  });

  it("follows a short question by what was being said before it", async () => {
    const { admin } = database(main);
    const note = await otherConversations(admin, { userId: "u", here: { id: "arcie", channel: arcie }, channels: [arcie], prompt: "and how long?", before: [{ content: "Let's get the Mantrac generators ordered" }] });
    expect(note).toContain("26 weeks");
  });

  it("reads a channel from the main chat and from another channel, and never the one it is in", async () => {
    const said: Said[] = [
      { chat_id: "research", role: "user", content: "The Wobbe index for the Shell gas is 49", created_at: at(1) },
      { chat_id: "arcie", role: "user", content: "Wobbe index needed here", created_at: at(2) },
    ];
    for (const here of [{ id: "main", channel: null }, { id: "arcie", channel: arcie }]) {
      const { admin, asked } = database(said);
      const note = await otherConversations(admin, { userId: "u", here, channels: [arcie, research], prompt: "what is the wobbe index?", before: [] });
      expect(note).toContain('Channel "Research"');
      expect(note).toContain("is 49");
      expect(asked.filter(([table, column]) => table === "tensor_chat_messages" && column === "chat_id").map(([, , id]) => id)).not.toContain(here.id);
      // Theirs alone, in every table read.
      expect(asked.filter(([table, column]) => table === "tensor_chat_messages" && column === "user_id").every(([, , id]) => id === "u")).toBe(true);
    }
  });

  it("finds what is older than the messages it reads", async () => {
    const { admin } = database(main, [{ plain_chat_id: "main", prompt: "The land at Sango costs 40 million naira", answer: "Noted, freehold.", created_at: "2026-10-01T09:00:00Z" }]);
    const note = await otherConversations(admin, { userId: "u", here: { id: "arcie", channel: arcie }, channels: [arcie], prompt: "how much was the Sango land", before: [] });
    expect(note).toContain("40 million naira");
    expect(note).toContain("2026-10-01");
  });

  it("only says where the others stand when nothing in them bears on this", async () => {
    const { admin } = database(main);
    const note = await otherConversations(admin, { userId: "u", here: { id: "arcie", channel: arcie }, channels: [arcie], prompt: "Translate bonjour", before: [] });
    expect(note).toContain("Where each one stands");
    expect(note).not.toContain("close to what you are talking about");
  });

  it("stays small, however much was said", async () => {
    const long = Array.from({ length: 200 }, (_, index) => ({ chat_id: "main", role: index % 2 ? "assistant" : "user", content: `generator ${index} `.repeat(400), created_at: at(index) }));
    const { admin } = database(long);
    const note = await otherConversations(admin, { userId: "u", here: { id: "arcie", channel: arcie }, channels: [arcie], prompt: "generator", before: [] });
    expect(note.length).toBeLessThan(7000);
  });

  it("says nothing with memory off, with no other conversation, or when reading is slow", async () => {
    const ask = (admin: never, channels = [arcie]) => otherConversations(admin, { userId: "u", here: { id: "main", channel: null }, channels, prompt: "generator", before: [] });
    expect(await ask(database(main).admin, [])).toBe("");
    expect(await ask(database([{ ...main[0]!, chat_id: "arcie" }], [], 1500).admin)).toBe("");
    remembers = false;
    expect(await ask(database([{ ...main[0]!, chat_id: "arcie" }]).admin)).toBe("");
  });

  it("takes several texts in a row as one, and keeps what Tensor said on its own", () => {
    const said = (role: string, content: string) => ({ role, content, created_at: at(1) });
    expect(exchangesOf("c", [said("assistant", "Morning"), said("user", "a"), said("user", "b"), said("assistant", "c"), said("assistant", "d")]).map(({ them, you }) => [them, you])).toEqual([
      ["", "Morning"],
      ["a\nb", "c"],
      ["", "d"],
    ]);
  });
});

describe("how near something is", () => {
  it("puts the rare word above the common one, whatever its ending", () => {
    const items = ["we met the team today", "we met the team again", "the turbine was quoted"];
    expect(nearest(wantedFrom("team quotes on turbines"), items, (one) => one)[0]!.item).toBe("the turbine was quoted");
  });
  it("cuts to the part that matches", () => {
    const part = bestPart(`${"intro ".repeat(100)}the Wobbe index is 49 ${"tail ".repeat(100)}`, wantedFrom("wobbe index"), 120);
    expect(part).toContain("Wobbe index is 49");
    expect(part.length).toBeLessThanOrEqual(122);
  });
});

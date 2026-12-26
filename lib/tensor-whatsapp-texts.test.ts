import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
let controller: ReadableStreamDefaultController<Uint8Array>;
let refuse: Response | null = null;
vi.mock("@/app/api/tensor/chats/[chatId]/messages/route", () => ({
  POST: async (request: Request) => (asked.push(await request.json()), refuse) ?? new Response(new ReadableStream<Uint8Array>({ start: (one) => void (controller = one) })),
}));
vi.mock("@/lib/tensor-cloud", async (real) => ({ ...(await real<typeof import("@/lib/tensor-cloud")>()), readTensorCloudConfig: () => ({ taskTokenSecret: "x".repeat(48) }) }));
const sent: Array<{ text: string; replyTo?: string }> = [];
const asked: Array<{ content: string; lostReply?: boolean }> = [];
/** What was said there, by its id. */
const kept = new Map<string, { text: string; phone: string; user_id: string }>();
const typing = vi.fn(async () => undefined);
vi.mock("@/lib/channels/whatsapp", () => ({
  markReadAndTyping: typing,
  sendText: async (_c: unknown, _t: string, _to: string, text: string, replyTo?: string, onSent?: (id: string, body: string) => unknown) => {
    sent.push({ text, replyTo });
    await onSent?.(`out${sent.length}`, text);
  },
  sendReaction: vi.fn(async () => undefined),
}));
vi.mock("@/lib/tensor-bots", () => ({ botsPreviewFor: async () => false }));
vi.mock("@/lib/tensor-dashboards", () => ({ readDashboard: async () => "classic" }));
vi.mock("@/lib/tensor-one-chat", () => ({ oneChatFor: async () => true, homeChat: async () => "c" }));

const { inTexts } = await import("@/lib/tensor-texts");
const { handleSharedMessages } = await import("@/lib/tensor-shared-whatsapp");

const emit = (event: unknown) => controller.enqueue(new TextEncoder().encode(`${JSON.stringify(event)}\n`));
const settle = () => new Promise((done) => setTimeout(done, 30));
const admin = {
  from: (table: string) => {
    const data = table === "tensor_whatsapp_links" ? { user_id: "u", bot_id: null, chat_id: "c", task_id: null } : table === "tensor_chats" ? { id: "c", archived_at: null } : null;
    if (table === "tensor_whatsapp_messages") {
      const wanted: Record<string, string> = {};
      const messages: Record<string, unknown> = {
        upsert: async (row: { id: string; text: string; phone: string; user_id: string }) => (kept.set(row.id, row), { error: null }),
        eq: (column: string, value: string) => ((wanted[column] = value), messages),
        lt: async () => ({ error: null }),
        maybeSingle: async () => {
          const row = kept.get(wanted.id!);
          return { data: row && row.phone === wanted.phone && row.user_id === wanted.user_id ? row : null, error: null };
        },
      };
      for (const name of ["select", "delete"]) messages[name] = () => messages;
      return messages;
    }
    const query: Record<string, unknown> = { maybeSingle: async () => ({ data, error: null }), then: (ok: (value: unknown) => void) => ok({ data: [], error: null }) };
    for (const name of ["select", "eq", "not", "is", "order", "limit", "update", "upsert", "delete"]) query[name] = () => query;
    return query;
  },
} as never;
const text = (id: string) => [{ id, from: "234", text: "any vendor open?" }] as never;

describe("an answer on WhatsApp", () => {
  beforeEach(() => {
    sent.length = 0;
    typing.mockClear();
    asked.length = 0;
    kept.clear();
    refuse = null;
    vi.stubEnv("META_SYSTEM_USER_TOKEN", "t");
  });

  it("arrives as texts while it is still being worked on", async () => {
    const done = handleSharedMessages(admin, "1", text("m1"));
    await vi.waitFor(() => expect(controller).toBeDefined(), 5000);
    emit({ type: "delta", text: "Checking what's open." });
    await settle();
    expect(sent).toEqual([]);
    emit({ type: "action", name: "use_app", input: {} });
    await settle();
    // Gone before the answer is found, and not "typing…" while it is off checking.
    expect(sent.map((one) => one.text)).toEqual(["Checking what's open."]);
    expect(typing).toHaveBeenCalledTimes(1);
    emit({ type: "delta", text: "\n\nNothing's open.\n\nWant a nudge" });
    await settle();
    expect(sent).toHaveLength(2);
    // Writing again: "typing…" as the words start, and after the bubble while there is more.
    expect(typing).toHaveBeenCalledTimes(3);
    emit({ type: "delta", text: " in the morning?" });
    emit({ type: "done", message: { content: "Checking what's open.\n\nNothing's open.\n\nWant a nudge in the morning?" } });
    controller.close();
    await done;
    expect(sent.map((one) => one.text)).toEqual(["Checking what's open.", "Nothing's open.", "Want a nudge in the morning?"]);
  });

  it("knows which message they replied to, Tensor's or their own", async () => {
    refuse = Response.json({ error: "Or, if you'd rather fix it than silence it, I can pull the workflow file.\n\nSay so." }, { status: 429 });
    await handleSharedMessages(admin, "1", text("m1"));
    const reply = (id: string, replyTo: string, words = "Check this thou") => handleSharedMessages(admin, "1", [{ id, from: "234", text: words, replyTo }] as never);
    await reply("m2", "out1");
    expect(asked[1]).toEqual({ content: "> Or, if you'd rather fix it than silence it, I can pull the workflow file.\n> \n> Say so.\n\nCheck this thou" });
    await reply("m3", "m1");
    expect(asked[2]!.content).toBe("> any vendor open?\n\nCheck this thou");
    // One from before they were kept, or another person's: not guessed at, and Tensor is told.
    await reply("m4", "old");
    kept.set("theirs", { text: "secret", phone: "999", user_id: "v" });
    await reply("m5", "theirs");
    expect(asked.slice(3)).toEqual([{ content: "Check this thou", lostReply: true }, { content: "Check this thou", lostReply: true }]);
  });

  it("says why when there is no answer", async () => {
    refuse = Response.json({ error: "You have used your allowance for now." }, { status: 429 });
    await handleSharedMessages(admin, "1", text("m2"));
    expect(sent.map((one) => one.text)).toEqual(["You have used your allowance for now."]);
  });

  it("never sends more than six, and loses nothing", async () => {
    const out: string[] = [];
    const texts = inTexts(async (one) => void out.push(one));
    const words = Array.from({ length: 9 }, (_, at) => `Part ${at + 1}.`);
    for (const piece of words.join("\n\n").match(/[\s\S]{1,4}/g)!) texts.add(piece);
    expect(await texts.end()).toBe(6);
    expect(out.join("\n\n")).toBe(words.join("\n\n"));
  });
});

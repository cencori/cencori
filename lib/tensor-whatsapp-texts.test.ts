import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
let controller: ReadableStreamDefaultController<Uint8Array>;
let refuse: Response | null = null;
/** What the chat was asked; every answer here can carry files, so that is checked apart (takes). */
const takes: unknown[] = [];
const heard = async (request: Request) => {
  const { takesFiles, ...rest } = await request.json();
  takes.push(takesFiles);
  asked.push(rest);
};
vi.mock("@/app/api/tensor/chats/[chatId]/messages/route", () => ({
  POST: async (request: Request) => (await heard(request), refuse) ?? new Response(new ReadableStream<Uint8Array>({ start: (one) => void (controller = one) })),
}));
vi.mock("@/lib/tensor-cloud", async (real) => ({ ...(await real<typeof import("@/lib/tensor-cloud")>()), readTensorCloudConfig: () => ({ taskTokenSecret: "x".repeat(48) }) }));
const sent: Array<{ text: string; replyTo?: string }> = [];
const asked: Array<{ content: string; lostReply?: boolean; images?: string[]; files?: Array<{ key: string; name: string }>; missed?: number }> = [];
/** What was said there, by its id. */
const kept = new Map<string, { text: string; phone: string; user_id: string }>();
const typing = vi.fn(async () => undefined);
vi.mock("@/lib/channels/whatsapp", () => ({
  markReadAndTyping: typing,
  sendText: async (_c: unknown, _t: string, _to: string, text: string, replyTo?: string, onSent?: (id: string, body: string) => unknown) => {
    sent.push({ text, replyTo });
    await onSent?.(`out${sent.length}`, text);
  },
  sendMedia: async (_c: unknown, _t: string, _to: string, file: { name: string }) => {
    if (file.name === "lost.pdf") throw new Error("no");
    sent.push({ text: `[${file.name}]` });
    return "f1";
  },
  sendReaction: vi.fn(async () => undefined),
  downloadMedia: async (_c: unknown, _t: string, id: string, type: string) => {
    if (id === "gone") throw new Error("That file is too large");
    return { bytes: new TextEncoder().encode(id).buffer, mimeType: type };
  },
}));
vi.mock("@/lib/tensor-hearing", () => ({ hear: async (_user: string, bytes: ArrayBuffer) => ({ ok: true, text: new TextDecoder().decode(bytes) === "quiet" ? "" : "call me at nine" }) }));
vi.mock("@/lib/storage/files", () => ({ putFile: async () => ({ error: null }), fileUrl: (_bucket: string, key: string) => `https://c.com/${key}`, getFile: async () => null }));
vi.mock("@/lib/tensor-bots", () => ({ botsPreviewFor: async () => false }));
vi.mock("@/lib/tensor-dashboards", () => ({ readDashboard: async () => "classic" }));
vi.mock("@/lib/tensor-one-chat", () => ({ oneChatFor: async () => true, homeChat: async () => "c" }));

const { inTexts } = await import("@/lib/tensor-texts");
const { handleSharedMessages } = await import("@/lib/tensor-shared-whatsapp");
const { GATHER } = await import("@/lib/tensor-whatsapp-sent");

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

  it("sends the files it made under its words, the latest of each, and owns up to one that did not go", async () => {
    controller = undefined as never;
    const done = handleSharedMessages(admin, "1", text("m1"));
    await vi.waitFor(() => expect(controller).toBeDefined(), 5000);
    expect(takes.at(-1)).toBe(true);
    const file = (of: string, name: string) => emit({ type: "whatsapp_file", of, file: { mediaId: name, name, as: "document" } });
    file("sheet", "first.xlsx");
    file("sheet", "audit.xlsx");
    file("doc", "lost.pdf");
    emit({ type: "delta", text: "The workbook and the report." });
    emit({ type: "done", message: { content: "The workbook and the report." } });
    controller.close();
    await done;
    expect(sent.map((one) => one.text)).toEqual(["The workbook and the report.", "[audit.xlsx]", "lost.pdf did not go through here. It is in the Tensor app."]);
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

  describe("what they send besides words", () => {
    beforeEach(() => {
      Object.assign(GATHER, { quietMs: 60, mostMs: 400, lookMs: 5 });
      refuse = Response.json({ error: "no" }, { status: 429 });
    });
    const picture = (id: string, caption: string | null = null, media = id) => ({ id, from: "234", text: null, audio: null, type: "image", media: { id: media, mimeType: "image/jpeg", kind: "image", caption, filename: null } });
    const data = (words: string) => `data:image/jpeg;base64,${Buffer.from(words).toString("base64")}`;

    it("answers an album, and words sent right after it, once", async () => {
      const first = handleSharedMessages(admin, "1", [picture("p1", "Which one?")] as never);
      await handleSharedMessages(admin, "1", [picture("p2")] as never);
      await handleSharedMessages(admin, "1", text("m1"));
      expect(asked).toEqual([]);
      await first;
      expect(asked).toEqual([{ content: "Which one?\n\nany vendor open?", images: [data("p1"), data("p2")] }]);
      // Each can be replied to.
      expect(kept.get("p1")!.text).toBe("[Picture] Which one?");
      expect(kept.get("p2")!.text).toBe("[Picture]");
    });

    it("sends a picture alone, and a file as a file", async () => {
      await handleSharedMessages(admin, "1", [picture("p1")] as never);
      await handleSharedMessages(admin, "1", [{ id: "d1", from: "234", text: null, audio: null, type: "document", media: { id: "d1", mimeType: "application/pdf", kind: "document", caption: "summarise", filename: "Lease.pdf" } }] as never);
      expect(asked[0]).toEqual({ content: "", images: [data("p1")] });
      expect(asked[1]).toMatchObject({ content: "summarise", files: [{ name: "Lease.pdf", key: expect.stringMatching(/^chats\/c\/.+\/Lease\.pdf$/) }] });
    });

    it("says what did not open, and never takes more than four pictures", async () => {
      await handleSharedMessages(admin, "1", [picture("p1", "see this", "gone")] as never);
      expect(asked[0]).toEqual({ content: "see this", missed: 1 });
      await handleSharedMessages(admin, "1", [picture("p1", null, "gone")] as never);
      expect(asked[1]).toEqual({ content: "(Sent something that could not be opened.)", missed: 1 });
      await handleSharedMessages(admin, "1", ["a", "b", "c", "d", "e"].map((one) => picture(one)) as never);
      expect(asked[2]!.images).toHaveLength(4);
      expect(asked[2]!.missed).toBe(1);
    });

    it("hears a voice note, replied with or not, and says so when it is silent", async () => {
      const note = (id: string, more: object = {}) => ({ id, from: "234", text: null, type: "audio", audio: { id, mimeType: "audio/ogg; codecs=opus" }, ...more });
      await handleSharedMessages(admin, "1", text("m1"));
      await handleSharedMessages(admin, "1", [note("v1", { replyTo: "m1" })] as never);
      expect(asked[1]).toEqual({ content: "> any vendor open?\n\n[Voice note] call me at nine" });
      expect(kept.get("v1")!.text).toBe("[Voice note] call me at nine");
      await handleSharedMessages(admin, "1", [note("quiet")] as never);
      expect(asked).toHaveLength(2);
      expect(sent.at(-1)!.text).toContain("could not be heard");
    });

    it("leaves a reaction alone, and says what it cannot take", async () => {
      sent.length = 0;
      await handleSharedMessages(admin, "1", [{ id: "r", from: "234", text: null, audio: null, type: "reaction" }] as never);
      expect(sent).toEqual([]);
      await handleSharedMessages(admin, "1", [{ id: "s", from: "234", text: null, audio: null, type: "video" }] as never);
      expect(sent).toHaveLength(1);
      expect(asked).toEqual([]);
    });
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

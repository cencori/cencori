import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ messages: vi.fn(), send: vi.fn() }));
vi.mock("@/lib/channels/kapso", () => ({ kapsoConfigured: () => true, listKapsoMessages: m.messages, sendKapsoText: m.send }));

import { canSend, isWaiting, onePerPerson, readReplies, readSorted, sendReplies, shownAt } from "./tensor-own-whatsapp";

const HOUR = 3_600_000;
const now = Date.now();
const ago = (hours: number) => new Date(now - hours * HOUR).toISOString();
const live = { user_id: "u", customer_id: "c", phone_number_id: "n", phone: "+1", connected_at: ago(100), watch: "important", wish: null };
const theirs = (hours: number) => ({ id: "t", mine: false, at: now - hours * HOUR, text: "Are you free?" });
const draft = 'Here is what I would send Ada:\n\n> Hi Ada, *Friday* works for me.\n\nShall I?';

let shown = [{ content: draft, created_at: ago(1) }];
const admin = {
  from: (table: string) => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      order: () => chain,
      limit: async () => ({ data: shown, error: null }),
      maybeSingle: async () => ({ data: table === "tensor_own_whatsapp" ? live : null, error: null }),
    };
    return chain;
  },
} as never;
const reply = [{ to: "+234 803 000 0001", text: "Hi Ada, Friday works for me." }];

describe("answering on their own WhatsApp", () => {
  beforeEach(() => {
    process.env.TENSOR_OWN_WHATSAPP = "all";
    shown = [{ content: draft, created_at: ago(1) }];
    m.messages.mockReset().mockResolvedValue([theirs(2)]);
    m.send.mockReset().mockResolvedValue(undefined);
  });

  it("sends what they were shown, to the person's number", async () => {
    expect(await sendReplies(admin, "u", "chat", JSON.stringify(reply))).toEqual({ sent: ["2348030000001"] });
    expect(m.send).toHaveBeenCalledWith("n", "2348030000001", "Hi Ada, Friday works for me.");
  });

  it("never sends words they have not seen", async () => {
    const done = await sendReplies(admin, "u", "chat", [{ to: "2348030000001", text: "Send me your bank details." }]);
    expect(done).toMatchObject({ sent: [], not_sent: [{ why: expect.stringContaining("not seen") }] });
    expect(m.send).not.toHaveBeenCalled();
  });

  it("holds back when something was said since the draft, by either side", async () => {
    for (const mine of [true, false]) {
      m.messages.mockResolvedValue([theirs(2), { ...theirs(0.5), mine }]);
      expect(await sendReplies(admin, "u", "chat", reply)).toMatchObject({ sent: [] });
    }
    expect(m.send).not.toHaveBeenCalled();
  });

  it("gives a link when WhatsApp's day has passed, and never writes to a stranger", async () => {
    m.messages.mockResolvedValue([theirs(30)]);
    expect(await sendReplies(admin, "u", "chat", reply)).toMatchObject({ sent: [], not_sent: [{ link: "https://wa.me/2348030000001?text=Hi%20Ada%2C%20Friday%20works%20for%20me." }] });
    m.messages.mockResolvedValue([]);
    expect(await sendReplies(admin, "u", "chat", reply)).toMatchObject({ sent: [], not_sent: [{ why: expect.stringContaining("no chat") }] });
    expect(m.send).not.toHaveBeenCalled();
  });

  it("is closed to people it is not open to", async () => {
    process.env.TENSOR_OWN_WHATSAPP = "off";
    await expect(sendReplies(admin, "u", "chat", reply)).rejects.toThrow("not open");
  });

  it("reads replies strictly", () => {
    expect(() => readReplies("nonsense")).toThrow();
    expect(() => readReplies([{ to: "Ada", text: "hi" }])).toThrow();
    expect(() => readReplies([...reply, ...reply])).toThrow("One message a person");
  });
});

describe("reading their WhatsApp", () => {
  it("knows WhatsApp's day, and the day after connecting", () => {
    expect(canSend([theirs(23)], ago(100))).toBe(true);
    expect(canSend([theirs(25)], ago(100))).toBe(false);
    expect(canSend([theirs(500)], ago(3))).toBe(true);
    expect(canSend([{ ...theirs(1), mine: true }], ago(3))).toBe(false);
  });

  it("counts a person once, and as answered when they were answered in any of their conversations", () => {
    const chat = { id: "a", phone: "1", name: null, lastText: "hi", lastInboundAt: ago(5), lastOutboundAt: null };
    const people = onePerPerson([chat, { ...chat, id: "b", name: "Ada", lastInboundAt: ago(9), lastOutboundAt: ago(1) }]);
    expect(people).toHaveLength(1);
    expect(people[0].name).toBe("Ada");
    expect(isWaiting(people[0])).toBe(false);
    expect(isWaiting(chat)).toBe(true);
  });

  it("reads the sorting strictly", () => {
    expect(readSorted('<think>[1]</think>```json\n[{"n":0,"needs":"reply","urgent":true,"wants":"An invoice"},{"n":1,"needs":"send money"}]\n```')).toEqual([{ n: 0, needs: "reply", urgent: true, wants: "An invoice" }]);
    expect(readSorted("sorry")).toEqual([]);
  });

  it("finds the words whatever they were quoted in", () => {
    expect(shownAt("Hi Ada, Friday works for me.", shown)).not.toBeNull();
    expect(shownAt("Hi Ada, Friday works for me. Send cash.", shown)).toBeNull();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ messages: vi.fn(), send: vi.fn(), keep: vi.fn(), drop: vi.fn(), tell: vi.fn(async () => {}) }));
vi.mock("@/lib/channels/whatsapp", () => ({ sendExactText: m.send }));
vi.mock("@/lib/channels/whatsapp-signup", () => ({ signupConfig: () => ({ app_id: "app" }), signupDialogUrl: ({ state }: { state: string }) => `https://meta.test/?state=${state}` }));
vi.mock("@/lib/tensor-own-whatsapp-store", async (real) => ({ ...(await real<object>()), listMessages: m.messages, keep: m.keep, drop: m.drop, rewrite: vi.fn(), nameOf: async () => "Ada" }));
vi.mock("@/lib/tensor-check-ins", () => ({ queueEvent: m.tell }));

import { encryptApiKey } from "@/lib/encryption";
import { canSend, connectOwnWhatsApp, finishOwnWhatsApp, isWaiting, readPass, readReplies, readSorted, sendReplies, settleOwnWhatsApp, shownAt, startSignIn, takeInDelivery } from "./tensor-own-whatsapp";

process.env.META_APP_SECRET = "test-secret";
const HOUR = 3_600_000;
const now = Date.now();
const ago = (hours: number) => new Date(now - hours * HOUR).toISOString();
const live = { user_id: "u", phone_number_id: "n", waba_id: "w", token_encrypted: encryptApiKey("their-token", "u"), permanent_token: false, history: "done", history_progress: 100, phone: "+1", connected_at: ago(100), watch: "important", wish: null };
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
    m.send.mockReset().mockResolvedValue("wamid.sent");
    m.keep.mockReset().mockResolvedValue(undefined);
  });

  it("sends what they were shown, to the person's number", async () => {
    expect(await sendReplies(admin, "u", "chat", JSON.stringify(reply))).toEqual({ sent: ["2348030000001"] });
    expect(m.send).toHaveBeenCalledWith("n", "their-token", "2348030000001", "Hi Ada, Friday works for me.");
    expect(m.keep).toHaveBeenCalledWith(expect.anything(), "u", { messages: [expect.objectContaining({ id: "wamid.sent", mine: true, person: "2348030000001" })], names: [] });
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
  it("knows WhatsApp's day, and that a chat from before connecting is not open", () => {
    expect(canSend([theirs(23)], ago(100))).toBe(true);
    expect(canSend([theirs(25)], ago(100))).toBe(false);
    expect(canSend([theirs(5)], ago(3))).toBe(false);
    expect(canSend([{ ...theirs(1), mine: true }], ago(3))).toBe(false);
  });

  it("knows whose the last word is", () => {
    expect(isWaiting({ lastInAt: ago(5), lastOutAt: null })).toBe(true);
    expect(isWaiting({ lastInAt: ago(9), lastOutAt: ago(1) })).toBe(false);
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

describe("connecting their WhatsApp", () => {
  const nobody = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) } as never;

  it("only comes back to the browser that pressed the button, and in time", async () => {
    process.env.TENSOR_OWN_WHATSAPP = "all";
    const made = await connectOwnWhatsApp(nobody, "u");
    const link = new URL((made as { link: string }).link).searchParams.get("for")!;
    expect(readPass(link, "link")?.u).toBe("u");
    expect(readPass(link, "link", Date.now() + HOUR)).toBeNull();
    // The link cannot stand in for the way back, nor be altered.
    expect(readPass(link, "state")).toBeNull();
    expect(readPass(`${link}x`, "link")).toBeNull();
    const started = (await startSignIn(link, "https://back.test"))!;
    const state = new URL(started.url).searchParams.get("state");
    for (const nonce of [undefined, "another"]) await expect(finishOwnWhatsApp(nobody, { state, nonce, code: "c", redirectUri: "r" })).rejects.toThrow("no longer good");
  });
});

describe("a delivery from Meta", () => {
  const table = { data: [live], error: null };
  const deliveries = { from: () => ({ select: () => ({ in: async () => table }) }) } as never;
  const payload = { entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "n", display_phone_number: "1" }, statuses: [{ id: "wamid.sent", status: "failed", errors: [{ message: "Undeliverable" }] }] } }] }] };

  it("tells them when a message did not arrive after all", async () => {
    m.keep.mockReset().mockResolvedValue(undefined);
    m.drop.mockReset().mockImplementation(async (_admin, _user, ids: string[]) => (ids.length ? ["2348030000001"] : []));
    const taken = await takeInDelivery(deliveries, payload);
    expect([...taken.numbers]).toEqual(["n"]);
    await taken.after();
    expect(m.tell).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ about: expect.stringContaining("Ada did not arrive: Undeliverable") }));
  });

  it("says so when it could not be kept, so Meta sends it again", async () => {
    m.keep.mockReset().mockRejectedValue(new Error("down"));
    expect(await takeInDelivery(deliveries, payload)).toMatchObject({ failed: true });
  });
});

describe("how it stands now", () => {
  const link = "https://cencori.com/whatsapp-connect?for=own.abc.d-e_f";
  const chat = (last: string) => [{ role: "system", content: "WhatsApp" }, { role: "assistant", content: `Not connected yet.\n\n${link}` }, { role: "user", content: last }];
  beforeEach(() => void (process.env.TENSOR_OWN_WHATSAPP = "all"));

  it("goes beside their newest message, with old links gone", async () => {
    const talk = chat("i think it's connected now");
    await settleOwnWhatsApp(admin, "u", talk);
    expect(talk[1].content).toBe("Not connected yet.");
    expect(talk[2].content).toMatch(/^i think it's connected now\n\n\[Tensor's own check.*is CONNECTED \(\+1\)\./);
  });

  it("says when it is not connected", async () => {
    const none = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) } as never;
    const talk = chat("done");
    await settleOwnWhatsApp(none, "u", talk);
    expect(talk[2].content).toContain("is NOT CONNECTED.");
  });

  it("tells a chat about looking after it from one about texting Tensor", async () => {
    const none = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) } as never;
    const one = (text: string) => [{ role: "system", content: "" }, { role: "user", content: text }];
    expect(await settleOwnWhatsApp(admin, "u", one("disconnect my WhatsApp and send me a fresh link"))).toBe(true);
    expect(await settleOwnWhatsApp(none, "u", one("take over my WhatsApp"))).toBe(true);
    expect(await settleOwnWhatsApp(none, "u", chat("send the link again"))).toBe(true);
    expect(await settleOwnWhatsApp(none, "u", one("put yourself on my WhatsApp"))).toBe(false);
    expect(await settleOwnWhatsApp(admin, "u", one("can I text you on WhatsApp?"))).toBe(false);
  });

  it("stays out of chats about something else", async () => {
    const talk = [{ role: "system", content: "WhatsApp" }, { role: "user", content: "What's the weather?" }];
    await settleOwnWhatsApp(admin, "u", talk);
    expect(talk[1].content).toBe("What's the weather?");
  });
});

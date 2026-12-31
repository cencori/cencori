import { createHmac } from "crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { arrivedAt, mailWishLine, quietReason, takeInMail, readJudgement, readMailEvent, verifyMailSignature, wishLine } = await import("@/lib/tensor-mail-alerts");

const event = (data: Record<string, unknown> = {}) =>
  JSON.stringify({
    id: "evt",
    type: "composio.trigger.message",
    metadata: { trigger_slug: "GMAIL_NEW_GMAIL_MESSAGE", trigger_id: "ti_1", connected_account_id: "ca_1", user_id: "u" },
    data: { id: "m1", thread_id: "t1", sender: "Ada <ada@client.co>", to: "me@x.co", subject: "Contract", message_text: "<p>Can you <b>sign</b> by Friday?</p>", label_ids: ["INBOX", "UNREAD"], message_timestamp: "2026-12-23T10:00:00Z", ...data },
  });
const now = Date.parse("2026-12-23T10:02:00Z");
const quiet = (data: Record<string, unknown>) => quietReason(readMailEvent(event(data))!, now);

describe("the signature", () => {
  const raw = event();
  const timestamp = String(now / 1000);
  const signature = `v1,${createHmac("sha256", "s3cret").update(`msg_1.${timestamp}.${raw}`).digest("base64")}`;
  it("takes only what was signed, lately", () => {
    expect(verifyMailSignature("s3cret", { id: "msg_1", timestamp, signature }, raw, now)).toBe(true);
    expect(verifyMailSignature("other", { id: "msg_1", timestamp, signature }, raw, now)).toBe(false);
    expect(verifyMailSignature("s3cret", { id: "msg_1", timestamp, signature }, `${raw} `, now)).toBe(false);
    expect(verifyMailSignature("s3cret", { id: "msg_1", timestamp, signature }, raw, now + 10 * 60_000)).toBe(false);
    expect(verifyMailSignature("s3cret", { id: "msg_1", timestamp, signature: null }, raw, now)).toBe(false);
  });
});

describe("an email", () => {
  it("is read from the event as plain text, its sender whole", () => {
    expect(readMailEvent(event())).toMatchObject({ accountId: "ca_1", id: "m1", threadId: "t1", from: "Ada <ada@client.co>", text: "Can you sign by Friday?" });
    expect(readMailEvent("{}")).toBeNull();
    expect(readMailEvent("no")).toBeNull();
  });
  it("is passed over, unread, when it is promotions, social, spam, theirs, a sign-in or old", () => {
    for (const label of ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "SPAM", "SENT"]) expect(quiet({ label_ids: ["INBOX", label] })).toBe(label.toLowerCase());
    for (const subject of ["Your verification code", "123456 is your Acme code", "Sign-in link for Notion", "New sign-in to your account", "Reset your password", "Confirm your email", "Your security code is 4821"]) expect(quiet({ subject })).toBe("sign-in");
    expect(quiet({ message_timestamp: "2026-12-20T10:00:00Z" })).toBe("old");
  });
  it("is read when it could matter", () => {
    for (const subject of ["Contract", "Your payment failed", "Interview on Tuesday", "Code review for the launch", "Meeting moved to 3pm", "Your new device has shipped", "Interview confirmation link", "Security code review findings"]) expect(quiet({ subject })).toBeNull();
  });
});

describe("the judgement", () => {
  it("is a clear yes or it is no", () => {
    expect(readJudgement('<think>{"tell": false}</think>```json\n{"tell": true, "gist": "Ada wants it signed by Friday."}\n```')).toEqual({ tell: true, gist: "Ada wants it signed by Friday." });
    expect(readJudgement('{"tell": "yes"}')).toBeNull();
    expect(readJudgement("sure")).toBeNull();
  });
});

describe("what they asked for", () => {
  it("reaches the model that sorts, in their words", () => {
    expect(wishLine({ mode: "important", wish: null })).toBe("");
    expect(wishLine({ mode: "important", wish: "only from clients" })).toContain("only from clients");
    expect(wishLine({ mode: "every", wish: null })).toContain("every new email");
  });

  it("is told soon, past the usual limits and with texting first off, but not at night", async () => {
    const { decideFollowUp } = await import("@/lib/tensor-check-ins");
    const noon = new Date("2026-12-23T12:00:00Z");
    const told = Array.from({ length: 20 }, (_, index) => ({ at: new Date(noon.getTime() - (index + 5) * 60_000).toISOString(), kind: "event" }));
    const seen = { now: noon, timeZone: "UTC", off: true, oneChat: true, lastAt: new Date(noon.getTime() - 2 * 60_000).toISOString(), theirLastAt: null, checkIns: told as never, event: true };
    expect(decideFollowUp({ ...seen, asked: true })).toEqual({ go: true });
    expect(decideFollowUp(seen).go).toBe(false);
    expect(decideFollowUp({ ...seen, asked: true, now: new Date("2026-12-23T03:00:00Z") })).toMatchObject({ go: false, why: "asleep" });
  });
});

describe("telling them of an email", () => {
  it("is on until they say otherwise, and says how to stop it only the first time", async () => {
    const queued: string[] = [];
    vi.doMock("@/lib/tensor-check-ins", () => ({ queueEvent: async (_: unknown, one: { about: string }) => void queued.push(one.about) }));
    vi.doMock("@/lib/tensor-schedules", () => ({ readUserTimeZone: async () => "Africa/Lagos", localTime: (at: Date) => at.toISOString().slice(0, 16) }));
    vi.doMock("openai", () => ({ default: class { chat = { completions: { create: async () => ({ choices: [{ message: { content: '{"tell": true, "gist": "Sign by Friday."}' } }] }) } }; } }));
    vi.stubEnv("CENCORI_COPILOT_API_KEY", "key");
    const told: string[] = [];
    let wish: unknown = null;
    const from = (table: string) => {
      const chain: Record<string, unknown> = {
        maybeSingle: async () => ({ data: table === "tensor_mail_watches" ? { user_id: "u" } : table === "tensor_mail_wishes" ? wish : null, error: null }),
        limit: async () => ({ data: told.map((message_id) => ({ message_id })), error: null }),
        then: (done: (value: unknown) => void) => done({ data: [], error: null, count: 1 }),
        update: () => (told.push("m"), chain),
      };
      for (const step of ["select", "eq", "gte", "insert"]) chain[step] = () => chain;
      return chain;
    };
    const at = new Date().toISOString();
    const mail = () => readMailEvent(event({ message_timestamp: at }))!;
    await takeInMail({ from } as never, mail());
    await takeInMail({ from } as never, mail());
    told.length = 0;
    wish = { mode: "important", wish: "clients" };
    await takeInMail({ from } as never, mail());
    expect(queued).toHaveLength(3);
    expect(queued.map((one) => one.includes("tell you to stop"))).toEqual([true, false, false]);
    expect(queued[0]).toContain(`arrived ${at.slice(0, 16)}`);
    vi.unstubAllEnvs();
  });

  it("knows it is on by default, and off once they said so", async () => {
    const line = (off: unknown) => mailWishLine({ from: (table: string) => { const chain: Record<string, unknown> = { maybeSingle: async () => ({ data: table === "tensor_mail_off" ? off : null }) }; chain.select = chain.eq = () => chain; return chain; } } as never, "u");
    expect(await line(null)).toContain("only what matters, as it comes");
    expect(await line({ user_id: "u" })).toContain("off: you do not tell them");
  });

  it("says when an email came, or that it does not know", () => {
    expect(arrivedAt({ at: "2026-12-23T10:00:00Z" }, (at) => at.toISOString().slice(0, 10))).toBe("2026-12-23");
    expect(arrivedAt({ at: null }, String)).toBeNull();
    expect(arrivedAt({ at: "soon" }, String)).toBeNull();
  });
});

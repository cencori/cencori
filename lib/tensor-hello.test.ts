import { beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
const store = new Map<string, unknown>();
vi.mock("server-only", () => ({}));
vi.mock("openai", () => ({ default: class { chat = { completions: { create } }; } }));
vi.mock("@/lib/security/outbound-url", () => ({ safeProviderFetch: fetch }));
const allowed = vi.fn(async () => ({ allowed: true }));
vi.mock("@/lib/rate-limit", () => ({ checkCustomRateLimit: () => allowed() }));
vi.mock("@/lib/cache", () => ({
  getCache: vi.fn(async (key: string) => store.get(key) ?? null),
  saveCache: vi.fn(async (key: string, value: unknown) => void store.set(key, value)),
}));

const answer = "I help with real work. ".repeat(6).trim();
const asks = ["Plan my week around a gym habit", "Draft a polite refund email", "Compare two budget phones"];
const reply = (content: string) => ({ choices: [{ message: { content } }] });
type Call = { stream?: boolean; model: string; messages: { content: string }[] };
const forAnswer = (call: Call) => call.messages[1].content === "What can you do?";
const good = (call: Call) => Promise.resolve(reply(forAnswer(call) ? answer : asks.join("\n")));

async function fresh() {
  vi.resetModules();
  return import("@/lib/tensor-hello");
}

beforeEach(() => {
  create.mockReset();
  store.clear();
  vi.stubEnv("CENCORI_COPILOT_API_KEY", "test");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("Tensor's answer to a visitor", () => {
  it("is written once, however many ask", async () => {
    create.mockImplementation(good);
    const { tensorHello } = await fresh();
    const all = await Promise.all([tensorHello(), tensorHello(), tensorHello()]);
    await tensorHello();
    expect(all.every((one) => one?.answer === answer && one.suggestions.length === 3)).toBe(true);
    // The answer, and what to ask next.
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls.every(([call]) => call.model === "soltura-4")).toBe(true);
  });

  it("falls to the second model when the first cannot answer", async () => {
    create.mockImplementation((call: Call) => (call.model === "soltura-4" ? Promise.resolve(reply("{}")) : good(call)));
    const { tensorHello } = await fresh();
    expect(await tensorHello()).toEqual({ answer, suggestions: asks });
    expect(create).toHaveBeenCalledTimes(4);
  });

  it("gives the last good answer on a day none can be written, and does not keep trying", async () => {
    create.mockImplementation(good);
    const { tensorHello } = await fresh();
    await tensorHello(new Date("2026-12-23T10:00:00Z"));
    create.mockReset().mockRejectedValue(new Error("down"));
    const next = new Date("2026-12-24T10:00:00Z");
    expect((await tensorHello(next))?.answer).toBe(answer);
    const tried = create.mock.calls.length;
    await tensorHello(next);
    expect(create).toHaveBeenCalledTimes(tried);
  });

  it("knows what a plan is needed for", async () => {
    const { helloPrompt } = await fresh();
    const [free, rest] = helloPrompt().split("What comes with a paid plan:");
    const paid = rest.split("What people use you for")[0];
    expect(free).toContain("live web");
    expect(free).not.toContain("Deep research");
    expect(paid).toContain("Deep research");
    expect(free).not.toContain("online stores");
    expect(paid).toContain("online stores");
  });

  it("reads plain replies: dashes mended, the last line kept out of the list, bullets off the asks", async () => {
    const { parseAnswer, parseSuggestions } = await fresh();
    const read = parseAnswer(`${answer} One \u2014 two.\n- **Write**: emails\n- **Read**: files\nTry me.`);
    expect(read).not.toContain("\u2014");
    expect(read).toContain("- **Write**: emails\n- **Read**: files\n\nTry me.");
    expect(parseSuggestions(`What can you help me with today?\n1. "${asks[0]}"\n- ${asks[1]}\n${asks[2]}`)).toEqual(asks);
    expect(parseSuggestions("Only one of them")).toBeNull();
  });

  describe("written as they watch", () => {
    const long = "I do real work with you, every day of the week. ".repeat(10);
    async function* words(pieces: string[], broken = false) {
      for (const content of pieces) yield { choices: [{ delta: { content } }] };
      if (broken) throw new Error("cut off");
    }
    const watch = async () => {
      const { streamHello } = await fresh();
      const events = [];
      for await (const event of streamHello(new AbortController().signal)) events.push(event);
      return events;
    };
    const read = (events: object[]) => events.map((event) => ("text" in event ? event.text : "")).join("");

    it("sends the model's words as they come, then what to ask next", async () => {
      create.mockImplementation((call: Call) => (call.stream ? Promise.resolve(words([long, "One ", "\u2014 two."])) : good(call)));
      const events = await watch();
      expect(read(events)).toBe(`${long}One, two.`);
      expect(events.at(-1)).toEqual({ suggestions: asks });
    });

    it("starts again with the kept answer when the live one breaks off", async () => {
      create.mockImplementation((call: Call) => (call.stream ? Promise.resolve(words(["I am"], true)) : good(call)));
      expect(await watch()).toEqual([{ text: "I am" }, { reset: true }, { text: answer }, { suggestions: asks }]);
    });

    it("gives the kept answer when too many are being written", async () => {
      allowed.mockResolvedValueOnce({ allowed: false });
      create.mockImplementation(good);
      expect(await watch()).toEqual([{ text: answer }, { suggestions: asks }]);
      expect(create.mock.calls.some(([call]) => call.stream)).toBe(false);
    });
  });
});

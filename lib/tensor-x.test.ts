import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/security/outbound-url", () => ({ safeOutboundFetch: vi.fn() }));
import { safeOutboundFetch } from "@/lib/security/outbound-url";
import { beforeX, hasLink, idOf, readingCost, runX, X_ASKS_FIRST, X_PRICE, xAuthorizeUrl, xLength, xOperations } from "@/lib/tensor-x";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 0, 1]);
let answers: Array<{ status?: number; body?: unknown; headers?: Record<string, string> } | Error>;
let calls: Array<{ method: string; url: URL; body: any; token: string }>; // eslint-disable-line @typescript-eslint/no-explicit-any
let charged: number[];
let person = 0;

function context(account: { id: string; username: string } | null = { id: "1", username: "ada" }) {
  return {
    userId: `user-${person}`,
    token: vi.fn(async (force: boolean) => (force ? "new" : "old")),
    charge: async (cost: number) => void charged.push(cost),
    account,
    keepAccount: vi.fn(async () => undefined),
  };
}

beforeEach(() => {
  answers = [];
  calls = [];
  charged = [];
  person += 1;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", vi.fn(async (url: URL, init: RequestInit) => {
    calls.push({ method: init.method!, url: new URL(url), body: init.body ? JSON.parse(String(init.body)) : null, token: (init.headers as Record<string, string>).Authorization! });
    const answer = answers.shift();
    if (!answer) throw new Error("nothing more was expected");
    if (answer instanceof Error) throw answer;
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200, headers: answer.headers });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("what posting on X costs and shows", () => {
  it("knows a link, which X charges more for", () => {
    for (const link of ["see https://a.b/c", "tensorade.app is live", "go to www.example.com/x"]) expect(hasLink(link)).toBe(true);
    for (const plain of ["hello @cencori", "v2.0 is out", "mail me a@b.com", "e.g. this... and that", "Node.js 24"]) expect(hasLink(plain)).toBe(false);
  });
  it("counts as X does", () => {
    expect(xLength("hello")).toBe(5);
    expect(xLength("https://example.com/a/very/long/address/that/goes/on")).toBe(23);
    expect(xLength("👨‍👩‍👧 ok")).toBe(5);
    // X counts letters like ẹ and ọ as two.
    expect(xLength("ẹ káàárọ̀")).toBe(11);
  });
  it("says the price and what to show before their yes, and what is wrong before it is asked", () => {
    expect(beforeX("create_post", { text: "We shipped" })).toMatchObject({ note: expect.stringContaining("$0.015") });
    expect(beforeX("create_post", { text: "Try https://tensorade.app" })).toMatchObject({ note: expect.stringContaining("$0.20") });
    expect(beforeX("create_post", { text: "x".repeat(281) })).toMatchObject({ note: expect.stringContaining("281") });
    expect(beforeX("create_post", {})).toHaveProperty("problem");
    expect(beforeX("create_post", { text: "Which?", poll: { options: ["one"] } })).toHaveProperty("problem");
    expect(beforeX("create_thread", { posts: ["one", "two https://a.co"] })).toMatchObject({ note: expect.stringContaining("$0.215") });
    expect(beforeX("repost", { post: "nope" })).toHaveProperty("problem");
  });
  it("reads a post's id from its link", () => {
    expect(idOf("https://x.com/ada/status/123?s=20")).toBe("123");
    expect(idOf("https://twitter.com/ada/status/123")).toBe("123");
    expect(idOf("https://evil.com/ada/status/123")).toBeNull();
    expect(idOf("12/../3")).toBeNull();
  });
  it("asks first for everything others can see", () => {
    const names = xOperations().map((one) => one.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of X_ASKS_FIRST) expect(names).toContain(name);
  });
});

describe("doing it", () => {
  it("posts, and charges X's price for it", async () => {
    answers = [{ body: { data: { id: "9", text: "hi" } } }];
    expect(await runX(context(), "create_post", { text: "hi" })).toEqual({ ok: true, data: { posted: true, id: "9", link: "https://x.com/ada/status/9" } });
    expect(calls[0]).toMatchObject({ method: "POST", body: { text: "hi" } });
    expect(charged).toEqual([X_PRICE.create]);
  });
  it("puts pictures up first, by what they are", async () => {
    vi.mocked(safeOutboundFetch).mockResolvedValue(new Response(PNG));
    answers = [{ body: { data: { id: "77" } } }, { body: { data: { id: "9" } } }];
    expect(await runX(context(), "create_post", { text: "hi", pictures: ["https://a.com/p"] })).toMatchObject({ ok: true });
    expect(calls[0]!.url.pathname).toBe("/2/media/upload");
    expect(calls[1]!.body.media.media_ids).toEqual(["77"]);
    vi.mocked(safeOutboundFetch).mockResolvedValue(new Response("<html>"));
    expect(await runX(context(), "create_post", { text: "hi", pictures: ["https://a.com/p"] })).toMatchObject({ ok: false, error: expect.stringContaining("nothing was posted") });
    expect(calls).toHaveLength(2);
  });
  it("says exactly how much of a thread went up when X stops it", async () => {
    answers = [{ body: { data: { id: "1" } } }, { body: { data: { id: "2" } } }, { status: 403, body: { detail: "Duplicate" } }];
    const done = await runX(context(), "create_thread", { posts: ["a", "b", "c", "d"] });
    expect(done).toMatchObject({ ok: true, data: { posted: false, problem: expect.stringContaining("first 2 of 4"), still_to_post: ["c", "d"] } });
    expect(calls[1]!.body.reply.in_reply_to_tweet_id).toBe("1");
    expect(charged).toEqual([X_PRICE.create, X_PRICE.create]);
  });
  it("charges reading by what came back, and the same post once a day", async () => {
    const body = { data: [{ id: "5", author_id: "2", text: "hey https://t.co/a", entities: { urls: [{ url: "https://t.co/a", expanded_url: "https://real.com" }] } }], includes: { users: [{ id: "2", username: "bob", name: "Bob" }] }, meta: { next_token: "n" } };
    answers = [{ body }, { body }];
    const here = context();
    const read = await runX(here, "read_mentions", {});
    expect(read).toMatchObject({ ok: true, data: { posts: [{ by: "Bob (@bob)", text: "hey https://real.com", link: "https://x.com/bob/status/5" }], next: "n" } });
    await runX(here, "read_mentions", {});
    expect(charged).toEqual([X_PRICE.post + X_PRICE.user, 0]);
    expect(readingCost("someone", [{ kind: "post", id: "5" }], new Date("2027-01-01T10:00:00Z"))).toBe(5000);
    expect(readingCost("someone", [{ kind: "post", id: "5" }], new Date("2027-01-02T10:00:00Z"))).toBe(5000);
  });
  it("never reads more than it should, however many are asked for", async () => {
    answers = [{ body: { data: [] } }];
    await runX(context(), "read_timeline", { count: 5000 });
    expect(calls[0]!.url.searchParams.get("max_results")).toBe("50");
  });
  it("learns whose account it is once, and keeps it", async () => {
    answers = [{ body: { data: { id: "42", username: "new" } } }, { body: { data: [] } }];
    const here = context(null);
    await runX(here, "read_bookmarks", {});
    expect(here.keepAccount).toHaveBeenCalledWith({ id: "42", username: "new" });
    expect(calls[1]!.url.pathname).toBe("/2/users/42/bookmarks");
  });
  it("renews the sign-in once, and says when it is over", async () => {
    answers = [{ status: 401 }, { body: { data: { id: "9" } } }];
    expect(await runX(context(), "create_post", { text: "hi" })).toMatchObject({ ok: true });
    expect(calls.map((one) => one.token)).toEqual(["Bearer old", "Bearer new"]);
    answers = [{ status: 401 }, { status: 401 }];
    expect(await runX(context(), "create_post", { text: "hi" })).toMatchObject({ ok: false, signedOut: true });
  });
  it("charges nothing for what X refused, and passes on why", async () => {
    answers = [{ status: 403, body: { detail: "You are not permitted" } }];
    expect(await runX(context(), "create_post", { text: "hi", reply_to: "3" })).toMatchObject({ ok: false, error: expect.stringContaining("not permitted") });
    answers = [{ status: 402 }];
    expect(await runX(context(), "create_post", { text: "hi" })).toMatchObject({ ok: false, error: expect.stringContaining("Tensor's side") });
    expect(charged).toEqual([]);
  });
  it("does not call a dropped line a failure to post", async () => {
    answers = [new Error("socket")];
    expect(await runX(context(), "create_post", { text: "hi" })).toMatchObject({ ok: false, error: expect.stringContaining("may or may not") });
  });
});

it("signs in with what it needs, and never asks for private messages", () => {
  const url = new URL(xAuthorizeUrl({ clientId: "c", redirectUri: "https://cencori.com/api/tensor/connectors/callback", challenge: "h", state: "s" }));
  expect(url.host).toBe("x.com");
  const scopes = url.searchParams.get("scope")!.split(" ");
  expect(scopes).toContain("offline.access");
  expect(scopes).toContain("tweet.write");
  expect(scopes.some((one) => one.startsWith("dm."))).toBe(false);
});

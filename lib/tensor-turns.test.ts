import { describe, expect, it, vi } from "vitest";

import { isAnswering, stopTurns, trackTurn } from "@/lib/tensor-turns";

describe("whether an answer is being written", () => {
  it("is, until every answer there has ended or been stopped", () => {
    const [first, second] = [trackTurn("a", new AbortController()), trackTurn("a", new AbortController())];
    expect(isAnswering("a")).toBe(true);
    expect(isAnswering("b")).toBe(false);
    first();
    expect(isAnswering("a")).toBe(true);
    second();
    expect(isAnswering("a")).toBe(false);
    trackTurn("a", new AbortController());
    stopTurns("a");
    expect(isAnswering("a")).toBe(false);
  });
});

describe("a database that goes quiet", () => {
  it("is given up on, and one the caller stops is stopped at once", async () => {
    vi.stubEnv("POSTGREST_URL", "http://db.test");
    vi.doMock("server-only", () => ({}));
    vi.doMock("@/lib/data/postgrest-jwt", () => ({ serviceRoleJwt: () => "x", signPostgrestJwt: () => "x" }));
    const signals: AbortSignal[] = [];
    vi.stubGlobal("fetch", (_: unknown, init: RequestInit) => {
      signals.push(init.signal!);
      return new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
    });
    const limit = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort(new Error("too long")));
    const { postgrestFetch } = await import("@/lib/data/postgrest-fetch");
    void postgrestFetch("service")("https://x.test/rest/v1/chats").catch(() => {});
    expect(limit).toHaveBeenCalledWith(60_000);
    limit.mockRestore();
    const caller = new AbortController();
    const waiting = postgrestFetch("service")("https://x.test/rest/v1/chats", { signal: caller.signal });
    caller.abort(new Error("left"));
    await expect(waiting).rejects.toThrow("left");
    expect(signals[0]!.aborted).toBe(true);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
});

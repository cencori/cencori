import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { fetchTools } from "@/lib/tensor-bot-computer";

const FILES = [{ path: "/data/home/tools/tensor.mjs", text: "tool" }];
const ORIGINS = ["https://one.test", "https://two.test"];

describe("fetching what a project's computer publishes with", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("goes to the next address when the first cannot be reached or does not have them", async () => {
    for (const first of [() => Promise.reject(new Error("handshake failure")), async () => new Response("no", { status: 503 })]) {
      const asked: string[] = [];
      vi.stubGlobal("fetch", (url: string) => {
        asked.push(new URL(url).host);
        return asked.length === 1 ? first() : Promise.resolve(Response.json({ files: FILES }));
      });
      expect(await fetchTools("p1", ORIGINS)).toEqual(FILES);
      expect(asked).toEqual(["one.test", "two.test"]);
    }
  });

  it("says why when no address gives them", async () => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: 503 }));
    await expect(fetchTools("p1", ORIGINS)).rejects.toThrow(/one\.test: answered 503.*two\.test: answered 503/);
  });
});

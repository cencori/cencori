// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { askedToPublish, isWorkUnasked, saidIt } from "@/lib/tensor-may-publish";
import { workPrompt } from "@/lib/tensor-project-work";

/** A table that answers with these rows, whatever is asked of it. */
const table = (rows: unknown[]) => {
  const query: Record<string, unknown> = { then: (done: (value: unknown) => void) => done({ data: rows, error: null }) };
  for (const name of ["select", "eq", "in", "order", "limit"]) query[name] = () => query;
  return { from: () => query } as never;
};
const says = (verdict: string) => vi.stubGlobal("fetch", vi.fn(async () => Response.json({ choices: [{ message: { content: verdict } }] })));
afterEach(() => vi.unstubAllGlobals());

describe("putting a site online", () => {
  // Newest first, as they are read.
  const chat = table([{ role: "user", content: "Nice. Abeg, put am\nonline for me!" }, { role: "assistant", content: "It is ready. I can publish it" }, { role: "user", content: "Build me a tip calculator" }]);
  it("needs their own words, and a reading of the conversation that agrees", async () => {
    says("YES");
    expect(await askedToPublish(chat, "c", "put am online for me")).toBe(true);
    const sent = JSON.parse(vi.mocked(fetch).mock.calls[0]![1]!.body as string).messages[1].content;
    expect(JSON.parse(sent).conversation.map((one: { who: string }) => one.who)).toEqual(["person", "assistant", "person"]);
    // Words that are theirs but ask for something else.
    says("NO");
    expect(await askedToPublish(chat, "c", "Build me a tip calculator")).toBe(false);
  });
  it("is not asked for in words they never wrote, or in Tensor's own", async () => {
    says("YES");
    for (const words of ["publish it", "I can publish it", "", undefined]) expect(await askedToPublish(chat, "c", words)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("is not taken as asked for when that cannot be checked", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("down"))));
    expect(await askedToPublish(chat, "c", "put am online for me")).toBe(false);
  });
  it("is not found in part of a word, or in nothing", () => {
    expect(saidIt("line", ["put it online"])).toBe(false);
    expect(saidIt("...", ["put it online"])).toBe(false);
    expect(saidIt("Yes", ["yes, go on"])).toBe(true);
    expect(saidIt("Gbé e sí orí ìkànnì", ["jọwọ gbe e si ori ikanni"])).toBe(true);
  });
  it("is refused while work nobody asked to publish may still be going", async () => {
    const job = (may_publish: boolean | null, status = "running", ago = 0) => ({ may_publish, status, finished_at: status === "running" ? null : new Date(Date.now() - ago * 60_000).toISOString() });
    expect(await isWorkUnasked(table([job(false)]), "t")).toBe(true);
    expect(await isWorkUnasked(table([job(true), job(false)]), "t")).toBe(false);
    expect(await isWorkUnasked(table([job(null)]), "t")).toBe(false);
    expect(await isWorkUnasked(table([]), "t")).toBe(false);
    // Given up on, though its computer may not have stopped; then long over.
    expect(await isWorkUnasked(table([job(false, "failed", 5)]), "t")).toBe(true);
    expect(await isWorkUnasked(table([job(false, "failed", 45)]), "t")).toBe(false);
  });
  it("is said to the project's computer", () => {
    expect(workPrompt("Build it", "Tip", false)).toContain("They have not asked for this to be put online");
    expect(workPrompt("Build it. Do not publish yet.", "Tip", true)).toContain("They have asked for this one to be put online");
    expect(workPrompt("Build it", "Tip")).not.toMatch(/They have (?:not )?asked for this/);
  });
});

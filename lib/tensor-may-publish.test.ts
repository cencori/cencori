// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { askedToPublish, isWorkUnasked, saidIt } from "@/lib/tensor-may-publish";
import { workPrompt } from "@/lib/tensor-project-work";

/** A table that answers with these rows, whatever is asked of it. */
const table = (rows: unknown[]) => {
  const query: Record<string, unknown> = { then: (done: (value: unknown) => void) => done({ data: rows, error: null }) };
  for (const name of ["select", "eq", "order", "limit"]) query[name] = () => query;
  return { from: () => query } as never;
};

describe("putting a site online", () => {
  it("is asked for in their own words, found in what they wrote", async () => {
    const chat = table([{ content: "Nice. Abeg, put am\nonline for me!" }, { content: "Build me a tip calculator" }]);
    expect(await askedToPublish(chat, "c", "put am online for me")).toBe(true);
    expect(await askedToPublish(chat, "c", "publish it")).toBe(false);
    expect(await askedToPublish(chat, "c", "")).toBe(false);
    expect(await askedToPublish(chat, "c", undefined)).toBe(false);
  });
  it("is not found in part of a word, or in nothing", () => {
    expect(saidIt("line", ["put it online"])).toBe(false);
    expect(saidIt("...", ["put it online"])).toBe(false);
    expect(saidIt("Yes", ["yes, go on"])).toBe(true);
    expect(saidIt("Gbé e sí orí ìkànnì", ["jọwọ gbe e si ori ikanni"])).toBe(true);
  });
  it("is refused only while work nobody asked to publish is running", async () => {
    expect(await isWorkUnasked(table([{ may_publish: false }]), "t")).toBe(true);
    expect(await isWorkUnasked(table([{ may_publish: false }, { may_publish: true }]), "t")).toBe(false);
    expect(await isWorkUnasked(table([{ may_publish: null }]), "t")).toBe(false);
    expect(await isWorkUnasked(table([]), "t")).toBe(false);
  });
  it("is said to the project's computer", () => {
    expect(workPrompt("Build it", "Tip", false)).toContain("They have not asked for this to be put online");
    expect(workPrompt("Build it. Do not publish yet.", "Tip", true)).toContain("They have asked for this one to be put online");
    expect(workPrompt("Build it", "Tip")).not.toMatch(/They have (?:not )?asked for this/);
  });
});

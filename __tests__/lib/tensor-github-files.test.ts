import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { MAX_RESULT_CHARS, resultText } from "@/lib/tensor-chat-apps";
import { type AskGithub, listFiles, PAGE_CHARS, readFiles, repositoryPath, searchCode } from "@/lib/tensor-github-files";

const b64 = (text: string | Buffer) => Buffer.from(text).toString("base64").replace(/(.{60})/g, "$1\n");
const file = (text: string | Buffer) => ({ status: 200, value: { type: "file", size: Buffer.from(text).length, encoding: "base64", content: b64(text) } });
/** GitHub, from a list of what is at each path. */
function hub(at: Record<string, { status: number; value: unknown }>) {
  const calls: string[] = [];
  const ask: AskGithub = async (path) => {
    calls.push(path);
    return at[path] ?? { status: 404, value: { message: "Not Found" } };
  };
  return { ask, calls };
}
const contents = (path: string) => `/repos/ada/shop/contents/${path}`;
const said = (done: { ok: boolean; data?: string; error?: string }) => (done.ok ? done.data! : `ERROR ${done.error}`);

describe("reading a repository's files in a conversation", () => {
  it("gives code as it is, not the first 1,500 characters with its tags taken out", async () => {
    const code = Array.from({ length: 400 }, (_, n) => `  return <div className="row-${n}">{total}</div>; // line ${n + 1}`).join("\n");
    const { ask } = hub({ [contents("src/app.tsx")]: file(code) });
    const done = await readFiles(ask, "ada/shop", { paths: ["src/app.tsx"] });
    const shown = resultText((done as { data: string }).data, true);
    expect(shown).toContain('  return <div className="row-399">{total}</div>; // line 400');
    expect(shown).toContain("(400 lines)");
  });

  it("gives a long file in pages that join up", async () => {
    const lines = Array.from({ length: 5_000 }, (_, n) => `const value${n + 1} = ${n + 1};`);
    const { ask } = hub({ [contents("long.ts")]: file(`${lines.join("\n")}\n`) });
    const read: string[] = [];
    let from = 1;
    for (let page = 0; page < 20 && from; page += 1) {
      const text = said(await readFiles(ask, "ada/shop", { paths: ["long.ts"], start_line: from }));
      expect(text.length).toBeLessThan(MAX_RESULT_CHARS);
      read.push(...text.split("\n").filter((line) => line.startsWith("const value")));
      from = Number(/start_line (\d+)/.exec(text)?.[1] ?? 0);
    }
    expect(read).toEqual(lines);
  });

  it("reads several at once, each with a share, and says which could not be read and why", async () => {
    const { ask } = hub({
      [contents("a.ts")]: file("export const a = 1;\n"),
      [contents("big.ts")]: file("x = 1\n".repeat(20_000)),
      [contents("logo.png")]: file(Buffer.from([137, 80, 78, 71, 0, 0, 1])),
      [contents("src")]: { status: 200, value: { type: "dir", entries: [] } },
      [contents("data.json")]: { status: 200, value: { type: "file", size: 5_000_000, encoding: "none", content: "" } },
      [contents("empty.ts")]: { status: 200, value: { type: "file", size: 0, encoding: "base64", content: "" } },
    });
    const text = said(await readFiles(ask, "ada/shop", { paths: ["big.ts", "a.ts", "logo.png", "src", "data.json", "empty.ts", "gone.ts"] }));
    expect(text.length).toBeLessThan(MAX_RESULT_CHARS);
    // What the small ones leave goes to the long one, though it was asked for first.
    expect(Number(/lines 1 to (\d+)/.exec(text)?.[1])).toBeGreaterThan(5_000);
    for (const part of ["export const a = 1;", "logo.png: not text", "src: a folder", "data.json: too large to read here (4.8 MB)", "empty.ts: empty", "gone.ts: not there", "start_line"]) expect(text).toContain(part);
  });

  it("stays inside the repository", async () => {
    for (const path of ["../other/file", "src/../../x", "a\0b"]) expect(repositoryPath(path)).toBeNull();
    expect(repositoryPath("/src//app/./page.tsx/")).toBe("src/app/page.tsx");
    const { ask, calls } = hub({});
    expect(await readFiles(ask, "ada/shop", { paths: ["../../user"] })).toMatchObject({ ok: false });
    expect(await readFiles(ask, "ada/shop", {})).toMatchObject({ ok: false });
    expect(await readFiles(ask, "ada/shop", { paths: ["a"], ref: "main&x=1" })).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
    await readFiles(ask, "ada/shop", { paths: ["app/(site)/[id]/what?.tsx"], ref: "feat/x" });
    expect(calls).toEqual([contents("app/(site)/%5Bid%5D/what%3F.tsx?ref=feat%2Fx")]);
  });

  it("lists every file, or the folders when there are too many, which then open", async () => {
    const at = "/repos/ada/shop/git/trees/HEAD?recursive=1";
    const blob = (path: string) => ({ path, type: "blob", size: 2048 });
    const small = hub({ [at]: { status: 200, value: { tree: [{ path: "src", type: "tree" }, blob("src/a.ts"), blob("README.md")] } } });
    expect(said(await listFiles(small.ask, "ada/shop", {}))).toBe("2 files in ada/shop:\nsrc/a.ts (2 KB)\nREADME.md (2 KB)");
    const large = hub({ [at]: { status: 200, value: { truncated: true, tree: [...Array.from({ length: 3_000 }, (_, n) => blob(`src/part${n % 3}/f${n}.ts`)), blob("package.json")] } } });
    const top = said(await listFiles(large.ask, "ada/shop", {}));
    expect(top).toContain("src/ (3000 files)");
    expect(top).toContain("package.json (2 KB)");
    expect(top).toContain("listed only part");
    expect(said(await listFiles(large.ask, "ada/shop", { path: "src" }))).toContain("src/part1/ (1000 files)");
    expect(said(await listFiles(large.ask, "ada/shop", { path: "src/part1" }))).toContain("src/part1/f1.ts (2 KB)");
    expect(said(await listFiles(small.ask, "ada/shop", { path: "sr" }))).toContain("no files");
  });

  it("searches only this repository, and does not take an empty search as proof", async () => {
    const seen: string[] = [];
    const ask: AskGithub = async (path) => {
      seen.push(decodeURIComponent(path));
      return { status: 200, value: { total_count: 0, items: [] } };
    };
    const none = said(await searchCode(ask, "ada/shop", { query: "secret repo:bob/private org:guild" }));
    expect(seen[0]).toMatch(/q=secret repo:ada\/shop$/);
    expect(none).toContain("does not prove");
    const found: AskGithub = async () => ({ status: 200, value: { total_count: 1, items: [{ path: "src/pay.ts", text_matches: [{ fragment: "function payNow() {" }] }] } });
    expect(said(await searchCode(found, "ada/shop", { query: "payNow" }))).toContain("=== src/pay.ts\nfunction payNow() {");
    expect(said(await searchCode(async () => ({ status: 403, value: {} }), "ada/shop", { query: "x" }))).toContain("list_files");
    expect(PAGE_CHARS).toBeLessThan(MAX_RESULT_CHARS);
  });

  it("reads a file from a GitHub connected the earlier way, which comes encoded", () => {
    const code = "const a = 1;\n".repeat(500);
    expect(JSON.parse(resultText({ data: { name: "a.ts", encoding: "base64", content: b64(code) } })).data).toEqual({ name: "a.ts", encoding: "text", content: code });
  });
});

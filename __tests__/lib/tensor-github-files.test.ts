import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { MAX_RESULT_CHARS, resultText } from "@/lib/tensor-chat-apps";
import { type AskGithub, listFiles, PAGE_CHARS, readComments, readFiles, readIssue, readPullRequest, readPullRequestText, readReview, repositoryPath, searchCode } from "@/lib/tensor-github-files";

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

  it("gives a pull request's changes whole, and says which files are still to be read", async () => {
    const at = (page: number) => `/repos/ada/shop/pulls/7/files?per_page=100&page=${page}`;
    const change = (filename: string, lines: number) => ({ filename, status: "modified", additions: lines, deletions: 0, patch: ["@@ -1 +1 @@", ...Array.from({ length: lines }, (_, n) => `+${filename} <b>line ${n + 1}</b>`)].join("\n") });
    const { ask } = hub({ [at(1)]: { status: 200, value: [change("lock.json", 9_000), change("a.ts", 300), { filename: "logo.png", status: "added", additions: 0, deletions: 0 }, { filename: "gen.ts", status: "added", additions: 90_000, deletions: 0 }] } });
    const first = said(await readPullRequest(ask, "ada/shop", { number: 7 }));
    expect(first.length).toBeLessThan(MAX_RESULT_CHARS);
    for (const part of ["changes 4 files", "+a.ts <b>line 300</b>", "gen.ts (added, +90000 -0): GitHub does not show", "logo.png (added, +0 -0): no lines", "Not shown yet, 1 files"]) expect(first).toContain(part);
    // The long one, asked for by name, joins up page by page.
    const read: string[] = [];
    let from = 1;
    for (let page = 0; page < 30 && from; page += 1) {
      const text = said(await readPullRequest(ask, "ada/shop", { number: 7, paths: ["lock.json"], start_line: from }));
      expect(text.length).toBeLessThan(MAX_RESULT_CHARS);
      read.push(...text.split("\n").filter((line) => line.startsWith("+")));
      from = Number(/start_line (\d+)/.exec(text)?.[1] ?? 0);
    }
    expect(read).toEqual(change("lock.json", 9_000).patch.split("\n").slice(1));
    expect(await readPullRequest(ask, "ada/shop", { number: 7, paths: ["b.ts"] })).toMatchObject({ ok: false });
    expect(await readPullRequest(ask, "ada/shop", { number: "7/../8" })).toMatchObject({ ok: false });
    expect(await readPullRequest(ask, "ada/shop", { number: 8 })).toMatchObject({ ok: false, status: 404 });
  });

  it("reads a pull request of many files, and of only long ones", async () => {
    const many = Array.from({ length: 230 }, (_, n) => ({ filename: `src/some/folder/with/a/long/name/file-number-${n}.tsx`, status: "modified", additions: 40, deletions: 2, patch: "+x\n".repeat(200) }));
    const pages = Object.fromEntries([1, 2, 3].map((page) => [`/repos/ada/shop/pulls/9/files?per_page=100&page=${page}`, { status: 200, value: many.slice((page - 1) * 100, page * 100) }]));
    const text = said(await readPullRequest(hub(pages).ask, "ada/shop", { number: 9 }));
    expect(text.length).toBeLessThan(MAX_RESULT_CHARS);
    expect(text).toContain("changes 230 files");
    expect(text).toContain("Not shown yet");
    const long = ["a.ts", "b.ts"].map((filename) => ({ filename, status: "modified", additions: 1, deletions: 0, patch: `+${filename}\n`.repeat(20_000) }));
    const only = said(await readPullRequest(hub({ "/repos/ada/shop/pulls/3/files?per_page=100&page=1": { status: 200, value: long } }).ask, "ada/shop", { number: 3 }));
    expect(only).toContain("=== a.ts (modified, +1 -0), lines 1 to");
    expect(only).toMatch(/Not shown yet, 1 files[\s\S]*b\.ts$/);
  });

  it("gives an issue's description whole, a paragraph of any length included", async () => {
    const paragraph = Array.from({ length: 9_000 }, (_, n) => `word${n}`).join(" ");
    const body = `## Steps <b>here</b>\r\n\r\n${paragraph}\r\n\r\nThe end.`;
    const issue = { title: "Checkout fails", state: "open", user: { login: "bob" }, created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-02T10:00:00Z", labels: [{ name: "bug" }], comments: 2, body };
    const { ask } = hub({ "/repos/ada/shop/issues/4": { status: 200, value: issue }, "/repos/ada/shop/issues/5": { status: 200, value: { ...issue, body: null } } });
    let read = "";
    let from = 1;
    for (let page = 0; page < 10 && from; page += 1) {
      const text = said(await readIssue(ask, "ada/shop", { number: 4, start_line: from }));
      expect(text.length).toBeLessThan(MAX_RESULT_CHARS);
      expect(text).toContain("Issue 4 in ada/shop: Checkout fails");
      expect(text).toContain("Labels: bug");
      read += text;
      from = Number(/start_line (\d+)/.exec(text)?.[1] ?? 0);
    }
    const words = read.replace(/\n(?=word|ord|rd|d\d|\d| )/g, "");
    expect(read).toContain("## Steps <b>here</b>");
    expect(read).toContain("The end.");
    expect(read).not.toContain("cut)");
    expect(words).toContain("word0 word1 word2");
    expect(read).toContain("word8999");
    expect(said(await readIssue(ask, "ada/shop", { number: 5 }))).toContain("no description");
    expect(await readIssue(ask, "ada/shop", { number: "4/comments" })).toMatchObject({ ok: false });
    expect(await readIssue(ask, "ada/shop", { number: 6 })).toMatchObject({ ok: false, status: 404 });
  });

  it("says what a pull request is, with what it says", async () => {
    const { ask } = hub({ "/repos/ada/shop/pulls/7": { status: 200, value: { title: "Pay", state: "open", draft: true, user: { login: "bob" }, body: "x".repeat(5_000), head: { label: "bob:pay", ref: "pay" }, base: { ref: "main" }, changed_files: 3, additions: 9, deletions: 1, mergeable: false, comments: 0, review_comments: 2 } } });
    const text = said(await readPullRequestText(ask, "ada/shop", { number: 7 }));
    for (const part of ["open, a draft", "From bob:pay into main: 3 files, +9 -1, with conflicts", "2 on lines of the code"]) expect(text).toContain(part);
    expect(text.replace(/\n/g, "")).toContain("x".repeat(5_000));
  });

  it("gives every comment whole, over as many pages as it takes", async () => {
    const all = Array.from({ length: 130 }, (_, n) => ({ user: { login: `p${n}` }, created_at: "2026-12-01T10:00:00Z", body: `start${n} ${"talk ".repeat(500)}end${n}` }));
    const at = (page: number, since = "") => `/repos/ada/shop/issues/4/comments?per_page=100&page=${page}${since}`;
    const { ask } = hub({ [at(1)]: { status: 200, value: all.slice(0, 100) }, [at(2)]: { status: 200, value: all.slice(100) }, [at(1, "&since=2026-12-20T00%3A00%3A00.000Z")]: { status: 200, value: [] } });
    let read = "";
    let from = 1;
    for (let page = 0; page < 30 && from; page += 1) {
      const text = said(await readComments(ask, "ada/shop", { number: 4, start_line: from }));
      expect(text.length).toBeLessThan(MAX_RESULT_CHARS);
      read += text;
      from = Number(/start_line (\d+)/.exec(text)?.[1] ?? 0);
    }
    for (let n = 0; n < 130; n += 1) expect(read.includes(`start${n} `) && read.includes(`end${n}\n`)).toBe(true);
    expect(said(await readComments(ask, "ada/shop", { number: 4, since: "2026-12-20" }))).toContain("no comments");
    expect(await readComments(ask, "ada/shop", { number: 4, since: "soon" })).toMatchObject({ ok: false });
  });

  it("gives a code review: the verdicts, and each comment on the code with where it is and its replies", async () => {
    const day = "2026-12-01T10:00:00Z";
    const on = (id: number, more: object) => ({ id, user: { login: "eve" }, created_at: day, path: "src/pay.ts", line: 12, side: "RIGHT", diff_hunk: `@@ -1,9 +1,9 @@\n${Array.from({ length: 9 }, (_, n) => `+code ${n}`).join("\n")}`, body: `comment ${id}`, ...more });
    const pr = (what: string, n = 7, page = 1) => `/repos/ada/shop/pulls/${n}/${what}?per_page=100&page=${page}`;
    const list = (value: unknown[]) => ({ status: 200, value });
    const long = "why ".repeat(1_000).trim();
    const { ask } = hub({
      [pr("reviews")]: list([{ user: { login: "eve" }, state: "CHANGES_REQUESTED", body: "Nearly there", submitted_at: day }, { user: { login: "eve" }, state: "COMMENTED", body: "", submitted_at: day }, { user: { login: "bob" }, state: "APPROVED", body: "", submitted_at: day }, { user: { login: "bot" }, state: "COMMENTED", body: "summary ".repeat(400), submitted_at: day }]),
      [pr("comments")]: list([on(1, { body: long }), on(2, { path: "a.ts", line: null, original_line: 3 }), on(3, { in_reply_to_id: 1, user: { login: "bob" } }), on(4, { in_reply_to_id: 99 }), on(5, { start_line: 8, side: "LEFT" })]),
      [pr("reviews", 8)]: list([]),
      [pr("comments", 8)]: list([]),
      [pr("reviews", 9)]: list([]),
    });
    const text = said(await readReview(ask, "ada/shop", { number: 7 }));
    for (const part of ["eve asked for changes", "Nearly there", "bob approved it", "3 verdicts, then 5 comments on lines of the code in 4 threads", "On a.ts, line 3 (the code has changed since)", "On src/pay.ts, lines 8 to 12 of the old version", "| +code 8", "comment 4"]) expect(text).toContain(part);
    expect(text).not.toContain("eve commented");
    expect(text).not.toContain("| +code 1\n");
    // A long summary waits until after the comments on the code.
    expect(text.indexOf("summary summary")).toBeGreaterThan(text.indexOf("comment 5"));
    // The reply sits under what it answers, not after the next thread.
    expect(text.replace(/\n/g, "")).toContain(long);
    expect(text.indexOf("comment 3")).toBeLessThan(text.indexOf("On a.ts"));
    expect(said(await readReview(ask, "ada/shop", { number: 8 }))).toContain("Nobody has reviewed");
    expect(await readReview(ask, "ada/shop", { number: 9 })).toMatchObject({ ok: false, status: 404 });
    expect(await readReview(ask, "ada/shop", { number: "7/x" })).toMatchObject({ ok: false });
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

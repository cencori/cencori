import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/tensor-cloud", () => ({ readTensorCloudConfig: () => ({}) }));
const account = vi.hoisted(() => ({ token: "t" as string | null }));
vi.mock("@/lib/tensor-cloud-github", () => ({ readGithubApp: () => ({}), readGithubAccount: async () => ({ token: account.token }) }));
const project = vi.hoisted(() => ({ found: { ok: true, projectId: "p", name: "arcie", made: true } as Record<string, unknown> }));
vi.mock("@/lib/tensor-github-work", () => ({ projectForRepository: vi.fn(async () => project.found) }));

import { beforeMerge, GITHUB_OPERATIONS, MERGE_PULL_REQUEST, runGithubAction } from "@/lib/tensor-github-app-connection";
import { asksFirst, runTensorTool } from "@/lib/tensor-connectors";
import { githubLine, startProjectWork, workPrompt } from "@/lib/tensor-project-work";

const admin = {} as never;
const merge = GITHUB_OPERATIONS.find((one) => one.name === MERGE_PULL_REQUEST)!;
const args = { owner: "bola", repo: "arcie", number: 14 };
const open = { title: "Fix sign-in", state: "open", mergeable: true, mergeable_state: "clean", commits: 2, changed_files: 3, head: { sha: "abc", ref: "tensor/fix" }, base: { ref: "main", repo: { default_branch: "main" } } };
const github = (...answers: Array<{ status?: number; body: unknown }>) => {
  const asked: Array<{ url: string; method: string; body: unknown }> = [];
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    asked.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body as string) : null });
    const { status = 200, body } = answers.length > 1 ? answers.shift()! : answers[0]!;
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { asked, fetcher };
};
beforeEach(() => { account.token = "t"; });

describe("merging a pull request", () => {
  it("waits for their yes, wherever it is called from", async () => {
    const tool = { connection: { id: "github-app", name: "GitHub", asksFirst: [MERGE_PULL_REQUEST] }, operation: merge } as never;
    expect(asksFirst(tool)).toBe(true);
    expect(await runTensorTool(admin, "u", tool, args)).toMatchObject({ ok: false, error: expect.stringContaining("waits for the person's yes") });
  });

  it("is asked about with what it is, and held to the commit they were asked about", async () => {
    const { fetcher, asked } = github({ body: open });
    const ready = await beforeMerge(admin, "u", { ...args, sha: "other" }, fetcher);
    expect(ready).toMatchObject({ note: expect.stringMatching(/"Fix sign-in".*into main.*may go live/), input: { ...args, merge_method: "merge", sha: "abc" } });
    const done = github({ body: { merged: true } });
    expect(await runGithubAction(admin, "u", merge, (ready as { input: Record<string, unknown> }).input, done.fetcher)).toMatchObject({ ok: true });
    expect(done.asked).toEqual([{ url: "https://api.github.com/repos/bola/arcie/pulls/14/merge", method: "PUT", body: { merge_method: "merge", sha: "abc" } }]);
    expect(asked.every((one) => one.method === "GET")).toBe(true);
  });

  it("is not asked about when it cannot be done", async () => {
    const why = async (change: object) => (await beforeMerge(admin, "u", args, github({ body: { ...open, ...change } }).fetcher, 0)) as { problem: string };
    expect((await why({ merged: true })).problem).toContain("merged already");
    expect((await why({ state: "closed" })).problem).toContain("closed");
    expect((await why({ draft: true })).problem).toContain("draft");
    expect((await why({ mergeable: false })).problem).toContain("conflicts with main");
    expect((await why({ mergeable_state: "blocked" })).problem).toContain("rules");
    expect(await beforeMerge(admin, "u", args, github({ status: 404, body: { message: "Not Found" } }).fetcher)).toHaveProperty("problem");
    expect(await beforeMerge(admin, "u", { owner: "bola", repo: "../x", number: 1 }, github({ body: open }).fetcher)).toEqual({ problem: "merge_pull_request needs repo." });
    account.token = null;
    expect(await beforeMerge(admin, "u", args, github({ body: open }).fetcher)).toMatchObject({ problem: expect.stringContaining("signed them out") });
  });

  it("waits for GitHub to work it out, tells of failing checks, and merges as the repository allows", async () => {
    const { fetcher, asked } = github({ body: { ...open, mergeable: null } }, { body: { ...open, mergeable_state: "unstable", base: { ref: "main", repo: { default_branch: "main", allow_merge_commit: false, allow_squash_merge: true } } } });
    expect(await beforeMerge(admin, "u", args, fetcher, 0)).toMatchObject({ note: expect.stringContaining("checks failed or are still running"), input: { merge_method: "squash" } });
    expect(asked).toHaveLength(2);
  });
});

describe("work on a repository", () => {
  it("is told to branch, to push only when asked, never to merge, and that an audit changes nothing", () => {
    const prompt = workPrompt("Audit it", "arcie", null, githubLine("bola/arcie"));
    for (const said of ["bola/arcie", "a branch of your own", "only when the work asks for it", "Never merge", "change nothing"]) expect(prompt).toContain(said);
    expect(prompt.endsWith("] Audit it")).toBe(true);
    expect(workPrompt("Build it", "Tip")).not.toContain("GitHub repository");
  });

  const database = () => {
    const chain: Record<string, unknown> = { maybeSingle: async () => ({ data: null, error: null }), then: (done: (value: unknown) => void) => done({ data: [], error: null }) };
    for (const step of ["select", "eq", "not", "is", "order", "limit"]) chain[step] = () => chain;
    return { from: () => chain } as never;
  };
  it("named and not reachable, says why and how to go on", async () => {
    project.found = { ok: false, error: "Connect GitHub first: install Tensor's app on the repositories to work on." };
    expect(await startProjectWork(database(), { userId: "u", plainChatId: "c", job: "Fix it", project: "bola/arcie" })).toMatchObject({ ok: false, error: expect.stringMatching(/named "bola\/arcie".*Connect GitHub first/) });
  });
});

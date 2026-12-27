import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const state = {
  account: { login: "ada", githubUserId: 7, token: "t" as string | null } as { login: string; githubUserId: number; token: string | null } | null,
  owners: [{ login: "ada", organization: false, allRepositories: true }] as unknown[] | null,
  repos: [
    { id: 1, fullName: "ada/shop", private: false, defaultBranch: "main" },
    { id: 2, fullName: "ada/notes", private: true, defaultBranch: "trunk" },
    { id: 3, fullName: "guild/shop", private: false, defaultBranch: "main" },
  ],
  link: null as Record<string, unknown> | null,
  saved: [] as unknown[],
  role: "owner",
  owner: "user-1",
  access: { tasks: true, privateRepositories: true },
  chat: { id: "chat-1" } as { id: string } | null,
  background: null as unknown,
};

vi.mock("@/lib/tensor-cloud", async (original) => ({ ...(await original<object>()), readTensorCloudConfig: () => ({ taskTokenSecret: "s".repeat(40) }) }));
vi.mock("@/lib/tensor-cloud-github", async (original) => ({
  ...(await original<object>()),
  readGithubApp: () => ({ clientId: "c", clientSecret: "x", slug: "tensor", own: null }),
  readGithubAccount: async () => state.account,
  listInstalledOwners: async () => state.owners,
  listPushableRepositories: async () => state.repos,
  pushableRepository: async (_: string, id: number) => state.repos.find((repo) => repo.id === id) ?? null,
  readGitConnection: async () => state.link,
  saveGitConnection: async (_: unknown, task: { id: string }, repo: { id: number; fullName: string }, branch: string) => {
    const made = { task_id: task.id, repository_id: repo.id, repository: repo.fullName, branch };
    state.saved.push(made);
    return made;
  },
}));
vi.mock("@/lib/tensor-cloud-tasks", async (original) => ({
  ...(await original<object>()),
  readTaskWithRole: async () => ({ task: { id: "p1", user_id: state.owner, project_name: "Shop" }, role: state.role }),
  readCloudAccess: async () => state.access,
}));

import { GITHUB_OPERATIONS, githubRequest, runGithubAction, startGithubApp } from "@/lib/tensor-github-app-connection";
import { linkRepository } from "@/lib/tensor-github-work";
import { callProjectTool } from "@/lib/tensor-project-tools";

/** Enough of the database: the project's owner, the chat a thread is, and the background turn it may be. */
const admin = {
  from: (table: string) => {
    const chain: Record<string, unknown> = {};
    for (const name of ["select", "eq", "order", "limit", "in", "gt", "gte", "is", "neq"]) chain[name] = () => chain;
    chain.maybeSingle = async () => ({
      data: table === "tensor_cloud_tasks" ? { user_id: state.owner } : table === "tensor_cloud_chats" ? state.chat : table === "tensor_bots" ? null : state.background,
      error: null,
    });
    return chain;
  },
} as never;

const caller = { admin, userId: "user-1", taskId: "p1", threadId: "thread-1" };
const github = (input: Record<string, unknown>) => callProjectTool(caller, "github", input);

beforeEach(() => {
  Object.assign(state, { account: { login: "ada", githubUserId: 7, token: "t" }, owners: [{ login: "ada" }], link: null, saved: [], role: "owner", owner: "user-1", access: { tasks: true, privateRepositories: true }, chat: { id: "chat-1" }, background: null });
});

describe("connecting a project to a repository", () => {
  it("takes a name, an address, or the part after the slash when only one has it", async () => {
    for (const name of ["ada/notes", "https://github.com/ada/notes.git", "Notes"]) {
      const done = await linkRepository(admin, "user-1", "p1", { name });
      expect(done).toMatchObject({ ok: true, connection: { repository: "ada/notes", branch: "trunk" } });
    }
    expect(await linkRepository(admin, "user-1", "p1", { name: "shop" })).toMatchObject({ ok: false, code: "ambiguous" });
  });

  it("refuses what the settings would refuse", async () => {
    expect(await linkRepository(admin, "user-1", "p1", { name: "someone/else" })).toMatchObject({ code: "github_no_access" });
    state.access = { tasks: true, privateRepositories: false };
    expect(await linkRepository(admin, "user-1", "p1", { name: "ada/notes" })).toMatchObject({ code: "plan_required" });
    state.access = { tasks: false, privateRepositories: false };
    expect(await linkRepository(admin, "user-1", "p1", { name: "ada/shop" })).toMatchObject({ code: "plan_required" });
    state.role = "member";
    expect(await linkRepository(admin, "user-1", "p1", { name: "ada/shop" })).toMatchObject({ code: "not_allowed" });
    expect(state.saved).toEqual([]);
  });

  it("never swaps a repository for another unless that is what was asked", async () => {
    state.link = { repository_id: 1, repository: "ada/shop", branch: "main" };
    expect(await linkRepository(admin, "user-1", "p1", { name: "ada/notes" })).toMatchObject({ code: "already_connected" });
    expect(state.saved).toEqual([]);
    expect(await linkRepository(admin, "user-1", "p1", { name: "ada/notes" }, { replace: true })).toMatchObject({ ok: true });
  });
});

describe("Tensor's github tool in a project's chat", () => {
  it("connects the repository they named", async () => {
    const done = await github({ action: "connect_repository", repository: "ada/shop" });
    expect(done.isError).toBeUndefined();
    expect(done.structured).toEqual({ connected: { repository: "ada/shop", branch: "main" } });
  });

  it("shows the card when there is nothing to push to, keeping the name they gave", async () => {
    expect((await github({ action: "push_access" })).structured).toEqual({ github: { need: "repository" } });
    expect((await github({ action: "ask_to_connect" })).structured).toEqual({ github: { need: "repository" } });
    state.account = null;
    expect((await github({ action: "connect_repository", repository: "ada/shop" })).structured).toEqual({ github: { need: "signin", repository: "ada/shop" } });
  });

  it("shows no card where nobody would see it, or to someone whose GitHub it is not", async () => {
    state.owner = "user-2";
    expect(await github({ action: "ask_to_connect" })).toMatchObject({ isError: true });
    expect((await github({ action: "repositories" })).text).not.toMatch(/ada/);
    state.owner = "user-1";
    state.chat = null;
    const done = await github({ action: "ask_to_connect" });
    expect(done).toMatchObject({ isError: true });
    expect(done.structured).toBeUndefined();
  });
});

describe("where to connect GitHub", () => {
  const back = { site: "https://tensorade.app", path: "/connected/chat" };
  it("signs in first, then installs, then has nothing to do", async () => {
    state.account = null;
    expect(await startGithubApp(admin, "user-1", back)).toMatchObject({ connected: false, url: expect.stringContaining("/login/oauth/authorize") });
    state.account = { login: "ada", githubUserId: 7, token: "t" };
    state.owners = [];
    expect(await startGithubApp(admin, "user-1", back)).toMatchObject({ connected: false, url: expect.stringContaining("/apps/tensor/installations/new") });
    state.owners = null;
    expect(await startGithubApp(admin, "user-1", back)).toEqual({ connected: true });
  });
});

describe("a bot's GitHub actions", () => {
  const action = (name: string) => GITHUB_OPERATIONS.find((one) => one.name === name)!;

  it("go to that repository and nowhere else", () => {
    expect(githubRequest(action("list_issues"), { owner: "ada", repo: "shop", state: "open", extra: "no" })).toEqual({ path: "/repos/ada/shop/issues?state=open", body: null });
    expect(githubRequest(action("create_issue"), { owner: "ada", repo: "shop", title: "Hi" })).toEqual({ path: "/repos/ada/shop/issues", body: { title: "Hi" } });
    for (const repo of ["..", "a/b", "shop?x=1", ""]) expect(githubRequest(action("list_issues"), { owner: "ada", repo })).toEqual({ missing: "repo" });
    expect(githubRequest(action("get_issue"), { owner: "ada", repo: "shop", number: "1/../2" })).toEqual({ missing: "number" });
  });

  it("say plainly when GitHub does not allow it, and when they are signed out", async () => {
    const refusing = vi.fn(async () => new Response(JSON.stringify({ message: "Resource not accessible by integration" }), { status: 403 }));
    expect(await runGithubAction(admin, "user-1", action("create_issue"), { owner: "ada", repo: "shop", title: "Hi" }, refusing as never)).toMatchObject({ ok: false, error: expect.stringContaining("not accessible") });
    state.account = null;
    expect(await runGithubAction(admin, "user-1", action("get_issue"), { owner: "ada", repo: "shop", number: 1 })).toMatchObject({ ok: false, signedOut: true });
  });

  it("read the code, whole, and only in a repository named properly", async () => {
    const answering = vi.fn(async () => new Response(JSON.stringify({ type: "file", size: 5, encoding: "base64", content: Buffer.from("<b>a</b>\n").toString("base64") }), { status: 200 }));
    const done = await runGithubAction(admin, "user-1", action("read_files"), { owner: "ada", repo: "shop", paths: ["a.html"] }, answering as never);
    expect(done).toMatchObject({ ok: true, whole: true, data: expect.stringContaining("<b>a</b>") });
    expect(answering).toHaveBeenCalledWith("https://api.github.com/repos/ada/shop/contents/a.html", expect.anything());
    for (const name of ["list_files", "read_files", "search_code"]) {
      expect(action(name).method).toBe("GET");
      expect(await runGithubAction(admin, "user-1", action(name), { owner: "ada", repo: "../x", paths: ["a"], query: "a" }, answering as never)).toMatchObject({ ok: false });
    }
    const gone = vi.fn(async () => new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 }));
    expect(await runGithubAction(admin, "user-1", action("list_files"), { owner: "ada", repo: "shop" }, gone as never)).toMatchObject({ ok: false, signedOut: true });
  });
});

import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * A person's GitHub repositories as work for their bots. They install Tensor's GitHub App on the
 * repositories they choose (lib/tensor-cloud-github.ts); each one can then be worked on as a
 * project: cloned into a computer of its own the first time (private ones too, with a token for
 * the hour), already connected for pushing. The code stays theirs, on GitHub: a bot works on a
 * branch and opens a pull request, whether or not their own machine is on.
 */

export type GithubWorkRepository = { id: number; fullName: string; private: boolean; defaultBranch: string; projectId: string | null };

/** Their repositories the app can push to, each with the project already made from it, if one is. */
export async function githubRepositories(admin: Admin, userId: string): Promise<{ connected: boolean; repositories: GithubWorkRepository[] }> {
  const [{ readTensorCloudConfig }, github] = await Promise.all([import("@/lib/tensor-cloud"), import("@/lib/tensor-cloud-github")]);
  const config = readTensorCloudConfig();
  const app = github.readGithubApp();
  if (!config || !app) return { connected: false, repositories: [] };
  const account = await github.readGithubAccount(admin, config, app, userId).catch(() => null);
  if (!account?.token) return { connected: false, repositories: [] };
  const [listed, { data: connections }] = await Promise.all([
    github.listPushableRepositories(account.token),
    admin.from("tensor_cloud_git").select("task_id, repository_id").eq("user_id", userId),
  ]);
  const made = new Map(((connections ?? []) as Array<{ task_id: string; repository_id: number }>).map((row) => [Number(row.repository_id), row.task_id]));
  return {
    connected: true,
    repositories: (listed ?? []).map((repo) => ({ ...repo, projectId: made.get(repo.id) ?? null })),
  };
}

/**
 * The project for one of their repositories: the one already made from it, or a new one, cloned
 * from GitHub (its default branch) and connected for pushing. By id, or by name ("owner/name", or
 * just the name when only one of theirs has it).
 */
export async function projectForRepository(
  admin: Admin,
  userId: string,
  which: { id: number } | { name: string },
  /**
   * Made for a bot's computer (lib/tensor-bot-computer.ts): the project is a row with no machine
   * of its own, connected to the repository; the bot's computer clones it into a folder.
   */
  options: { hostOn?: { task_id: string | null } } = {},
): Promise<{ ok: true; projectId: string; name: string; made: boolean } | { ok: false; error: string; code?: string }> {
  const [{ readTensorCloudConfig }, github, tasks, { createProject }] = await Promise.all([
    import("@/lib/tensor-cloud"),
    import("@/lib/tensor-cloud-github"),
    import("@/lib/tensor-cloud-tasks"),
    import("@/lib/tensor-cloud-projects"),
  ]);
  const config = readTensorCloudConfig();
  const app = github.readGithubApp();
  if (!config || !app) return { ok: false, error: "GitHub is not available here yet." };
  const account = await github.readGithubAccount(admin, config, app, userId);
  if (!account?.token) return { ok: false, error: "Connect GitHub first: install Tensor's app on the repositories to work on.", code: "github_signin" };

  const listed = (await github.listPushableRepositories(account.token)) ?? [];
  const matches = "id" in which
    ? listed.filter((repo) => repo.id === which.id)
    : repositoriesNamed(listed, which.name);
  if (matches.length > 1) return { ok: false, error: `More than one repository is called that: ${matches.map((repo) => repo.fullName).join(", ")}. Say which.` };
  const repo = matches[0];
  if (!repo) return { ok: false, error: "No repository by that name that Tensor's GitHub app can reach. Install the app on it first." };

  // Made from it before (and still kept): that project.
  const { data: connected } = await admin.from("tensor_cloud_git").select("task_id").eq("user_id", userId).eq("repository_id", repo.id);
  for (const row of (connected ?? []) as Array<{ task_id: string }>) {
    const { data } = await admin.from("tensor_cloud_tasks").select("id, project_name, status, archived_at").eq("id", row.task_id).maybeSingle();
    const task = data as { id: string; project_name: string | null; status: string; archived_at: string | null } | null;
    if (task && !task.archived_at && !["deleted", "failed", "spare"].includes(task.status)) {
      return { ok: true, projectId: task.id, name: task.project_name ?? repo.fullName, made: false };
    }
  }

  const access = await tasks.readCloudAccess(admin, userId);
  if (!access.tasks) return { ok: false, error: "Working on repositories is part of Tensor's paid plans.", code: "plan_required" };
  if (repo.private && !access.privateRepositories) return { ok: false, error: "Private repositories are part of a higher plan.", code: "plan_required" };
  const full = await tasks.activeProjectLimit(admin, userId);
  if (full) return full;

  const name0 = repo.fullName.split("/")[1]!.slice(0, 60);
  if (options.hostOn) {
    const { data, error } = await admin
      .from("tensor_cloud_tasks")
      .insert({ user_id: userId, project_name: name0, title: null, status: "stopped", repository_url: `https://github.com/${repo.fullName}`, repository_ref: repo.defaultBranch })
      .select("id")
      .single();
    if (error) throw error;
    const projectId = (data as { id: string }).id;
    await github.saveGitConnection(admin, { id: projectId, user_id: userId }, repo, repo.defaultBranch);
    return { ok: true, projectId, name: name0, made: true };
  }

  // A token for the hour, for the clone: a private repository is read with it once, as the
  // computer first starts, and it is gone from the computer before anything the agent runs.
  const token = repo.private ? await github.mintPushToken(repo, app) : null;
  if (repo.private && !token) return { ok: false, error: "GitHub did not let Tensor read that repository just now. Try again shortly." };
  const name = repo.fullName.split("/")[1]!.slice(0, 60);
  const made = await createProject(admin, config, {
    owner: userId,
    viewer: userId,
    title: null,
    projectName: name,
    repositoryUrl: `https://github.com/${repo.fullName}`,
    repositoryRef: repo.defaultBranch,
    gitToken: token?.token ?? null,
  });
  if (!made.ok) return { ok: false, error: made.error, ...(made.code ? { code: made.code } : {}) };
  await github.saveGitConnection(admin, { id: made.task.id, user_id: userId }, repo, repo.defaultBranch);
  return { ok: true, projectId: made.task.id, name, made: true };
}

/** Repositories called this: "owner/name" (or its address), or just the name. */
export function repositoriesNamed<T extends { fullName: string }>(listed: T[], name: string): T[] {
  const wanted = name.trim().toLowerCase().replace(/^(https?:\/\/)?(www\.)?github\.com\//, "").replace(/\/$/, "").replace(/\.git$/, "");
  return listed.filter((repo) => repo.fullName.toLowerCase() === wanted || repo.fullName.split("/")[1]!.toLowerCase() === wanted);
}

/* ---------------------------------------------------------------------------
   Which repository a project pushes to
   --------------------------------------------------------------------------- */

/** What stands between a project and pushing, that the person puts right on a card in the chat. */
export type GithubNeed = "signin" | "repository" | "access";

type Refused = { ok: false; error: string; code: string; status: number };

/**
 * Connects a project to one of its owner's repositories, for the person asking: from the project's
 * settings, or by Tensor when they ask it to in the chat. The same checks either way: they are the
 * owner or an admin, the plan includes it, and GitHub says now that the owner may push there.
 */
export async function linkRepository(
  admin: Admin,
  viewerId: string,
  taskId: string,
  which: { id: number } | { name: string },
  /** `replace`: whether it may take the place of a different repository already connected. */
  options: { branch?: unknown; replace?: boolean } = {},
): Promise<{ ok: true; connection: import("@/lib/tensor-cloud-github").GitConnection } | Refused> {
  const refuse = (status: number, code: string, error: string): Refused => ({ ok: false, status, code, error });
  const [{ readTensorCloudConfig }, github, tasks, { canManage }] = await Promise.all([
    import("@/lib/tensor-cloud"),
    import("@/lib/tensor-cloud-github"),
    import("@/lib/tensor-cloud-tasks"),
    import("@/lib/tensor-teams"),
  ]);
  const config = readTensorCloudConfig();
  const app = github.readGithubApp();
  if (!config || !app) return refuse(503, "no_github", "GitHub is not available yet.");
  const found = await tasks.readTaskWithRole(admin, viewerId, taskId);
  const task = found?.task;
  if (!task || !task.project_name) return refuse(404, "no_project", "That project does not exist.");
  if (!canManage(found.role)) return refuse(403, "not_allowed", "Only the team's owner or an admin can connect this project to GitHub.");
  const access = await tasks.readCloudAccess(admin, task.user_id);
  if (!access.tasks) return refuse(402, "plan_required", "Pushing to GitHub is part of Tensor's paid plans. Choose a plan to continue.");
  const account = await github.readGithubAccount(admin, config, app, task.user_id);
  if (!account?.token) return refuse(401, "github_signin", "Sign in with GitHub again to continue.");

  let id = "id" in which ? which.id : 0;
  if ("name" in which) {
    const listed = await github.listPushableRepositories(account.token);
    if (!listed) return refuse(503, "github_unreachable", "GitHub could not be asked just now. Try again shortly.");
    const matches = repositoriesNamed(listed, which.name);
    if (matches.length > 1) return refuse(409, "ambiguous", `More than one repository is called that: ${matches.map((repo) => repo.fullName).join(", ")}. Say which.`);
    if (!matches[0]) return refuse(403, "github_no_access", `Tensor's GitHub app cannot push to a repository called ${which.name.slice(0, 140)}. It may not be one it was given, or not one they can write to.`);
    id = matches[0].id;
  }
  const repo = await github.pushableRepository(account.token, id);
  if (!repo) return refuse(403, "github_no_access", "You can't push to that repository through Tensor's GitHub app. Check that the app is still installed on it and that you have write access.");
  if (repo.private && !access.privateRepositories) {
    return refuse(402, "plan_required", "Private repositories are part of the Pro plan and up. Choose a public repository, or a larger plan.");
  }
  const branch = options.branch === undefined || options.branch === null || options.branch === "" ? repo.defaultBranch : github.normalizeBranch(options.branch);
  if (!branch) return refuse(400, "bad_branch", "That is not a branch name git accepts.");
  if (!options.replace) {
    const now = await github.readGitConnection(admin, task.id);
    if (now && Number(now.repository_id) !== repo.id) return refuse(409, "already_connected", `This project already pushes to ${now.repository}.`);
    // Asked for again as it is: nothing to change, and when it was last pushed is kept.
    if (now && now.branch === branch) return { ok: true, connection: now };
  }
  return { ok: true, connection: await github.saveGitConnection(admin, task, repo, branch) };
}

/** What git signs in with for one repository, for the hour: to push where they may, else to read. */
export async function repositoryPassword(admin: Admin, userId: string, fullName: string): Promise<string | null> {
  const [{ readTensorCloudConfig }, github] = await Promise.all([import("@/lib/tensor-cloud"), import("@/lib/tensor-cloud-github")]);
  const config = readTensorCloudConfig();
  const app = github.readGithubApp();
  if (!config || !app) return null;
  const account = await github.readGithubAccount(admin, config, app, userId);
  if (!account?.token) return null;
  const found = await github.namedRepository(account.token, fullName);
  if (!found) return null;
  return (await github.mintPushToken(found.repo, app, { contents: found.push ? "write" : "read" }))?.token ?? null;
}

/* ---------------------------------------------------------------------------
   From inside a project: pushing a branch and opening a pull request
   --------------------------------------------------------------------------- */

type Connected =
  | { ok: true; repo: import("@/lib/tensor-cloud-github").GithubRepository; branch: string; app: import("@/lib/tensor-cloud-github").GithubApp; person: { name: string; email: string } }
  | { ok: false; error: string; need?: GithubNeed };

/** The repository a project is connected to, checked with its owner's GitHub as it is now. */
async function connectedRepository(admin: Admin, taskId: string): Promise<Connected> {
  const [{ readTensorCloudConfig }, github] = await Promise.all([import("@/lib/tensor-cloud"), import("@/lib/tensor-cloud-github")]);
  const config = readTensorCloudConfig();
  const app = github.readGithubApp();
  if (!config || !app) return { ok: false, error: "GitHub is not available here yet." };
  const connection = await github.readGitConnection(admin, taskId);
  if (!connection) return { ok: false, error: "This project has no GitHub repository yet.", need: "repository" };
  const account = await github.readGithubAccount(admin, config, app, connection.user_id);
  if (!account?.token) return { ok: false, error: "Their GitHub sign-in has run out: they sign in with GitHub again.", need: "signin" };
  // Asked again every time: access given on GitHub can be taken away there.
  const repo = await github.pushableRepository(account.token, Number(connection.repository_id));
  if (!repo) return { ok: false, error: "Tensor's GitHub app can no longer push to that repository. It may have been taken off it.", need: "access" };
  return { ok: true, repo, branch: connection.branch, app, person: { name: account.login, email: `${account.githubUserId}+${account.login}@users.noreply.github.com` } };
}

/**
 * What a project's computer pushes with: the repository's address with a token for the hour in it,
 * and who the commits are by (Tensor's bot, with the person as co-author, as the push from the
 * panel does). The token can push to this one repository and nothing else.
 */
export async function pushAccess(admin: Admin, taskId: string) {
  const connected = await connectedRepository(admin, taskId);
  if (!connected.ok) return connected;
  const { mintPushToken, tensorCommitter } = await import("@/lib/tensor-cloud-github");
  const [made, tensor] = await Promise.all([mintPushToken(connected.repo, connected.app), tensorCommitter(connected.app)]);
  if (!made) return { ok: false as const, error: "GitHub did not give Tensor permission to push just now. Try again shortly." };
  return {
    ok: true as const,
    repository: connected.repo.fullName,
    defaultBranch: connected.repo.defaultBranch,
    remote: `https://x-access-token:${made.token}@github.com/${connected.repo.fullName}.git`,
    expiresAt: made.expiresAt,
    author: tensor ?? connected.person,
    coAuthor: tensor ? connected.person : null,
  };
}

/** Opens a pull request on the project's repository, from a branch already pushed to it. */
export async function openPullRequest(admin: Admin, taskId: string, input: { head: string; base?: string; title: string; body?: string }) {
  const connected = await connectedRepository(admin, taskId);
  if (!connected.ok) return connected;
  const { mintPushToken } = await import("@/lib/tensor-cloud-github");
  const made = await mintPushToken(connected.repo, connected.app, { contents: "write", pull_requests: "write" });
  if (!made) {
    return { ok: false as const, error: "Tensor's GitHub app may not open pull requests on this repository yet (it needs the Pull requests permission). Push the branch and give them its link to open one." };
  }
  try {
    const response = await fetch(`https://api.github.com/repos/${connected.repo.fullName}/pulls`, {
      method: "POST",
      headers: { authorization: `Bearer ${made.token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json" },
      body: JSON.stringify({ head: input.head, base: input.base || connected.repo.defaultBranch, title: input.title, body: input.body ?? "" }),
      signal: AbortSignal.timeout(20_000),
    });
    const answer = (await response.json().catch(() => null)) as { html_url?: string; number?: number; message?: string; errors?: Array<{ message?: string }> } | null;
    if (!response.ok || !answer?.html_url) {
      const why = answer?.errors?.map((error) => error.message).filter(Boolean).join("; ") || answer?.message || `GitHub answered ${response.status}`;
      return { ok: false as const, error: `The pull request could not be opened: ${why}.` };
    }
    return { ok: true as const, url: answer.html_url, number: answer.number ?? null };
  } catch {
    return { ok: false as const, error: "GitHub could not be reached. Try again shortly." };
  }
}

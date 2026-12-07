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
  const wanted = "id" in which ? null : which.name.trim().toLowerCase().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "");
  const matches = "id" in which
    ? listed.filter((repo) => repo.id === which.id)
    : listed.filter((repo) => repo.fullName.toLowerCase() === wanted || repo.fullName.split("/")[1]!.toLowerCase() === wanted);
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
  const kept = (await tasks.listTasks(admin, userId)).filter((row) => !["failed", "deleted", "spare"].includes(row.status));
  if (kept.length >= tasks.MAX_KEPT_TASKS) return { ok: false, error: "They have reached the number of projects they can keep. Delete one first.", code: "kept_limit" };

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

/* ---------------------------------------------------------------------------
   From inside a project: pushing a branch and opening a pull request
   --------------------------------------------------------------------------- */

type Connected =
  | { ok: true; repo: import("@/lib/tensor-cloud-github").GithubRepository; branch: string; app: import("@/lib/tensor-cloud-github").GithubApp; person: { name: string; email: string } }
  | { ok: false; error: string };

/** The repository a project is connected to, checked with its owner's GitHub as it is now. */
async function connectedRepository(admin: Admin, taskId: string): Promise<Connected> {
  const [{ readTensorCloudConfig }, github] = await Promise.all([import("@/lib/tensor-cloud"), import("@/lib/tensor-cloud-github")]);
  const config = readTensorCloudConfig();
  const app = github.readGithubApp();
  if (!config || !app) return { ok: false, error: "GitHub is not available here yet." };
  const connection = await github.readGitConnection(admin, taskId);
  if (!connection) return { ok: false, error: "This project is not connected to a GitHub repository. They can connect one in the project's settings (Git)." };
  const account = await github.readGithubAccount(admin, config, app, connection.user_id);
  if (!account?.token) return { ok: false, error: "Their GitHub sign-in has run out: they sign in with GitHub again in the project's settings (Git)." };
  // Asked again every time: access given on GitHub can be taken away there.
  const repo = await github.pushableRepository(account.token, Number(connection.repository_id));
  if (!repo) return { ok: false, error: "Tensor's GitHub app can no longer push to that repository. They check the app is still installed on it." };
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

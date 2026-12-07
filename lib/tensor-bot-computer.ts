import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import type { Bot } from "@/lib/tensor-bots";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * A bot's computer, and the projects on it (database/brimble/6500_tensor_projects_on_bot_computers.sql).
 *
 * A bot has one computer (its own project's machine). The projects it works on are folders on it,
 * "projects/<name>" under the workspace: moved in from GitHub (cloned), from a machine of their own
 * (their files carried over), from an upload, or started there. A project keeps its row, so its
 * chats, publishing and GitHub stay its own; the row says where its files are now. Several bots
 * each have a computer of their own, and can each hold many projects.
 */

const TASKS = "tensor_cloud_tasks";
/** The computer's workspace, as the sandbox image has it (cloud/sandbox/entrypoint.sh). */
export const WORKSPACE = "/data/repo";
const ORIGIN = (process.env.TENSOR_WEB_ORIGIN?.trim() || "https://tensorade.app").replace(/\/+$/, "");
/** The most a project's files may be, packed, to be carried from its own machine (the gateway's message limit, with room). */
const MOVE_MAX_BYTES = 10 * 1024 * 1024;

export type HostedProject = {
  id: string;
  name: string;
  folder: string;
  repository: string | null;
  /** A copy of a project living on another bot's computer: the branch this bot works on. */
  branch?: string | null;
};

const COPIES = "tensor_project_copies";

type ProjectRow = {
  id: string;
  user_id: string;
  project_name: string | null;
  status: string;
  archived_at: string | null;
  machine_id: string | null;
  host_task_id: string | null;
  folder: string | null;
};

/** Bots' own computers: projects in name only, kept out of lists of their projects. */
export async function botComputers(admin: Admin, userId: string): Promise<Set<string>> {
  const { data } = await admin.from("tensor_bots").select("task_id").eq("user_id", userId).not("task_id", "is", null);
  return new Set(((data ?? []) as Array<{ task_id: string }>).map((row) => row.task_id));
}

/** A folder name from a project's name: "Bola's Bakery!" becomes "bola-s-bakery". */
export function folderName(name: string): string {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug || "project";
}

/** The projects on a bot's computer, newest worked on first. */
export async function projectsOn(admin: Admin, bot: Bot): Promise<HostedProject[]> {
  if (!bot.task_id) return [];
  const [{ data }, { data: git }] = await Promise.all([
    admin
      .from(TASKS)
      .select("id, project_name, folder")
      .eq("host_task_id", bot.task_id)
      .is("archived_at", null)
      .not("status", "in", "(deleted,failed)")
      .order("updated_at", { ascending: false }),
    admin.from("tensor_cloud_git").select("task_id, repository").eq("user_id", bot.user_id),
  ]);
  const repos = new Map(((git ?? []) as Array<{ task_id: string; repository: string }>).map((row) => [row.task_id, row.repository]));
  const homes = ((data ?? []) as Array<{ id: string; project_name: string | null; folder: string | null }>).map((row) => ({
    id: row.id,
    name: row.project_name ?? "Untitled project",
    folder: row.folder ?? `projects/${folderName(row.project_name ?? row.id)}`,
    repository: repos.get(row.id) ?? null,
  }));
  // Its own copies of projects that live on other bots' computers.
  const { data: copies } = await admin.from(COPIES).select("project_id, folder, branch").eq("host_task_id", bot.task_id);
  const copied = (copies ?? []) as Array<{ project_id: string; folder: string; branch: string }>;
  if (!copied.length) return homes;
  const { data: named } = await admin.from(TASKS).select("id, project_name").in("id", copied.map((copy) => copy.project_id)).is("archived_at", null);
  const names = new Map(((named ?? []) as Array<{ id: string; project_name: string | null }>).map((row) => [row.id, row.project_name ?? "Untitled project"]));
  return [
    ...homes,
    ...copied
      .filter((copy) => names.has(copy.project_id))
      .map((copy) => ({ id: copy.project_id, name: names.get(copy.project_id)!, folder: copy.folder, repository: repos.get(copy.project_id) ?? null, branch: copy.branch })),
  ];
}

/** A folder on this computer no other project has: "nigeria", then "nigeria-2". */
async function freeFolder(admin: Admin, hostId: string, name: string): Promise<string> {
  const base = folderName(name);
  const [{ data }, { data: copies }] = await Promise.all([
    admin.from(TASKS).select("folder").eq("host_task_id", hostId),
    admin.from(COPIES).select("folder").eq("host_task_id", hostId),
  ]);
  const taken = new Set([...((data ?? []) as Array<{ folder: string | null }>), ...((copies ?? []) as Array<{ folder: string }>)].map((row) => row.folder));
  for (let n = 1; ; n++) {
    const folder = `projects/${n === 1 ? base : `${base}-${n}`}`;
    if (!taken.has(folder)) return folder;
  }
}

/** Runs one thing on a computer, through the gateway, as Cencori's own client. */
async function onComputer<T>(admin: Admin, userId: string, taskId: string, work: (client: import("@/lib/tensor-runtime-client").RuntimeClient) => Promise<T>): Promise<T> {
  const [{ readTensorCloudConfig }, { connectSandbox }, { RuntimeClient }] = await Promise.all([
    import("@/lib/tensor-cloud"),
    import("@/lib/tensor-cloud-connect"),
    import("@/lib/tensor-runtime-client"),
  ]);
  const config = readTensorCloudConfig();
  if (!config) throw new Error("Computers are not available here yet.");
  const connection = await connectSandbox(admin, config, userId, taskId);
  if (!connection.ok) throw new Error(connection.error);
  const client = new RuntimeClient(connection.url, ORIGIN);
  try {
    await client.ready;
    return await work(client);
  } finally {
    client.close();
  }
}

type Exec = { exitCode: number; stdout: string; stderr: string };

async function run(client: import("@/lib/tensor-runtime-client").RuntimeClient, command: string[], timeoutMs = 120_000): Promise<Exec> {
  return client.request<Exec>("command/exec", { command, cwd: WORKSPACE, timeoutMs }, timeoutMs + 15_000);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export type MoveIn =
  | { project: string }
  | { repository: number | string }
  | { create: string };

/**
 * Brings a project onto the bot's computer, unless it is there already: a project of theirs by id
 * or name (its files carried over from its own machine), one of their GitHub repositories (cloned,
 * and connected for pushing), or a new one (an empty folder). Says where it is.
 */
export async function moveIn(admin: Admin, bot: Bot, what: MoveIn): Promise<{ ok: true; project: HostedProject; moved: boolean } | { ok: false; error: string; code?: string }> {
  if (!bot.task_id) return { ok: false, error: "This bot has no computer yet." };
  const host = bot.task_id;

  // A new project: an empty folder on the computer.
  if ("create" in what) {
    const name = what.create.replace(/\s+/g, " ").trim().slice(0, 60);
    if (!name) return { ok: false, error: "Give the project a name." };
    const limit = await keptLimit(admin, bot.user_id);
    if (limit) return limit;
    const folder = await freeFolder(admin, host, name);
    const { data, error } = await admin
      .from(TASKS)
      .insert({ user_id: bot.user_id, project_name: name, title: null, status: "stopped", host_task_id: host, folder })
      .select("id")
      .single();
    if (error) throw error;
    await onComputer(admin, bot.user_id, host, (client) => run(client, ["mkdir", "-p", folder]));
    return { ok: true, project: { id: (data as { id: string }).id, name, folder, repository: null }, moved: true };
  }

  // One of their GitHub repositories: the project made from it before, or a new one cloned here.
  if ("repository" in what) {
    const { projectForRepository } = await import("@/lib/tensor-github-work");
    const found = await projectForRepository(admin, bot.user_id, typeof what.repository === "number" ? { id: what.repository } : { name: what.repository }, { hostOn: bot });
    if (!found.ok) return found;
    return moveIn(admin, bot, { project: found.projectId });
  }

  // A project of theirs, by id or by name.
  const query = admin.from(TASKS).select("id, user_id, project_name, status, archived_at, machine_id, host_task_id, folder").eq("user_id", bot.user_id).is("archived_at", null);
  const isId = /^[0-9a-f-]{36}$/i.test(what.project);
  const { data } = isId
    ? await query.eq("id", what.project).maybeSingle()
    : await query.ilike("project_name", what.project.trim().replace(/[%_]/g, "")).not("status", "in", "(deleted,failed,spare)").limit(1).maybeSingle();
  const row = data as ProjectRow | null;
  if (!row || ["deleted", "failed", "spare"].includes(row.status)) {
    // Not a project yet: maybe one of their GitHub repositories by that name.
    if (!isId) return moveIn(admin, bot, { repository: what.project });
    return { ok: false, error: "No project by that name." };
  }
  if (row.id === host) return { ok: false, error: "That is this bot's own computer." };
  const name = row.project_name ?? "Untitled project";

  if (row.host_task_id === host && row.folder) {
    const repository = await repositoryOf(admin, row.id);
    return { ok: true, project: { id: row.id, name, folder: row.folder, repository }, moved: false };
  }
  if (row.host_task_id) {
    // On another bot's computer: this bot works on its own copy, through GitHub, on a branch of its own.
    const { data: kept } = await admin.from(COPIES).select("folder, branch").eq("project_id", row.id).eq("host_task_id", host).maybeSingle();
    const repository = await repositoryOf(admin, row.id);
    if (kept) {
      const copy = kept as { folder: string; branch: string };
      return { ok: true, project: { id: row.id, name, folder: copy.folder, repository, branch: copy.branch }, moved: false };
    }
    const { data: holder } = await admin.from("tensor_bots").select("name").eq("task_id", row.host_task_id).maybeSingle();
    const holderName = (holder as { name: string } | null)?.name ?? "another bot";
    if (!repository) {
      return {
        ok: false,
        error: `${name} is on ${holderName}'s computer and is not on GitHub, so it cannot be shared. ${holderName} can pass it over (pass_project), or it can be connected to GitHub first, and then each bot works on its own copy.`,
      };
    }
    const folder = await freeFolder(admin, host, name);
    const branch = `tensor/${folderName(bot.name)}`;
    const cloned = await cloneInto(admin, bot, row.id, folder);
    if (!cloned.ok) return cloned;
    // Its own branch: the one it pushed before, if it has one, else a new one from what was cloned.
    await onComputer(admin, bot.user_id, host, (client) =>
      run(client, ["sh", "-c", `cd ${shellQuote(folder)} && (git fetch --depth 50 origin ${shellQuote(branch)} 2>/dev/null && git checkout -B ${shellQuote(branch)} FETCH_HEAD || git checkout -B ${shellQuote(branch)})`]),
    );
    const { error } = await admin.from(COPIES).insert({ project_id: row.id, host_task_id: host, bot_id: bot.id, user_id: bot.user_id, folder, branch });
    if (error) throw error;
    return { ok: true, project: { id: row.id, name, folder, repository, branch }, moved: true };
  }

  // On a machine of its own: from GitHub when it is connected (the code as pushed), else its files
  // carried over as they are, without what builds make again (node_modules, build output).
  const folder = await freeFolder(admin, host, name);
  const repository = await repositoryOf(admin, row.id);
  if (repository) {
    const cloned = await cloneInto(admin, bot, row.id, folder);
    if (!cloned.ok) return cloned;
  } else {
    if (!row.machine_id) return { ok: false, error: `${name} has no files to move yet.` };
    const carried = await carry(admin, bot, row.id, folder);
    if (!carried.ok) return carried;
  }
  const { error } = await admin.from(TASKS).update({ host_task_id: host, folder, status: "stopped", updated_at: new Date().toISOString() }).eq("id", row.id);
  if (error) throw error;
  return { ok: true, project: { id: row.id, name, folder, repository }, moved: true };
}

async function keptLimit(admin: Admin, userId: string): Promise<{ ok: false; error: string; code: string } | null> {
  const tasks = await import("@/lib/tensor-cloud-tasks");
  if (!(await tasks.readCloudAccess(admin, userId)).tasks) return { ok: false, error: "Projects are part of Tensor's paid plans.", code: "plan_required" };
  const kept = (await tasks.listTasks(admin, userId)).filter((row) => !["failed", "deleted", "spare"].includes(row.status));
  if (kept.length >= tasks.MAX_KEPT_TASKS) return { ok: false, error: "They have reached the number of projects they can keep. Delete one first.", code: "kept_limit" };
  return null;
}

async function repositoryOf(admin: Admin, taskId: string): Promise<string | null> {
  const { data } = await admin.from("tensor_cloud_git").select("repository").eq("task_id", taskId).maybeSingle();
  return (data as { repository: string } | null)?.repository ?? null;
}

/** Clones a project's GitHub repository into a folder on the bot's computer, its branch checked out. */
export async function cloneInto(admin: Admin, bot: Bot, projectId: string, folder: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const work = await import("@/lib/tensor-github-work");
  const access = await work.pushAccess(admin, projectId);
  if (!access.ok) return access;
  const { data: git } = await admin.from("tensor_cloud_git").select("branch").eq("task_id", projectId).maybeSingle();
  const branch = (git as { branch: string } | null)?.branch || access.defaultBranch;
  const plain = `https://github.com/${access.repository}.git`;
  const result = await onComputer(admin, bot.user_id, bot.task_id!, (client) =>
    run(
      client,
      [
        "sh",
        "-c",
        // The token is used for the clone alone; the remote kept is the plain address.
        `set -e; mkdir -p projects; git clone --depth 50 --branch ${shellQuote(branch)} ${shellQuote(access.remote)} ${shellQuote(folder)} 2>&1 || git clone --depth 50 ${shellQuote(access.remote)} ${shellQuote(folder)} 2>&1; git -C ${shellQuote(folder)} remote set-url origin ${shellQuote(plain)}`,
      ],
      300_000,
    ),
  );
  if (result.exitCode !== 0) return { ok: false, error: `The repository could not be cloned: ${(result.stdout || result.stderr).replace(/x-access-token:[^@]+@/g, "").slice(-300)}` };
  return { ok: true };
}

/** Carries a project's files from its own machine to a folder on the bot's computer. */
async function carry(admin: Admin, bot: Bot, projectId: string, folder: string): Promise<{ ok: true } | { ok: false; error: string }> {
  return carryBetween(admin, bot.user_id, { taskId: projectId, path: WORKSPACE }, { taskId: bot.task_id!, folder });
}

/**
 * Carries a project's files, git history included, from one computer to a folder on another:
 * packed there without what builds make again, unpacked here.
 */
async function carryBetween(
  admin: Admin,
  userId: string,
  from: { taskId: string; path: string },
  to: { taskId: string; folder: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const packed = await onComputer(admin, userId, from.taskId, async (client) => {
    const made = await run(client, [
      "sh",
      "-c",
      `tar czf /tmp/tensor-move.tgz --exclude=./node_modules --exclude=./.next --exclude=./dist --exclude=./build --exclude=./.cache -C ${shellQuote(from.path)} . && stat -c %s /tmp/tensor-move.tgz`,
    ]);
    if (made.exitCode !== 0) throw new Error(`Its files could not be packed: ${made.stderr.slice(-200)}`);
    if (Number(made.stdout.trim()) > MOVE_MAX_BYTES) throw new Error("Its files are too big to carry over this way. Connect it to GitHub first, and it is cloned instead.");
    const read = await client.request<{ dataBase64: string }>("fs/readFile", { path: "/tmp/tensor-move.tgz" }, 120_000);
    await run(client, ["rm", "-f", "/tmp/tensor-move.tgz"]).catch(() => undefined);
    return read.dataBase64;
  }).catch((failure: unknown) => failure as Error);
  if (packed instanceof Error) return { ok: false, error: packed.message };

  const unpacked = await onComputer(admin, userId, to.taskId, async (client) => {
    await client.request("fs/writeFile", { path: "/tmp/tensor-move.tgz", dataBase64: packed }, 120_000);
    return run(client, ["sh", "-c", `set -e; mkdir -p ${shellQuote(to.folder)}; tar xzf /tmp/tensor-move.tgz -C ${shellQuote(to.folder)}; rm -f /tmp/tensor-move.tgz`]);
  });
  if (unpacked.exitCode !== 0) return { ok: false, error: `Its files could not be unpacked: ${unpacked.stderr.slice(-200)}` };
  return { ok: true };
}

/** What the bot is told about its computer: the projects on it and where. */
export function computerLines(projects: HostedProject[], focus: string | null): string {
  if (!projects.length) {
    return `Your computer holds no projects yet. To work on one of theirs (a Tensor project or a GitHub repository), name it in work_on_computer's project and it is moved onto your computer first; for something new, give new_project.`;
  }
  const list = projects
    .map(
      (project) =>
        `- ${project.name}: ${WORKSPACE}/${project.folder}${project.repository ? ` (GitHub ${project.repository})` : ""}${project.branch ? `, your own copy on branch ${project.branch}: it lives on another bot's computer, so you push this branch and open a pull request` : ""}${project.id === focus ? " (the one you worked on last)" : ""}`,
    )
    .join("\n");
  return `The projects on your computer, each in its own folder:\n${list}\nTo work on one, name it in work_on_computer's project; one of theirs not here yet (a Tensor project or a GitHub repository) is moved onto your computer first. For something new, give new_project.`;
}

/**
 * Passes a project from wherever it is to another bot's computer: its files and git history
 * carried over (a project on GitHub that is too big to carry is cloned instead), the project's
 * home changed, and its folder on the old computer removed. The receiving bot's own copy of it, if
 * it had one, gives way.
 */
export async function passProject(admin: Admin, to: Bot, which: string): Promise<{ ok: true; project: HostedProject; from: string | null } | { ok: false; error: string }> {
  if (!to.task_id) return { ok: false, error: `${to.name} has no computer yet.` };
  const query = admin.from(TASKS).select("id, user_id, project_name, status, archived_at, machine_id, host_task_id, folder").eq("user_id", to.user_id).is("archived_at", null);
  const isId = /^[0-9a-f-]{36}$/i.test(which);
  const { data } = isId
    ? await query.eq("id", which).maybeSingle()
    : await query.ilike("project_name", which.trim().replace(/[%_]/g, "")).not("status", "in", "(deleted,failed,spare)").limit(1).maybeSingle();
  const row = data as ProjectRow | null;
  if (!row) return { ok: false, error: "No project by that name." };
  if (row.host_task_id === to.task_id && row.folder) {
    return { ok: true, project: { id: row.id, name: row.project_name ?? "Untitled project", folder: row.folder, repository: await repositoryOf(admin, row.id) }, from: null };
  }
  // On a machine of its own: moved in as any project is.
  if (!row.host_task_id) {
    const moved = await moveIn(admin, { ...to, current_task_id: null } as Bot, { project: row.id });
    return moved.ok ? { ok: true, project: moved.project, from: null } : moved;
  }

  const name = row.project_name ?? "Untitled project";
  const { data: holder } = await admin.from("tensor_bots").select("name").eq("task_id", row.host_task_id).maybeSingle();
  const fromName = (holder as { name: string } | null)?.name ?? null;
  const folder = await freeFolder(admin, to.task_id, name);
  let carried = await carryBetween(admin, to.user_id, { taskId: row.host_task_id, path: `${WORKSPACE}/${row.folder}` }, { taskId: to.task_id, folder });
  const repository = await repositoryOf(admin, row.id);
  if (!carried.ok && repository && /too big/i.test(carried.error)) carried = await cloneInto(admin, to, row.id, folder);
  if (!carried.ok) return carried;

  const oldHost = row.host_task_id;
  const oldFolder = row.folder;
  const { error } = await admin.from(TASKS).update({ host_task_id: to.task_id, folder, updated_at: new Date().toISOString() }).eq("id", row.id);
  if (error) throw error;
  // Its copy there, if it had one, gives way to the project itself.
  const { data: copy } = await admin.from(COPIES).select("folder").eq("project_id", row.id).eq("host_task_id", to.task_id).maybeSingle();
  if (copy) {
    await admin.from(COPIES).delete().eq("project_id", row.id).eq("host_task_id", to.task_id);
    await onComputer(admin, to.user_id, to.task_id, (client) => run(client, ["rm", "-rf", (copy as { folder: string }).folder])).catch(() => undefined);
  }
  // The old computer's folder goes; what was in it is on the new one now.
  if (oldFolder && /^projects\/[a-z0-9-]+$/.test(oldFolder)) {
    await onComputer(admin, to.user_id, oldHost, (client) => run(client, ["rm", "-rf", oldFolder])).catch(() => undefined);
  }
  await admin.from("tensor_bots").update({ current_task_id: row.id }).eq("id", to.id);
  return { ok: true, project: { id: row.id, name, folder, repository }, from: fromName };
}

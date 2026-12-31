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
 *
 * A project is shared the way a team shares a repository: it has one shared copy (its GitHub
 * repository when it is connected to one, else one Tensor keeps on the gateway, cloud/gateway/src/
 * git.ts), and every bot working on it has its own working copy on its own computer, cloned from
 * there. On GitHub each bot works on a branch of its own and opens pull requests; on Tensor's they
 * all work on main, pulling before and pushing after, as a small team does. The first computer a
 * project came to is its row's host; the others are its copies (6700_tensor_project_copies.sql).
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
  /** Where its shared copy is: their GitHub repository, or Tensor's. */
  shared?: "github" | "tensor";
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
    shared: repos.has(row.id) ? ("github" as const) : ("tensor" as const),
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
      .map((copy) => ({
        id: copy.project_id,
        name: names.get(copy.project_id)!,
        folder: copy.folder,
        repository: repos.get(copy.project_id) ?? null,
        branch: copy.branch,
        shared: repos.has(copy.project_id) ? ("github" as const) : ("tensor" as const),
      })),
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
export async function onComputer<T>(admin: Admin, userId: string, taskId: string, work: (client: import("@/lib/tensor-runtime-client").RuntimeClient) => Promise<T>): Promise<T> {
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

export async function run(client: import("@/lib/tensor-runtime-client").RuntimeClient, command: string[], timeoutMs = 120_000): Promise<Exec> {
  return client.request<Exec>("command/exec", { command, cwd: WORKSPACE, timeoutMs }, timeoutMs + 15_000);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

// ---------------------------------------------------------------------------------------------
// A project's shared copy on Tensor (for one not on GitHub)

/** The shared copy's address, with a fresh token for this project in it. */
async function tensorRemote(userId: string, projectId: string): Promise<string> {
  const { readTensorCloudConfig, gatewayHttpUrl, signGitToken } = await import("@/lib/tensor-cloud");
  const config = readTensorCloudConfig();
  if (!config) throw new Error("Computers are not available here yet.");
  const base = new URL(gatewayHttpUrl(config.gatewayUrl));
  return `${base.protocol}//tensor:${signGitToken(userId, projectId, config.ticketSecret)}@${base.host}/v1/git/${projectId}.git`;
}

const IDENTITY = `git config user.email >/dev/null || git config user.email bots@tensorade.app; git config user.name >/dev/null || git config user.name Tensor`;

/**
 * Makes sure a project's shared copy on Tensor has its work in it: pushed from a folder that holds
 * it (made a git repository, and what is there committed, first) when the shared copy is still
 * empty. The folder's origin becomes the shared copy, so whoever works there pushes to it.
 */
async function shareFrom(admin: Admin, userId: string, projectId: string, holder: { taskId: string; path: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  const remote = await tensorRemote(userId, projectId);
  const done = await onComputer(admin, userId, holder.taskId, (client) =>
    run(
      client,
      [
        "sh",
        "-c",
        [
          `set -e; cd ${shellQuote(holder.path)}`,
          `[ -d .git ] || git init -q -b main`,
          IDENTITY,
          `(git remote get-url origin >/dev/null 2>&1 && git remote set-url origin ${shellQuote(remote)}) || git remote add origin ${shellQuote(remote)}`,
          // Already shared: nothing to seed. Otherwise what is there goes up as the first of it.
          `if [ -z "$(git ls-remote --heads origin 2>/dev/null)" ]; then git add -A; git commit -qm "Shared on Tensor" >/dev/null 2>&1 || git rev-parse -q --verify HEAD >/dev/null || git commit --allow-empty -qm "Shared on Tensor"; git branch -M main; git push -q origin main 2>&1; fi`,
        ].join("; "),
      ],
      300_000,
    ),
  ).catch((failure: unknown) => ({ exitCode: 1, stdout: "", stderr: failure instanceof Error ? failure.message : "" }));
  if (done.exitCode !== 0) return { ok: false, error: `Its work could not be shared: ${(done.stdout || done.stderr).replace(/tensor:[^@]+@/g, "").slice(-300)}` };
  return { ok: true };
}

/** Clones a project's shared copy on Tensor into a folder on the bot's computer, on main. */
async function cloneShared(admin: Admin, bot: Bot, projectId: string, folder: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const remote = await tensorRemote(bot.user_id, projectId);
  const done = await onComputer(admin, bot.user_id, bot.task_id!, (client) =>
    run(client, ["sh", "-c", `set -e; mkdir -p projects; git clone -q ${shellQuote(remote)} ${shellQuote(folder)} 2>&1; cd ${shellQuote(folder)}; ${IDENTITY}`], 300_000),
  );
  if (done.exitCode !== 0) return { ok: false, error: `Its shared copy could not be cloned: ${(done.stdout || done.stderr).replace(/tensor:[^@]+@/g, "").slice(-300)}` };
  return { ok: true };
}

/** A working copy's way to the shared copy, its token renewed (on Tensor's; GitHub's is given per push). */
async function renewRemote(admin: Admin, bot: Bot, projectId: string, folder: string): Promise<void> {
  const remote = await tensorRemote(bot.user_id, projectId);
  await onComputer(admin, bot.user_id, bot.task_id!, (client) =>
    run(client, ["sh", "-c", `cd ${shellQuote(folder)} 2>/dev/null && ([ -d .git ] || git init -q -b main) && ${IDENTITY} && ((git remote get-url origin >/dev/null 2>&1 && git remote set-url origin ${shellQuote(remote)}) || git remote add origin ${shellQuote(remote)})`]),
  ).catch(() => undefined);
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
export async function moveIn(admin: Admin, given: Bot, what: MoveIn): Promise<{ ok: true; project: HostedProject; moved: boolean } | { ok: false; error: string; code?: string }> {
  // A bot gets its computer the first time it has something to put on it.
  const bot = given.task_id ? given : await (await import("@/lib/tensor-bots")).ensureBotComputer(admin, given);
  if (!bot.task_id) return { ok: false, error: "Computers are part of Tensor's paid plans.", code: "plan_required" };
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
    const id = (data as { id: string }).id;
    // A git repository from the start, its shared copy on Tensor as origin, for other bots to join.
    await renewRemote(admin, bot, id, folder);
    return { ok: true, project: { id, name, folder, repository: null, shared: "tensor" }, moved: true };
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
    // Put here before projects had folders: its files are gathered into the folder on record.
    await gatherIntoFolder(admin, bot.user_id, host, row.id, row.folder).catch((failure: unknown) => {
      console.error(`[Tensor Bots] Gathering project ${row.id} into ${row.folder} failed`, failure);
    });
    const repository = await repositoryOf(admin, row.id);
    if (!repository) await renewRemote(admin, bot, row.id, row.folder);
    return { ok: true, project: { id: row.id, name, folder: row.folder, repository, shared: repository ? "github" : "tensor" }, moved: false };
  }
  if (row.host_task_id) {
    // On another bot's computer too: this bot works on its own copy, cloned from the shared one.
    const { data: kept } = await admin.from(COPIES).select("folder, branch").eq("project_id", row.id).eq("host_task_id", host).maybeSingle();
    const repository = await repositoryOf(admin, row.id);
    if (kept) {
      const copy = kept as { folder: string; branch: string };
      if (!repository) await renewRemote(admin, bot, row.id, copy.folder);
      return { ok: true, project: { id: row.id, name, folder: copy.folder, repository, branch: copy.branch, shared: repository ? "github" : "tensor" }, moved: false };
    }
    if (!repository) {
      // Its shared copy on Tensor: seeded from the computer it is on, the first time, then cloned here.
      if (!row.folder) return { ok: false, error: `${name} has no files to share yet.` };
      const shared = await shareFrom(admin, bot.user_id, row.id, { taskId: row.host_task_id, path: `${WORKSPACE}/${row.folder}` });
      if (!shared.ok) return shared;
      const folder = await freeFolder(admin, host, name);
      const cloned = await cloneShared(admin, bot, row.id, folder);
      if (!cloned.ok) return cloned;
      const { error } = await admin.from(COPIES).insert({ project_id: row.id, host_task_id: host, bot_id: bot.id, user_id: bot.user_id, folder, branch: "main" });
      if (error) throw error;
      return { ok: true, project: { id: row.id, name, folder, repository: null, branch: "main", shared: "tensor" }, moved: true };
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
    return { ok: true, project: { id: row.id, name, folder, repository, branch, shared: "github" }, moved: true };
  }

  // On a machine of its own: from GitHub when it is connected (the code as pushed), else its files
  // carried over as they are, without what builds make again (node_modules, build output).
  const folder = await freeFolder(admin, host, name);
  const repository = await repositoryOf(admin, row.id);
  if (repository) {
    const cloned = await cloneInto(admin, bot, row.id, folder);
    if (!cloned.ok) return cloned;
  } else {
    // Its shared copy on Tensor first: once it has work in it, that is the project (every bot may
    // have left it since). Only a project never shared is carried from a machine of its own.
    const cloned = await cloneShared(admin, bot, row.id, folder);
    if (!cloned.ok) return cloned;
    const empty = await onComputer(admin, bot.user_id, host, (client) => run(client, ["sh", "-c", `git -C ${shellQuote(folder)} rev-parse -q --verify HEAD >/dev/null || echo empty`]));
    if (empty.stdout.includes("empty") && row.machine_id) {
      await onComputer(admin, bot.user_id, host, (client) => run(client, ["rm", "-rf", folder]));
      const carried = await carry(admin, bot, row.id, folder);
      if (!carried.ok) return carried;
      // Shared from here on: its work goes up as the shared copy's first.
      const shared = await shareFrom(admin, bot.user_id, row.id, { taskId: host, path: `${WORKSPACE}/${folder}` });
      if (!shared.ok) return shared;
    }
  }
  const { error } = await admin.from(TASKS).update({ host_task_id: host, folder, status: "stopped", updated_at: new Date().toISOString() }).eq("id", row.id);
  if (error) throw error;
  return { ok: true, project: { id: row.id, name, folder, repository, shared: repository ? "github" : "tensor" }, moved: true };
}

/** What on a computer's top level is never a project's: the computer's own, and the folders of projects. */
const COMPUTER_OWN = new Set([".", "..", ".agents", ".tensor", ".codex", ".cache", ".config", ".npm", "projects"]);

/** Whether a top-level name, left loose, belongs to a project rather than to the computer. */
export function isLooseProjectFile(name: string): boolean {
  return !COMPUTER_OWN.has(name);
}

/**
 * A project whose folder on record is not on its computer, while its files lie loose at the
 * computer's top level (put there before projects had folders): they are moved into the folder,
 * nothing removed. Only when it is the computer's one project, so the loose files can only be its.
 */
async function gatherIntoFolder(admin: Admin, userId: string, host: string, projectId: string, folder: string): Promise<void> {
  const [{ count: homes }, { count: copies }] = await Promise.all([
    admin.from(TASKS).select("id", { count: "exact", head: true }).eq("host_task_id", host).neq("id", projectId).not("status", "in", "(deleted,failed)"),
    admin.from(COPIES).select("project_id", { count: "exact", head: true }).eq("host_task_id", host),
  ]);
  if ((homes ?? 0) > 0 || (copies ?? 0) > 0) return;
  const keep = [...COMPUTER_OWN].filter((name) => name !== "." && name !== "..").map((name) => `-e ${shellQuote(`^${name.replace(/\./g, "\\.")}$`)}`).join(" ");
  const script = [
    "set -e",
    `[ -d ${shellQuote(folder)} ] && exit 0`,
    // Something of a project lies loose: a package, a page, sources or its history.
    "[ -e package.json ] || [ -e index.html ] || [ -d src ] || [ -d .git ] || exit 0",
    `mkdir -p ${shellQuote(folder)}`,
    `ls -A | grep -v ${keep} | while IFS= read -r name; do mv -- "$name" ${shellQuote(folder)}/; done`,
    "chown -R tensor:tensor projects 2>/dev/null || true",
    "echo gathered",
  ].join("\n");
  const done = await onComputer(admin, userId, host, (client) => run(client, ["sh", "-c", script]));
  if (done.exitCode !== 0) throw new Error(done.stderr.slice(-300) || "It could not be gathered.");
  if (done.stdout.includes("gathered")) console.info(`[Tensor Bots] Gathered project ${projectId}'s loose files into ${folder}`);
}

async function keptLimit(admin: Admin, userId: string): Promise<{ ok: false; error: string; code: string } | null> {
  const tasks = await import("@/lib/tensor-cloud-tasks");
  if (!(await tasks.readCloudAccess(admin, userId)).tasks) return { ok: false, error: "Projects are part of Tensor's paid plans.", code: "plan_required" };
  return tasks.activeProjectLimit(admin, userId);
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
        `- ${project.name}: ${WORKSPACE}/${project.folder}${
          project.repository
            ? ` (GitHub ${project.repository})${project.branch ? `, your own copy on branch ${project.branch}: other bots work on it too, so you push this branch and open a pull request` : ""}`
            : ", shared through Tensor with any other bot on it: git pull --rebase origin main before you start, commit and git push origin main when done"
        }${project.id === focus ? " (the one you worked on last)" : ""}`,
    )
    .join("\n");
  return `The projects on your computer, each in its own folder:\n${list}\nTo work on one, name it in work_on_computer's project; one of theirs not here yet (a Tensor project or a GitHub repository) is put on your computer first (your own copy of it; other bots can have theirs). For something new, give new_project.`;
}

/** One of their projects by id or name. */
async function findProject(admin: Admin, userId: string, which: string): Promise<ProjectRow | null> {
  const query = admin.from(TASKS).select("id, user_id, project_name, status, archived_at, machine_id, host_task_id, folder").eq("user_id", userId).is("archived_at", null);
  const isId = /^[0-9a-f-]{36}$/i.test(which);
  const { data } = isId
    ? await query.eq("id", which).maybeSingle()
    : await query.ilike("project_name", which.trim().replace(/[%_]/g, "")).not("status", "in", "(deleted,failed,spare)").limit(1).maybeSingle();
  return (data as ProjectRow | null) ?? null;
}

/**
 * Puts a project on another bot's computer as well, as a team adds someone to a repository: that
 * bot gets its own working copy, cloned from the shared one, and the bots already on it keep theirs.
 */
export async function shareProject(admin: Admin, to: Bot, which: string): Promise<{ ok: true; project: HostedProject } | { ok: false; error: string }> {
  if (!to.task_id) to = await (await import("@/lib/tensor-bots")).ensureBotComputer(admin, to);
  if (!to.task_id) return { ok: false, error: "Computers are part of Tensor's paid plans." };
  const row = await findProject(admin, to.user_id, which);
  if (!row) return { ok: false, error: "No project by that name." };
  const moved = await moveIn(admin, to, { project: row.id });
  return moved.ok ? { ok: true, project: moved.project } : moved;
}

/**
 * Takes a project off a bot's computer: its working copy goes, after what it had is in the shared
 * copy (pushed first on Tensor's; on GitHub, its branch is there already when it pushed). The
 * project stays, with the other bots on it, or in its shared copy alone when none are left.
 */
export async function leaveProject(admin: Admin, bot: Bot, which: string): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  if (!bot.task_id) return { ok: false, error: `${bot.name} has no computer.` };
  const row = await findProject(admin, bot.user_id, which);
  if (!row) return { ok: false, error: "No project by that name." };
  const name = row.project_name ?? "Untitled project";
  const repository = await repositoryOf(admin, row.id);
  const { data: kept } = await admin.from(COPIES).select("folder").eq("project_id", row.id).eq("host_task_id", bot.task_id).maybeSingle();
  const folder = row.host_task_id === bot.task_id ? row.folder : ((kept as { folder: string } | null)?.folder ?? null);
  if (!folder) return { ok: false, error: `${name} is not on ${bot.name}'s computer.` };

  // What is there goes into the shared copy first, so nothing is lost with the folder.
  if (repository) {
    // On GitHub: its work must be pushed already (pushes need the project's GitHub access, given per push).
    const state = await onComputer(admin, bot.user_id, bot.task_id, (client) =>
      run(client, ["sh", "-c", `cd ${shellQuote(folder)} && git status --porcelain | head -1 && git log --oneline @{u}..HEAD 2>/dev/null | head -1`]),
    ).catch(() => null);
    if (state && state.stdout.trim()) return { ok: false, error: `${bot.name} has work on ${name} that is not on GitHub yet. Push it first (the github tool's push_access), then it can leave.` };
  } else {
    const shared = await shareFrom(admin, bot.user_id, row.id, { taskId: bot.task_id, path: `${WORKSPACE}/${folder}` });
    if (!shared.ok) return shared;
    const pushed = await onComputer(admin, bot.user_id, bot.task_id, (client) =>
      run(client, ["sh", "-c", `cd ${shellQuote(folder)} && ${IDENTITY} && git add -A && (git commit -qm "Work from ${bot.name.replace(/[^A-Za-z0-9 ]/g, "")}" >/dev/null 2>&1 || true) && git pull -q --rebase origin main 2>&1 && git push -q origin HEAD:main 2>&1`], 300_000),
    ).catch((failure: unknown) => ({ exitCode: 1, stdout: "", stderr: failure instanceof Error ? failure.message : "" }));
    if (pushed.exitCode !== 0) return { ok: false, error: `Its last work could not be put in the shared copy, so it stays: ${(pushed.stdout || pushed.stderr).replace(/tensor:[^@]+@/g, "").slice(-300)}` };
  }

  if (row.host_task_id === bot.task_id) {
    // Another bot on it becomes where it is; with none, it lives in its shared copy alone.
    const { data: others } = await admin.from(COPIES).select("host_task_id, folder").eq("project_id", row.id).limit(1);
    const next = ((others ?? []) as Array<{ host_task_id: string; folder: string }>)[0];
    const { error } = await admin.from(TASKS).update({ host_task_id: next?.host_task_id ?? null, folder: next?.folder ?? null, updated_at: new Date().toISOString() }).eq("id", row.id);
    if (error) throw error;
    if (next) await admin.from(COPIES).delete().eq("project_id", row.id).eq("host_task_id", next.host_task_id);
  } else {
    await admin.from(COPIES).delete().eq("project_id", row.id).eq("host_task_id", bot.task_id);
  }
  if (/^projects\/[a-z0-9-]+$/.test(folder)) {
    await onComputer(admin, bot.user_id, bot.task_id, (client) => run(client, ["rm", "-rf", folder])).catch(() => undefined);
  }
  await admin.from("tensor_bots").update({ current_task_id: null }).eq("id", bot.id).eq("current_task_id", row.id);
  return { ok: true, name };
}

// ---------------------------------------------------------------------------------------------
// The bot's tools on its computer, kept current.

type ToolFile = { path: string; text: string };

/** The web's address, and its www one: whichever answers (the bare domain's certificate has failed, 2026-12-21). */
const TOOL_ORIGINS = [...new Set([ORIGIN, "https://www.tensorade.app"])];

/** The guide, command and skills for a computer, from the web. Throws, saying why, when no address gives them. */
export async function fetchTools(computerId: string, origins = TOOL_ORIGINS): Promise<ToolFile[]> {
  const problems: string[] = [];
  for (const origin of origins) {
    try {
      const response = await fetch(`${origin}/api/tools?project=${encodeURIComponent(computerId)}`, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      const files = response.ok ? ((await response.json()) as { files?: ToolFile[] }).files : undefined;
      if (files?.length) return files;
      problems.push(`${origin}: answered ${response.status} without them`);
    } catch (failure) {
      problems.push(`${origin}: ${failure instanceof Error ? failure.message : String(failure)}`);
    }
  }
  throw new Error(`The project's tools could not be fetched (${problems.join("; ")})`);
}

/**
 * Writes the current guide, project command and skills onto a computer (the web's app/api/tools,
 * what a project's page writes as it connects): a bot's computer is rarely opened in a page, so
 * without this it would keep an old command. Best effort: the work goes on either way.
 */
export async function refreshTools(client: import("@/lib/tensor-runtime-client").RuntimeClient, computerId: string): Promise<void> {
  try {
    for (const file of await fetchTools(computerId)) {
      if (!file.path.startsWith("/data/home/")) continue;
      await client.request("fs/createDirectory", { path: file.path.slice(0, file.path.lastIndexOf("/")), recursive: true });
      await client.request("fs/writeFile", { path: file.path, dataBase64: Buffer.from(file.text).toString("base64") });
    }
    // One GitHub: git here signs in to github.com with the GitHub they connected, asked for when
    // needed through the tensor command (lib/tensor-git-credential.ts), never stored here. It says
    // which repository it is for, so that what it is given reaches that one only.
    await run(client, ["git", "config", "--global", "credential.https://github.com.useHttpPath", "true"]);
    await run(client, ["git", "config", "--global", "credential.https://github.com.helper", "!node /data/home/tools/tensor.mjs git-credential"]);
  } catch (failure) {
    console.error("[Tensor Bots] Refreshing a computer's tools failed", failure);
  }
}

/** Refreshes a bot's computer's tools, on a connection of its own (before a job starts). */
export async function refreshComputerTools(admin: Admin, userId: string, computerId: string): Promise<void> {
  await onComputer(admin, userId, computerId, (client) => refreshTools(client, computerId)).catch((failure: unknown) => {
    console.error("[Tensor Bots] Reaching a computer to refresh its tools failed", failure);
  });
}

// ---------------------------------------------------------------------------------------------
// The bot at its own computer: a quick look or command, answered in the same reply.

/** The longest a quick command may run: anything longer is real work, done as a job. */
const QUICK_MS = 60_000;
/** How much of what it printed comes back. */
const QUICK_OUTPUT = 8_000;

/**
 * Runs one quick command on a bot's own computer, as the bot would at its own machine: in a
 * project's folder when one is named, else at the computer's top level (where its projects'
 * folders are). Waits for a computer still waking. Never for long work: that is a job.
 */
export async function useComputer(
  admin: Admin,
  given: Bot,
  input: { command: string; project?: string | null },
): Promise<{ ok: true; exitCode: number; output: string; where: string } | { ok: false; error: string }> {
  const { ensureBotComputer } = await import("@/lib/tensor-bots");
  const bot = await ensureBotComputer(admin, given);
  if (!bot.task_id) return { ok: false, error: "You have no computer on this plan." };
  const cwd = WORKSPACE;
  // A project is its own computer (lib/tensor-move-out.ts): named, the command runs there.
  let computerId = bot.task_id;
  if (input.project?.trim()) {
    const found = await findProject(admin, bot.user_id, input.project);
    if (!found) return { ok: false, error: `There is no project of theirs named "${input.project.trim()}".` };
    computerId = found.id;
  }
  for (let tries = 0; ; tries += 1) {
    try {
      const done = await onComputer(admin, bot.user_id, computerId, async (client) => {
        await refreshTools(client, computerId);
        return client.request<Exec>("command/exec", { command: ["bash", "-lc", input.command], cwd, timeoutMs: QUICK_MS }, QUICK_MS + 15_000);
      });
      const output = [done.stdout, done.stderr].filter(Boolean).join(done.stdout && done.stderr ? "\n" : "").trim();
      return {
        ok: true,
        exitCode: done.exitCode,
        output: output.length > QUICK_OUTPUT ? `…${output.slice(-QUICK_OUTPUT)}` : output,
        where: cwd,
      };
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "It could not be reached.";
      // Still waking: asked again shortly, a few times.
      if (/could not be opened|getting ready|moving this project|ECONNREFUSED/i.test(message) && tries < 8) {
        await new Promise((done) => setTimeout(done, 3_000));
        continue;
      }
      return { ok: false, error: message };
    }
  }
}

/** A bot's own recent jobs on its computer, newest first: what it set off, and how each stands. */
export async function recentJobs(admin: Admin, botId: string, limit = 8) {
  const { data } = await admin
    .from("tensor_bot_jobs")
    .select("id, job, status, error, started_at, finished_at")
    .eq("bot_id", botId)
    .order("started_at", { ascending: false })
    .limit(limit);
  const now = Date.now();
  const minutes = (at: string) => Math.max(0, Math.round((now - new Date(at).getTime()) / 60_000));
  return ((data ?? []) as Array<{ id: string; job: string; status: string; error: string | null; started_at: string; finished_at: string | null }>).map((row) => ({
    job: row.job.slice(0, 200),
    status: row.status,
    ...(row.error ? { error: row.error.slice(0, 300) } : {}),
    started_minutes_ago: minutes(row.started_at),
    ...(row.finished_at ? { took_minutes: Math.round((new Date(row.finished_at).getTime() - new Date(row.started_at).getTime()) / 60_000) } : {}),
  }));
}

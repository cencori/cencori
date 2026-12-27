import { waitUntil } from "@vercel/functions";
import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import {
  normalizeProjectName,
  normalizeRepositoryRef,
  normalizeRepositoryUrl,
  normalizeTaskTitle,
  readTensorCloudConfig,
  sandboxMachineRequest,
} from "@/lib/tensor-cloud";
import {
  chatJson,
  claimSpare,
  ensureSpare,
  insertChat,
  insertTask,
  listAccessibleTasks,
  listChats,
  listRunningFor,
  listTasks,
  makeRoomFor,
  MAX_KEPT_TASKS,
  projectJson,
  projectsAmong,
  readCloudAccess,
  reconcileTasks,
  RunningTaskLimitError,
  taskJson,
  updateTask,
} from "@/lib/tensor-cloud-tasks";
import { createProject, prepareSpare, STILL_WORKING } from "@/lib/tensor-cloud-projects";
import { chatsWorkedFrom } from "@/lib/tensor-project-work";
import { person, sharedWith } from "@/lib/tensor-teams";
import { SandboxMachines } from "@/lib/tensor-agent37";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/** The account's projects and chats, most recently used first. */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const config = readTensorCloudConfig();
  if (!config) return json({ error: "Tensor on the web is not available yet." }, 503);

  try {
    const [own, listed, shared, workedFrom] = await Promise.all([
      readCloudAccess(session.admin, session.user.id),
      // Their own projects and those shared with them (lib/tensor-teams.ts).
      listAccessibleTasks(session.admin, session.user.id),
      sharedWith(session.admin, session.user.id),
      // Best effort: without it a project opens on its own page.
      chatsWorkedFrom(session.admin, session.user.id).catch(() => new Map<string, string>()),
    ]);
    const tasks = await reconcileTasks(session.admin, new SandboxMachines(config), listed);
    const chats = await listChats(session.admin, session.user.id, tasks);
    // Whoever can start a chat gets a spare workspace made behind this response, so their next
    // chat starts without waiting for one to be built. A spare is the person's own: a team's
    // projects are made fresh, on its owner's account.
    if (own.tasks) waitUntil(prepareSpare(session.admin, config, session.user.id));
    // A shared project carries whose it is and the viewer's role on it, for the site to show.
    const roles = new Map(shared.map((one) => [one.taskId, one.role]));
    const owners = [...new Set(shared.map((one) => one.ownerId))];
    const names = new Map(
      await Promise.all(owners.map(async (id) => [id, (await person(session.admin, id).catch(() => null))?.name ?? "Someone"] as const)),
    );
    return json({
      // Someone a project is shared with builds in it on its owner's plan, whatever their own.
      access: { ...own, tasks: own.tasks || shared.length > 0 },
      // Projects are listed in their own right: one exists before its first chat, and after its
      // last, so it cannot be worked out from the chats.
      projects: projectsAmong(tasks).map((task) => ({
        ...projectJson(task),
        chatId: workedFrom.get(task.id) ?? null,
        team: task.user_id === session.user.id ? null : { id: task.user_id, name: names.get(task.user_id) ?? "Someone", role: roles.get(task.id) ?? "member" },
      })),
      chats: chats.map(({ chat, task }) => chatJson(chat, task)),
    });
  } catch (error) {
    console.error("[Tensor Cloud] Listing tasks failed", error);
    return json({ error: "Tensor could not load your chats." }, 503);
  }
}

/**
 * Starts a task: a row here, then a sandbox on Fly with the repository cloned into it.
 *
 * The row comes first and the machine is named after it, so a machine can always be traced to a
 * task and an account. A machine that could not be created leaves a `failed` row, never a machine
 * nobody knows about.
 */
export async function POST(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const config = readTensorCloudConfig();
  if (!config) return json({ error: "Tensor on the web is not available yet." }, 503);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "That request is invalid." }, 400);
  }
  // A repository is optional: without one the task starts in an empty workspace. One that is
  // given must be valid; a typo is an error, not a silent fall back to starting from nothing.
  const given = (value: unknown) => value !== undefined && value !== null && value !== "";
  const repositoryUrl = given(body.repositoryUrl) ? normalizeRepositoryUrl(body.repositoryUrl) : null;
  if (given(body.repositoryUrl) && !repositoryUrl) {
    return json({ error: "Enter a public GitHub repository, like https://github.com/owner/name." }, 400);
  }
  const hasRef = repositoryUrl !== null && given(body.repositoryRef);
  const repositoryRef = hasRef ? normalizeRepositoryRef(body.repositoryRef) : null;
  if (hasRef && !repositoryRef) return json({ error: "That branch name is not valid." }, 400);
  // What is created here is a project: a workspace with a name, made new or imported from a
  // repository (which names it, unless a name is given). Chats are started in it afterwards,
  // by the project's own chats route. A title asks for a first chat to be made along with it.
  const title = normalizeTaskTitle(body.title);
  const projectName =
    normalizeProjectName(body.projectName) ??
    (repositoryUrl ? repositoryUrl.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "") : null);
  if (!projectName) {
    return json({ error: "Give the project a name.", code: "project_required" }, 400);
  }

  // A project is always made in the account of whoever makes it; it is shared afterwards, from
  // its settings (lib/tensor-teams.ts). viewer and owner are kept apart for what follows.
  const viewer = session.user.id;
  const owner = viewer;

  try {
    const access = await readCloudAccess(session.admin, owner);
    if (!access.tasks) {
      return json(
        {
          error:
            owner === viewer
              ? "Tensor on the web is part of Tensor's paid plans. Choose a plan to start."
              : "This team's plan does not include Tensor on the web right now.",
          code: "plan_required",
        },
        402,
      );
    }
    const fly = new SandboxMachines(config);
    const existing = await reconcileTasks(session.admin, fly, await listTasks(session.admin, owner));
    // Bots' computers are the bots', not chats of theirs.
    if (existing.filter((row) => (row.kind ?? "project") !== "computer").length >= MAX_KEPT_TASKS) {
      return json(
        { error: "You have reached the number of chats you can keep. Delete one to start another.", code: "kept_limit" },
        409,
      );
    }
    const made = await createProject(session.admin, config, {
      owner,
      viewer,
      title,
      projectName,
      repositoryUrl,
      repositoryRef,
    });
    if (!made.ok) return json({ error: made.error, ...(made.code ? { code: made.code } : {}) }, made.status);
    return json({ task: taskJson(made.task), project: projectJson(made.task), chat: made.chat ? chatJson(made.chat, made.task) : null }, 201);
  } catch (error) {
    if (error instanceof RunningTaskLimitError) {
      return json({ error: STILL_WORKING, code: "running_limit" }, 409);
    }
    console.error("[Tensor Cloud] Starting a task failed", error);
    return json({ error: "Tensor could not start this task." }, 503);
  }
}

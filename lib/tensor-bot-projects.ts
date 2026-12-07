import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import type { Bot } from "@/lib/tensor-bots";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * What a bot is working on (database/brimble/6400_tensor_bot_current_project.sql): its own
 * computer, or one of its owner's projects. They choose by saying so in its conversation ("let's
 * work on Nigeria", "build me a booking site": the bot's use_project) or in the panel beside it.
 * Its jobs run there, in a chat of its own inside that project, and the panel shows it.
 */

const BOTS = "tensor_bots";
const LINKS = "tensor_bot_projects";
const TASKS = "tensor_cloud_tasks";

export type WorkingOn = {
  taskId: string;
  name: string;
  /** Its own computer, not one of their projects. */
  own: boolean;
};

export type ProjectChoice = { own: true } | { projectId: string } | { name: string } | { create: string } | { repository: number | string };

type TaskRow = { id: string; user_id: string; project_name: string | null; status: string; archived_at: string | null };

function usable(task: TaskRow | null, userId: string): task is TaskRow {
  return Boolean(task && task.user_id === userId && !task.archived_at && !["deleted", "failed", "spare"].includes(task.status));
}

/** Where its work goes now: the project it is on, or its own computer. Null when it has neither. */
export async function workingOn(admin: Admin, bot: Bot): Promise<WorkingOn | null> {
  if (bot.current_task_id && bot.current_task_id !== bot.task_id) {
    const { data } = await admin.from(TASKS).select("id, user_id, project_name, status, archived_at").eq("id", bot.current_task_id).maybeSingle();
    const task = data as TaskRow | null;
    if (usable(task, bot.user_id)) return { taskId: task.id, name: task.project_name ?? "Untitled project", own: false };
    // Gone since (deleted, archived): back to its own computer.
    await admin.from(BOTS).update({ current_task_id: null }).eq("id", bot.id);
  }
  return bot.task_id ? { taskId: bot.task_id, name: bot.name, own: true } : null;
}

/** The projects a bot can be put on: its own computer first, then theirs, the ones it worked on first. */
export async function botProjects(admin: Admin, bot: Bot): Promise<{ current: WorkingOn | null; projects: Array<{ projectId: string; name: string; own: boolean; worked: boolean }> }> {
  const [current, { data: tasks }, { data: links }, { data: bots }] = await Promise.all([
    workingOn(admin, bot),
    admin
      .from(TASKS)
      .select("id, user_id, project_name, status, archived_at, updated_at")
      .eq("user_id", bot.user_id)
      .not("project_name", "is", null)
      .is("archived_at", null)
      .not("status", "in", "(deleted,failed,spare)")
      .order("updated_at", { ascending: false })
      .limit(50),
    admin.from(LINKS).select("task_id").eq("bot_id", bot.id),
    // Other bots' own computers are theirs, not projects to put this one on.
    admin.from(BOTS).select("task_id").eq("user_id", bot.user_id).not("task_id", "is", null),
  ]);
  const worked = new Set(((links ?? []) as Array<{ task_id: string }>).map((link) => link.task_id));
  const computers = new Set(((bots ?? []) as Array<{ task_id: string }>).map((row) => row.task_id));
  const theirs = ((tasks ?? []) as TaskRow[])
    .filter((task) => !computers.has(task.id))
    .map((task) => ({ projectId: task.id, name: task.project_name ?? "Untitled project", own: false, worked: worked.has(task.id) }))
    .sort((a, b) => Number(b.worked) - Number(a.worked));
  const own = bot.task_id ? [{ projectId: bot.task_id, name: bot.name, own: true, worked: true }] : [];
  return { current, projects: [...own, ...theirs] };
}

/**
 * Puts the bot on a project: its own computer, one of theirs (by id or by name), or a new one it
 * makes. It is linked to the project, so it is listed as one it has worked on.
 */
export async function chooseProject(
  admin: Admin,
  bot: Bot,
  choice: ProjectChoice,
): Promise<{ ok: true; on: WorkingOn } | { ok: false; error: string; code?: string }> {
  if ("own" in choice) {
    await admin.from(BOTS).update({ current_task_id: null, updated_at: new Date().toISOString() }).eq("id", bot.id);
    const on = await workingOn(admin, { ...bot, current_task_id: null });
    return on ? { ok: true, on } : { ok: false, error: "This bot has no computer yet." };
  }

  let task: TaskRow | null = null;
  // One of their GitHub repositories: the project made from it, made now if it has none.
  if ("repository" in choice) {
    const { projectForRepository } = await import("@/lib/tensor-github-work");
    const found = await projectForRepository(admin, bot.user_id, typeof choice.repository === "number" ? { id: choice.repository } : { name: choice.repository });
    if (!found.ok) return found;
    return chooseProject(admin, bot, { projectId: found.projectId });
  }
  if ("create" in choice) {
    const name = choice.create.trim().slice(0, 60);
    if (!name) return { ok: false, error: "Give the project a name." };
    const [{ readTensorCloudConfig }, tasks, { createProject }] = await Promise.all([
      import("@/lib/tensor-cloud"),
      import("@/lib/tensor-cloud-tasks"),
      import("@/lib/tensor-cloud-projects"),
    ]);
    const config = readTensorCloudConfig();
    if (!config) return { ok: false, error: "Projects are not available here yet." };
    if (!(await tasks.readCloudAccess(admin, bot.user_id)).tasks) return { ok: false, error: "Projects are part of Tensor's paid plans.", code: "plan_required" };
    const kept = (await tasks.listTasks(admin, bot.user_id)).filter((row) => !["failed", "deleted", "spare"].includes(row.status));
    if (kept.length >= tasks.MAX_KEPT_TASKS) return { ok: false, error: "They have reached the number of projects they can keep. Delete one first.", code: "kept_limit" };
    const made = await createProject(admin, config, { owner: bot.user_id, viewer: bot.user_id, title: null, projectName: name, repositoryUrl: null, repositoryRef: null });
    if (!made.ok) return { ok: false, error: made.error, ...(made.code ? { code: made.code } : {}) };
    task = { id: made.task.id, user_id: bot.user_id, project_name: name, status: made.task.status, archived_at: null };
  } else {
    const query = admin.from(TASKS).select("id, user_id, project_name, status, archived_at").eq("user_id", bot.user_id).is("archived_at", null);
    const { data } =
      "projectId" in choice
        ? await query.eq("id", choice.projectId).maybeSingle()
        : await query.ilike("project_name", choice.name.trim().replace(/[%_]/g, "")).not("status", "in", "(deleted,failed,spare)").limit(1).maybeSingle();
    task = data as TaskRow | null;
    if (!usable(task, bot.user_id)) {
      // Not a project yet, but maybe one of their GitHub repositories by that name.
      if ("name" in choice) {
        const { projectForRepository } = await import("@/lib/tensor-github-work");
        const found = await projectForRepository(admin, bot.user_id, { name: choice.name });
        if (found.ok) return chooseProject(admin, bot, { projectId: found.projectId });
      }
      return { ok: false, error: "No project or GitHub repository by that name." };
    }
  }

  // Its own computer, chosen from the list: the same as going back to it.
  if (task.id === bot.task_id) return chooseProject(admin, bot, { own: true });
  const { linkProject } = await import("@/lib/tensor-bots");
  await linkProject(admin, bot.id, task.id, true);
  const { error } = await admin.from(BOTS).update({ current_task_id: task.id, updated_at: new Date().toISOString() }).eq("id", bot.id);
  if (error) throw error;
  return { ok: true, on: { taskId: task.id, name: task.project_name ?? "Untitled project", own: false } };
}

/**
 * The bot's chat inside a project, where its jobs there run: its own computer's home chat, or one
 * made for it the first time it works in someone's project, named after it.
 */
export async function botChatIn(admin: Admin, bot: Bot, taskId: string): Promise<string> {
  if (taskId === bot.task_id && bot.chat_id) return bot.chat_id;
  const { data: link } = await admin.from(LINKS).select("chat_id").eq("bot_id", bot.id).eq("task_id", taskId).maybeSingle();
  const kept = (link as { chat_id: string | null } | null)?.chat_id ?? null;
  if (kept) {
    const { data: chat } = await admin.from("tensor_cloud_chats").select("id").eq("id", kept).is("archived_at", null).maybeSingle();
    if (chat) return kept;
  }
  const { insertChat } = await import("@/lib/tensor-cloud-tasks");
  const chat = await insertChat(admin, { taskId, userId: bot.user_id, title: bot.name });
  await admin.from(LINKS).upsert({ bot_id: bot.id, task_id: taskId, chat_id: chat.id }, { onConflict: "bot_id,task_id" });
  return chat.id;
}

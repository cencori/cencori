import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import type { BotJob } from "@/lib/tensor-bot-jobs";
import { noDashes } from "@/lib/tensor-no-dashes";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * Classic Tensor's long work: from any of their chats, Tensor works on one of their projects (or a
 * new one) in the background, on that project's own computer and in that project's own
 * conversation, so the project keeps the whole of its history. The chat stays free meanwhile; a
 * card follows the work, and when it is over Tensor says what came of it in the chat, in its own
 * words, and their phone is told. The jobs are rows of tensor_bot_jobs with no bot and the
 * project's task_id (database/brimble/9330_tensor_chat_project_work.sql).
 */

const TABLE = "tensor_bot_jobs";

/** Who has it while it is tried out: Cencori's staff, everyone ("all"), or nobody ("off"). */
export async function chatWorkFor(userId: string): Promise<boolean> {
  const setting = (process.env.TENSOR_CHAT_WORK ?? "staff").trim().toLowerCase();
  if (setting === "all") return true;
  if (setting === "off") return false;
  const [{ adminUsers }, { checkInternalAccess }] = await Promise.all([import("@/lib/auth/admin-users"), import("@/lib/internal-access")]);
  const { data } = await adminUsers.getUserById(userId);
  return checkInternalAccess(userId, data?.user?.email ?? undefined);
}

/** A project's chat that the work goes into: its business's chat when it is one, else its latest. */
export async function projectChatFor(admin: Admin, taskId: string): Promise<string | null> {
  const { data: business } = await admin.from("tensor_project_businesses").select("project_id").eq("task_id", taskId).maybeSingle();
  if (business) {
    const { tensorBusinessOf } = await import("@/lib/tensor-business-owner");
    const found = await tensorBusinessOf(admin, business.project_id as string).catch(() => null);
    if (found) return found.chatId;
  }
  const { data } = await admin
    .from("tensor_cloud_chats")
    .select("id")
    .eq("task_id", taskId)
    .not("thread_id", "is", null)
    .is("archived_at", null)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as { id: string } | null)?.id ?? null;
}

type Place = { taskId: string; name: string; chatId: string; fresh: boolean };

/** One of their projects by name (case and spacing aside), the newest when two share it. */
async function findProject(admin: Admin, userId: string, name: string): Promise<{ id: string; name: string } | null> {
  const wanted = name.trim().toLowerCase().replace(/\s+/g, " ");
  const { data } = await admin
    .from("tensor_cloud_tasks")
    .select("id, project_name, kind")
    .eq("user_id", userId)
    .not("project_name", "is", null)
    .is("archived_at", null)
    .is("api_key_id", null)
    .not("status", "in", "(deleted,failed,spare)")
    .order("updated_at", { ascending: false })
    .limit(200);
  const rows = (data ?? []) as Array<{ id: string; project_name: string; kind?: string | null }>;
  const found = rows.find((row) => (row.kind ?? "project") === "project" && row.project_name.trim().toLowerCase().replace(/\s+/g, " ") === wanted);
  return found ? { id: found.id, name: found.project_name } : null;
}

/** Where the work goes: the project's chat, made when it has none yet. */
async function placeIn(admin: Admin, userId: string, project: { id: string; name: string }): Promise<Place> {
  const chatId = await projectChatFor(admin, project.id);
  if (chatId) return { taskId: project.id, name: project.name, chatId, fresh: false };
  const { insertChat } = await import("@/lib/tensor-cloud-tasks");
  const chat = await insertChat(admin, { taskId: project.id, userId, title: project.name });
  return { taskId: project.id, name: project.name, chatId: chat.id, fresh: true };
}

/** A new project for the work, made as the projects page makes one (plan and kept-projects limit first). */
async function newProject(admin: Admin, userId: string, name: string): Promise<{ ok: true; place: Place } | { ok: false; error: string }> {
  const projectName = name.trim().slice(0, 60);
  if (!projectName) return { ok: false, error: "Name the new project." };
  const [{ readTensorCloudConfig }, tasks, { createProject }, { SandboxMachines }] = await Promise.all([
    import("@/lib/tensor-cloud"),
    import("@/lib/tensor-cloud-tasks"),
    import("@/lib/tensor-cloud-projects"),
    import("@/lib/tensor-agent37"),
  ]);
  const config = readTensorCloudConfig();
  if (!config) return { ok: false, error: "Projects are not available here." };
  const access = await tasks.readCloudAccess(admin, userId);
  if (!access.tasks) return { ok: false, error: "Building projects is part of Tensor's paid plans: they need to choose a plan first." };
  const existing = await tasks.reconcileTasks(admin, new SandboxMachines(config), await tasks.listTasks(admin, userId));
  if (existing.filter((row) => (row.kind ?? "project") !== "computer").length >= tasks.MAX_KEPT_TASKS) {
    return { ok: false, error: "They have as many projects as their plan keeps: one has to be deleted or archived first." };
  }
  const made = await createProject(admin, config, { owner: userId, viewer: userId, title: projectName, projectName, repositoryUrl: null, repositoryRef: null });
  if (!made.ok) return { ok: false, error: made.error };
  const chat = made.chat ?? (await tasks.insertChat(admin, { taskId: made.task.id, userId, title: projectName }));
  return { ok: true, place: { taskId: made.task.id, name: projectName, chatId: chat.id, fresh: true } };
}

export type StartedWork = { ok: true; job: BotJob; project: string; projectChatId: string } | { ok: false; error: string };

/** Starts Tensor's work on a project from one of their chats; it runs on after this returns. */
export async function startProjectWork(
  admin: Admin,
  input: { userId: string; plainChatId: string; job: string; project?: string | null; newProject?: string | null },
): Promise<StartedWork> {
  const job = input.job.trim().slice(0, 6000);
  if (!job) return { ok: false, error: "Say what the work is." };
  let place: Place;
  if (input.newProject?.trim()) {
    const made = await newProject(admin, input.userId, input.newProject);
    if (!made.ok) return made;
    place = made.place;
  } else if (input.project?.trim()) {
    const found = await findProject(admin, input.userId, input.project);
    if (!found) return { ok: false, error: `There is no project of theirs named "${input.project.trim()}". Use one of their projects' names, or new_project for something new.` };
    place = await placeIn(admin, input.userId, found);
  } else {
    return { ok: false, error: "Name the project (project), or give new_project, named for what it is, for something new." };
  }
  const { data, error } = await admin
    .from(TABLE)
    .insert({ bot_id: null, task_id: place.taskId, user_id: input.userId, plain_chat_id: input.plainChatId, job })
    .select("*")
    .single();
  if (error) throw error;
  const row = data as BotJob;
  const { waitUntil } = await import("@vercel/functions");
  waitUntil(runProjectWork(admin, row, place).catch((failure) => console.error(`[Tensor Work] Job ${row.id} broke off`, failure)));
  return { ok: true, job: row, project: place.name, projectChatId: place.chatId };
}

/** What the project's conversation is told: the work, from where it came, and how to answer. */
export function workPrompt(job: string, project: string): string {
  return `[Tensor: work asked for in one of their chats with you, for the project ${project}. Do it here, then answer with what you did and anything they need to know or decide, in a few short lines (your answer is passed back to that chat). They look at the work in this project's preview and files, never a terminal: leave a site or app ready to preview, and do not tell them to run commands, install anything, or open localhost, ports or paths. Publishing is yours to do from here, never theirs: when the work below asks for the site to be published, made live or updated live, run "node /data/home/tools/tensor.mjs publish" (a git push does not publish), then fetch the live address and see that the change is there before you say it is; if it fails, say what the command said. When the work does not ask for that, do not publish: say it is ready to.] ${job}`;
}

async function runProjectWork(admin: Admin, job: BotJob, place: Place): Promise<void> {
  await (await import("@/lib/tensor-cloud-tasks")).touchProject(admin, place.taskId).catch(() => undefined);
  // Still in a folder of a bot's computer: onto its own computer first (lib/tensor-move-out.ts).
  const { data: hosted } = await admin.from("tensor_cloud_tasks").select("host_task_id").eq("id", place.taskId).maybeSingle();
  if ((hosted as { host_task_id: string | null } | null)?.host_task_id) {
    const [{ readTensorCloudConfig }, { moveOutNow }] = await Promise.all([import("@/lib/tensor-cloud"), import("@/lib/tensor-move-out")]);
    const config = readTensorCloudConfig();
    if (config) await moveOutNow(admin, config, place.taskId).catch(() => undefined);
  }
  const { runInProjectChat } = await import("@/lib/tensor-schedules");
  const result = await runInProjectChat(admin, {
    userId: job.user_id,
    taskId: place.taskId,
    cloudChatId: place.chatId,
    prompt: workPrompt(job.job, place.name),
    // Someone working in the project themselves: this waits its turn for a while.
    busyWaitMs: 3 * 60_000,
    startThread: place.fresh,
  }).catch((failure: unknown) => ({ ok: false as const, error: failure instanceof Error ? failure.message : "The work broke off." }));
  // Settled already (it ran past the time the card waits): what it says has been said.
  const { data: still } = await admin.from(TABLE).select("status").eq("id", job.id).maybeSingle();
  if ((still as { status: string } | null)?.status !== "running") return;
  const outcome = result.ok ? { done: result.message.content } : { failed: result.error };
  const said = await tellThem(job, place.name, outcome);
  const content = said ?? (result.ok ? result.message.content : null);
  const { addPlainMessage, updatePlainChat } = await import("@/lib/tensor-chats");
  const botId = await chatBotOf(admin, job.plain_chat_id);
  const message = content
    ? await addPlainMessage(admin, { chatId: job.plain_chat_id, userId: job.user_id, role: "assistant", content, status: "complete", notify: true, ...(botId ? { botId } : {}) })
    : null;
  if (message) await updatePlainChat(admin, job.plain_chat_id, { touch: true }).catch(() => undefined);
  const finished = new Date().toISOString();
  await admin
    .from(TABLE)
    .update(
      result.ok
        ? { status: "done", result: result.message.content.slice(0, 20_000), result_message_id: message?.id ?? null, finished_at: finished }
        : { status: "failed", error: result.error.slice(0, 500), result_message_id: message?.id ?? null, finished_at: finished },
    )
    .eq("id", job.id)
    .eq("status", "running");
}

/** The bot whose conversation the work came from, when it is one: what it says there is its own. */
async function chatBotOf(admin: Admin, plainChatId: string): Promise<string | null> {
  const { data } = await admin.from("tensor_bots").select("id").eq("plain_chat_id", plainChatId).is("archived_at", null).maybeSingle();
  return (data as { id: string } | null)?.id ?? null;
}

/** The model Tensor texts with in a chat. */
const REPORT_MODEL = "maximo-atlas-1.5";

/**
 * What Tensor says in the chat when the work is over, in its own words, from what the project's
 * conversation came back with (or why it stopped). Null when it cannot be written.
 */
async function tellThem(job: BotJob, project: string, outcome: { done: string } | { failed: string }): Promise<string | null> {
  const { serverChatCall } = await import("@/lib/tensor-helper-call");
  const what =
    "done" in outcome
      ? `It is finished. What the work came back with:\n${outcome.done.slice(0, 12_000)}`
      : `It could not be finished. What stopped it: ${outcome.failed.slice(0, 1_000)}`;
  const reply = await serverChatCall(
    job.user_id,
    {
      model: REPORT_MODEL,
      max_tokens: 1_500,
      messages: [
        {
          role: "system",
          content:
            "You are Tensor, talking with the person in one of their chats. You write as yourself, plainly and warmly, in a few short lines, with no headings or tables.",
        },
        {
          role: "user",
          content: `[Tensor's note, not written by them: earlier in this chat you set to work on this, in their project ${project}: "${job.job.slice(0, 2_000)}". ${what}\n\nNow tell them what came of it, coming back to them as a person would: what you did or found and what matters to them, anything they need to do or decide, and the links, names and figures they will want. Leave out how you worked. They see the work in the project's preview and files, never a terminal: leave out commands, installs, localhost, ports and file paths; when there is something to look at, say it is ready in ${project}'s preview. If it could not be done, say so plainly, and what they or you could do about it; never promise to try again later unless that is set up: offer it instead. Do not mention this note.]`,
        },
      ],
    },
    { route: "chat-work-report", taskId: job.task_id ?? undefined },
  );
  const text = reply?.content?.trim();
  return text ? noDashes(text) : null;
}

/** How long project work may go without coming back before it is taken as stopped (a background turn stops at 30 minutes). */
export const PROJECT_WORK_STALLED_AFTER_MS = 35 * 60_000;

/** A project job that stopped without a word: Tensor says so in the chat, offering to try again. */
export async function settleStalledProjectWork(admin: Admin, job: BotJob, why: string): Promise<void> {
  const { data } = await admin.from("tensor_cloud_tasks").select("project_name").eq("id", job.task_id ?? "").maybeSingle();
  const project = (data as { project_name: string | null } | null)?.project_name ?? "the project";
  const said = await tellThem(job, project, { failed: `${why} Offer to try it again; do not say it is still going.` });
  if (!said) return;
  const { addPlainMessage, updatePlainChat } = await import("@/lib/tensor-chats");
  const botId = await chatBotOf(admin, job.plain_chat_id);
  const message = await addPlainMessage(admin, { chatId: job.plain_chat_id, userId: job.user_id, role: "assistant", content: said, status: "complete", notify: true, ...(botId ? { botId } : {}) });
  await admin.from(TABLE).update({ result_message_id: message.id }).eq("id", job.id);
  await updatePlainChat(admin, job.plain_chat_id, { touch: true }).catch(() => undefined);
}

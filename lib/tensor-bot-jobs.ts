import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import type { Bot } from "@/lib/tensor-bots";
import { noDashes } from "@/lib/tensor-no-dashes";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * A bot's work on its computer (database/brimble/6300_tensor_bot_jobs.sql). Its conversation is a
 * plain chat, so it answers in a second; real work (code, files, building, publishing) is handed to
 * its computer as a job, run there in the background as a turn of its computer's own conversation,
 * and its result is posted back into the plain chat, where a card has followed it.
 */

const TABLE = "tensor_bot_jobs";

export type BotJob = {
  id: string;
  /** Null for classic Tensor's work on a project from a chat (lib/tensor-project-work.ts). */
  bot_id: string | null;
  /** That work's project. */
  task_id?: string | null;
  user_id: string;
  plain_chat_id: string;
  job: string;
  status: "running" | "done" | "failed";
  result: string | null;
  error: string | null;
  result_message_id: string | null;
  started_at: string;
  finished_at: string | null;
  /** Another bot that asked for it (ask_bot), and its conversation, where it relays the answer. */
  asked_by_bot_id?: string | null;
  asked_in_chat_id?: string | null;
};

export function jobJson(job: BotJob) {
  return { id: job.id, job: job.job, status: job.status, error: job.error, startedAt: job.started_at, finishedAt: job.finished_at, resultMessageId: job.result_message_id };
}

export async function readJob(admin: Admin, userId: string, id: string): Promise<BotJob | null> {
  const { data, error } = await admin.from(TABLE).select("*").eq("id", id).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return (data as BotJob | null) ?? null;
}

/** What a job is told on the computer: the work, from its conversation, and how to answer. */
function jobPrompt(bot: Bot, job: string, where: { name: string; folder: string; moved: boolean; branch?: string | null; shared?: "github" | "tensor" } | null, askedBy: string | null = null): string {
  const place = where
    ? `your computer, in their project ${where.name} at /data/repo/${where.folder}${where.moved ? " (just put on your computer)" : ""}: work inside that folder, and run the tensor command (publish, status, env) from it, so it acts for this project and updates its own live site${
        where.shared === "tensor"
          ? `. It is shared through Tensor with any other bot on it: git pull --rebase origin main first, and when the work is done commit it and git push origin main (pull --rebase again if the push is refused, and settle any conflict)`
          : `, and give project "${where.name}" to the github tool`
      }${
        where.shared !== "tensor" && where.branch
          ? `. This is your own copy: the project lives on another bot's computer, so work on your branch ${where.branch}, commit, push that branch (the github tool's push_access, with project "${where.name}"), and open a pull request (open_pull_request, the same project) into the default branch when the work is ready; give its link`
          : ""
      }`
    : "your computer";
  const from = askedBy ? ` ${askedBy}, another of their bots, asked you for this on their behalf.` : "";
  return `[Tensor: work from your conversation with them, handed to ${place}.${from} Do it here, then answer with what you did and anything they need to know or decide, in a few short lines, as ${bot.name} telling them (your answer is posted in your conversation with them). Your computer keeps each project in a folder of its own under /data/repo/projects: work, preview, publish and push only inside the project's folder (the tensor command, run there, acts for that project; tensor status says which project and site it is acting for). git works with the GitHub they connected: push, pull and clone their repositories as anyone would. If what you find does not match (a project's files outside its folder, its folder missing, tensor status naming another project), do not work around it: say plainly what you found. They never see a terminal: they look at your work in the panel beside the conversation, its live preview and its files. So leave a site or app ready to preview there, and do not tell them to run commands, install anything, or open localhost, ports or paths.] ${job}`;
}

/**
 * Starts a job: kept, then run on the bot's computer behind the answer. Its result (the computer's
 * answer, in the bot's own words) is posted into the conversation; a failure is kept on the job,
 * which the card shows.
 */
export async function startJob(
  admin: Admin,
  bot: Bot,
  input: {
    plainChatId: string;
    job: string;
    /** The project to work in, on the bot's computer: moved onto it first when it is not there (lib/tensor-bot-computer.ts). */
    project?: string | null;
    /** A new project, started on the bot's computer. */
    newProject?: string | null;
    /** Another of the owner's bots asking for this (ask_bot): its conversation hears what came of it. */
    askedBy?: { botId: string; chatId: string } | null;
  },
): Promise<{ ok: true; job: BotJob } | { ok: false; error: string }> {
  const job = input.job.trim().slice(0, 6000);
  if (!job) return { ok: false, error: "Say what the job is." };
  // Work always goes in a project's folder, never loose on the computer, where the panel cannot show it.
  if (!input.newProject?.trim() && !input.project?.trim())
    return { ok: false, error: "Name the project this is on (project), or give new_project, named for what it is, for something new." };
  if (input.newProject?.trim().toLowerCase() === bot.name.trim().toLowerCase())
    return { ok: false, error: `${bot.name} is your own name, not a project's: name the new project for what it is.` };
  const { ensureBotComputer } = await import("@/lib/tensor-bots");
  const computer = await ensureBotComputer(admin, bot);
  if (!computer.task_id || !computer.chat_id) return { ok: false, error: "This bot has no computer on this plan." };
  // Always on the bot's own computer; the project, when there is one, is a folder on it.
  const target = {
    taskId: computer.task_id,
    chatId: computer.chat_id,
    project: input.newProject?.trim() ? { create: input.newProject.trim() } : input.project?.trim() ? { project: input.project.trim() } : null,
  };
  const { data, error } = await admin.from(TABLE).insert({
      bot_id: bot.id,
      user_id: bot.user_id,
      plain_chat_id: input.plainChatId,
      job,
      ...(input.askedBy ? { asked_by_bot_id: input.askedBy.botId, asked_in_chat_id: input.askedBy.chatId } : {}),
    }).select("*").single();
  if (error) throw error;
  const row = data as BotJob;
  const { waitUntil } = await import("@vercel/functions");
  waitUntil(runJob(admin, computer, row, target).catch((failure) => console.error(`[Tensor Bots] Job ${row.id} broke off`, failure)));
  return { ok: true, job: row };
}

async function runJob(
  admin: Admin,
  bot: Bot,
  job: BotJob,
  target: { taskId: string; chatId: string; project: { create: string } | { project: string } | null },
): Promise<void> {
  // The project onto the computer first, when it is not there yet (cloned, or its files carried over).
  let where: { name: string; folder: string; moved: boolean; branch?: string | null; shared?: "github" | "tensor" } | null = null;
  if (target.project) {
    const { moveIn } = await import("@/lib/tensor-bot-computer");
    const placed = await moveIn(admin, bot, target.project).catch((failure: unknown) => ({ ok: false as const, error: failure instanceof Error ? failure.message : "It could not be moved." }));
    if (!placed.ok) {
      // Asked by another bot: the answer is between the two of them, told to the one that asked.
      const said = job.asked_by_bot_id ? null : await reportBack(bot, job.job, { failed: `The project could not be brought onto your computer: ${placed.error}` });
      const { addPlainMessage } = await import("@/lib/tensor-chats");
      const message = said ? await addPlainMessage(admin, { chatId: job.plain_chat_id, userId: bot.user_id, role: "assistant", content: said, status: "complete", botId: bot.id, notify: true }) : null;
      await admin.from(TABLE).update({ status: "failed", error: placed.error.slice(0, 500), result_message_id: message?.id ?? null, finished_at: new Date().toISOString() }).eq("id", job.id);
      await relay(admin, bot, job, { failed: placed.error });
      return;
    }
    // Worked on: in use again.
    await (await import("@/lib/tensor-cloud-tasks")).touchProject(admin, placed.project.id);
    where = { name: placed.project.name, folder: placed.project.folder, moved: placed.moved, branch: placed.project.branch ?? null, shared: placed.project.shared };
    // What the panel opens on: the project it worked on last.
    await admin.from("tensor_bots").update({ current_task_id: placed.project.id }).eq("id", bot.id);
  }
  // Its tools current before it works: the project command, the guide, the skills.
  await (await import("@/lib/tensor-bot-computer")).refreshComputerTools(admin, bot.user_id, target.taskId);
  const { runInProjectChat } = await import("@/lib/tensor-schedules");
  const { data: chat } = await admin.from("tensor_cloud_chats").select("thread_id").eq("id", target.chatId).maybeSingle();
  const result = await runInProjectChat(admin, {
    userId: bot.user_id,
    taskId: target.taskId,
    cloudChatId: target.chatId,
    prompt: jobPrompt(bot, job.job, where, await askerName(admin, job)),
    startThread: !(chat as { thread_id: string | null } | null)?.thread_id,
  }).catch((failure: unknown) => ({ ok: false as const, error: failure instanceof Error ? failure.message : "The job broke off." }));
  const finished = new Date().toISOString();
  // Either way the bot comes back and tells them, in its own words, as a person would. Asked by
  // another bot, it tells that bot instead (relay, below), not its own conversation with them.
  const asked = Boolean(job.asked_by_bot_id);
  const said = asked ? null : await reportBack(bot, job.job, result.ok ? { done: result.message.content } : { failed: result.error });
  const { addPlainMessage, updatePlainChat } = await import("@/lib/tensor-chats");
  const content = asked ? null : (said ?? (result.ok ? result.message.content : null));
  const message = content
    ? await addPlainMessage(admin, { chatId: job.plain_chat_id, userId: bot.user_id, role: "assistant", content, status: "complete", botId: bot.id, notify: true })
    : null;
  if (message) await updatePlainChat(admin, job.plain_chat_id, { touch: true }).catch(() => undefined);
  if (!result.ok) {
    await admin.from(TABLE).update({ status: "failed", error: result.error.slice(0, 500), result_message_id: message?.id ?? null, finished_at: finished }).eq("id", job.id);
    await relay(admin, bot, job, { failed: result.error });
    return;
  }
  await admin.from(TABLE).update({ status: "done", result: result.message.content.slice(0, 20_000), result_message_id: message?.id ?? null, finished_at: finished }).eq("id", job.id);
  await relay(admin, bot, job, { done: content ?? result.message.content });
}

async function askerName(admin: Admin, job: BotJob): Promise<string | null> {
  if (!job.asked_by_bot_id) return null;
  const { data } = await admin.from("tensor_bots").select("name").eq("id", job.asked_by_bot_id).maybeSingle();
  return (data as { name: string } | null)?.name ?? null;
}

/**
 * A job another bot asked for (ask_bot): that bot tells its owner what came of it, in its own
 * conversation and its own words, as it would pass on a colleague's answer.
 */
async function relay(admin: Admin, worker: Bot, job: BotJob, outcome: { done: string } | { failed: string }): Promise<void> {
  if (!job.asked_by_bot_id || !job.asked_in_chat_id) return;
  try {
    const { data } = await admin.from("tensor_bots").select("*").eq("id", job.asked_by_bot_id).maybeSingle();
    const asker = data as Bot | null;
    if (!asker) return;
    const said = await reportBack(asker, `${worker.name} (another of their bots) was asked: ${job.job}`, "done" in outcome ? { done: `What ${worker.name} came back with:\n${outcome.done}` } : { failed: `${worker.name} could not finish: ${outcome.failed}` }, worker.name);
    if (!said) return;
    const { addPlainMessage, updatePlainChat } = await import("@/lib/tensor-chats");
    await addPlainMessage(admin, { chatId: job.asked_in_chat_id, userId: asker.user_id, role: "assistant", content: said, status: "complete", botId: asker.id, notify: true });
    await updatePlainChat(admin, job.asked_in_chat_id, { touch: true }).catch(() => undefined);
  } catch (failure) {
    console.error(`[Tensor Bots] Relaying job ${job.id} failed`, failure);
  }
}

/** The model a bot texts with in its conversation (the plain chat's). */
const REPORT_MODEL = "maximo-atlas-1.5";

/**
 * What the bot texts when the work on its computer is over: what came of it, in its own words,
 * from what the computer said (or why it stopped). Null when it cannot be written; the computer's
 * own answer is posted instead, and a failure is left to the job.
 */
async function reportBack(bot: Bot, job: string, outcome: { done: string } | { failed: string }, colleague: string | null = null): Promise<string | null> {
  const [{ serverChatCall }, { botInstructions, TOOLS_UNSEEN }] = await Promise.all([import("@/lib/tensor-helper-call"), import("@/lib/tensor-bots")]);
  const what =
    "done" in outcome
      ? colleague
        ? `It is finished. ${outcome.done.slice(0, 12_000)}`
        : `It is finished. What your computer came back with:\n${outcome.done.slice(0, 12_000)}`
      : `It could not be finished. What stopped it: ${outcome.failed.slice(0, 1_000)}`;
  const reply = await serverChatCall(
    bot.user_id,
    {
      model: REPORT_MODEL,
      max_tokens: 1_500,
      messages: [
        { role: "system", content: `${botInstructions(bot, true, "conversation")}\n\n${TOOLS_UNSEEN}` },
        {
          role: "user",
          content: `[Tensor's note, not written by them: earlier in this conversation you ${colleague ? `asked ${colleague}, another of their bots, for this` : "set to work on this on your computer"}: "${job.slice(0, 2_000)}". ${what}\n\nNow text them what came of it, coming back to them as a person would: what you found or did and what matters to them, anything they need to do or decide, and the links, names and figures they will want. Leave out how you worked. They see your computer's work only in the panel beside this conversation (its preview and files), never a terminal: leave out commands, installs, localhost, ports and file paths; when there is something to look at, say it is ready in the preview. If it could not be done, say so plainly, and what they or you could do about it; never promise to try again or follow up later unless that is already set up: offer it instead. Do not mention this note.]`,
        },
      ],
    },
    { route: "bot-report" },
  );
  const text = reply?.content?.trim();
  return text ? noDashes(text) : null;
}

// ---------------------------------------------------------------------------------------------
// Bots asking each other (ask_bot)

/**
 * One of their bots asking another, as colleagues do: between the two of them, not in either's
 * conversation with their owner. The one asked answers straight away, as itself (what it knows of
 * its channels, its computer and what it was asked before); work that needs its computer is taken
 * there as a job, whose result goes back to the one that asked. Both remember it (talksLine).
 */
export async function askBot(
  admin: Admin,
  asker: Bot,
  asked: Bot,
  input: { request: string; project?: string | null; askedInChatId: string },
): Promise<{ ok: true; answer: string } | { ok: true; job: BotJob } | { ok: false; error: string }> {
  const request = input.request.trim().slice(0, 6000);
  if (!request) return { ok: false, error: "Say what you are asking." };
  const [{ serverChatCall }, bots, computer] = await Promise.all([import("@/lib/tensor-helper-call"), import("@/lib/tensor-bots"), import("@/lib/tensor-bot-computer")]);
  const [channels, projects, talks] = await Promise.all([
    bots.botChannels(admin, asked).catch(() => null),
    computer.projectsOn(admin, asked).catch(() => []),
    talksLine(admin, asked).catch(() => ""),
  ]);
  const facts = [
    channels?.whatsapp.available
      ? channels.whatsapp.connected
        ? `Your WhatsApp: number ${channels.whatsapp.number ?? "(unknown)"}, ${channels.whatsapp.live ? "answering customers" : "switched off"}${channels.whatsapp.owner ? `; their own WhatsApp (${channels.whatsapp.owner}) is linked to you` : ""}.`
        : "No WhatsApp number is connected to you."
      : "",
    computer.computerLines(projects, asked.current_task_id),
    talks,
  ].filter(Boolean).join("\n\n");
  const reply = await serverChatCall(
    asked.user_id,
    {
      model: REPORT_MODEL,
      max_tokens: 900,
      messages: [
        { role: "system", content: `${bots.botInstructions(asked, true, "conversation")}\n\n${facts}` },
        {
          role: "user",
          content: `[${asker.name}, another of their bots, is asking you this. It is between the two of you, not in your conversation with them.] ${request}${input.project ? ` (about the project ${input.project})` : ""}\n\n[Answer ${asker.name} directly, as yourself, in a few lines, with what you know. If it needs real work on your computer (code, files, building, publishing, checking something only there), answer with only WORK: and then the job, complete.]`,
        },
      ],
    },
    { route: "bot-ask" },
  );
  const text = noDashes(reply?.content?.trim() ?? "");
  if (!text) return { ok: false, error: `${asked.name} did not answer just now.` };

  if (/^WORK:/i.test(text)) {
    const job = text.replace(/^WORK:\s*/i, "").trim() || request;
    // Posted, when done, to the one that asked (relay); never in the asked bot's own conversation.
    return startJob(admin, asked, { plainChatId: input.askedInChatId, job, project: input.project ?? null, askedBy: { botId: asker.id, chatId: input.askedInChatId } });
  }
  // Kept as a job done at once, so both remember it.
  const now = new Date().toISOString();
  const { data, error } = await admin
    .from(TABLE)
    .insert({
      bot_id: asked.id,
      user_id: asked.user_id,
      plain_chat_id: input.askedInChatId,
      job: request,
      status: "done",
      result: text.slice(0, 20_000),
      asked_by_bot_id: asker.id,
      asked_in_chat_id: input.askedInChatId,
      finished_at: now,
    })
    .select("id")
    .single();
  if (error || !data) console.error("[Tensor Bots] Keeping an answer between bots failed", error);
  return { ok: true, answer: text };
}

/**
 * What a bot remembers of what other bots asked it, and it asked them, lately: between them, not
 * in its conversation with their owner, but known to it, so it can say if they ask.
 */
export async function talksLine(admin: Admin, bot: Bot): Promise<string> {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60_000).toISOString();
  const { data } = await admin
    .from(TABLE)
    .select("bot_id, asked_by_bot_id, job, result, error, status, started_at")
    .eq("user_id", bot.user_id)
    .not("asked_by_bot_id", "is", null)
    .or(`bot_id.eq.${bot.id},asked_by_bot_id.eq.${bot.id}`)
    .gte("started_at", since)
    .order("started_at", { ascending: false })
    .limit(8);
  const rows = (data ?? []) as Array<{ bot_id: string; asked_by_bot_id: string; job: string; result: string | null; error: string | null; status: string; started_at: string }>;
  if (!rows.length) return "";
  const ids = [...new Set(rows.flatMap((row) => [row.bot_id, row.asked_by_bot_id]))];
  const { data: named } = await admin.from("tensor_bots").select("id, name").in("id", ids);
  const names = new Map(((named ?? []) as Array<{ id: string; name: string }>).map((row) => [row.id, row.name]));
  const short = (value: string | null, max: number) => (value ?? "").replace(/\s+/g, " ").slice(0, max);
  const lines = rows.map((row) => {
    const when = row.started_at.slice(0, 16).replace("T", " ");
    const outcome = row.status === "running" ? "still working on it" : row.status === "failed" ? `could not: ${short(row.error, 160)}` : `"${short(row.result, 300)}"`;
    return row.bot_id === bot.id
      ? `- ${when} UTC, ${names.get(row.asked_by_bot_id) ?? "another bot"} asked you: "${short(row.job, 200)}". You: ${outcome}`
      : `- ${when} UTC, you asked ${names.get(row.bot_id) ?? "another bot"}: "${short(row.job, 200)}". They: ${outcome}`;
  });
  return `Between you and their other bots lately (not in your conversation with them; say so if they ask):\n${lines.join("\n")}`;
}

// ---------------------------------------------------------------------------------------------
// Work in the background (in_background): the bot answers now, and comes back when it is done

/** How a job done in the background is told from one on the bot's computer, in the jobs table. */
export const BACKGROUND_MARK = "background: ";

/**
 * Work a bot does behind its conversation, as a person does something while still talking: a turn
 * of its own, run here (not on its computer) with the conversation's own route and tools, its
 * result posted into the conversation in the bot's own words when it is done. The conversation
 * goes on meanwhile; anything asked in it is answered as it comes.
 */
export async function startBackground(admin: Admin, bot: Bot, input: { chatId: string; task: string }): Promise<{ ok: true; job: BotJob } | { ok: false; error: string }> {
  const task = input.task.trim().slice(0, 4000);
  if (!task) return { ok: false, error: "Say what to do." };
  const { data, error } = await admin.from(TABLE).insert({ bot_id: bot.id, user_id: bot.user_id, plain_chat_id: input.chatId, job: `${BACKGROUND_MARK}${task}` }).select("*").single();
  if (error) throw error;
  const job = data as BotJob;
  const { waitUntil } = await import("@vercel/functions");
  waitUntil(runBackground(admin, bot, job).catch((failure) => console.error(`[Tensor Bots] Background work ${job.id} broke off`, failure)));
  return { ok: true, job };
}

async function runBackground(admin: Admin, bot: Bot, job: BotJob): Promise<void> {
  const [{ readTensorCloudConfig, signBackgroundToken }, { NextRequest }, route] = await Promise.all([
    import("@/lib/tensor-cloud"),
    import("next/server"),
    import("@/app/api/tensor/chats/[chatId]/messages/route"),
  ]);
  const cloud = readTensorCloudConfig();
  const fail = (why: string) => admin.from(TABLE).update({ status: "failed", error: why.slice(0, 500), finished_at: new Date().toISOString() }).eq("id", job.id);
  if (!cloud) return void (await fail("Not set up here."));
  const token = signBackgroundToken({ userId: bot.user_id, chatId: job.plain_chat_id, botId: bot.id, jobId: job.id }, cloud.taskTokenSecret);
  const response = await route
    .POST(
      new NextRequest(`http://localhost/api/tensor/chats/${job.plain_chat_id}/messages`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ content: "(background)" }),
      }),
      { params: Promise.resolve({ chatId: job.plain_chat_id }) },
    )
    .catch(() => null);
  if (!response?.ok || !response.body) return void (await fail(`It could not start (${response?.status ?? "no answer"}).`));
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  let saved: { id?: string; content?: string } | null = null;
  let problem: string | null = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffered += decoder.decode(value, { stream: true });
    let newline: number;
    while ((newline = buffered.indexOf("\n")) >= 0) {
      const line = buffered.slice(0, newline).trim();
      buffered = buffered.slice(newline + 1);
      if (!line) continue;
      try {
        const event = JSON.parse(line) as { type?: string; message?: { id?: string; content?: string }; error?: string };
        if (event.type === "done") saved = event.message ?? null;
        else if (event.type === "error") problem = event.error ?? "It could not finish.";
      } catch {
        // Not a line of the stream's.
      }
    }
  }
  if (!saved?.content) return void (await fail(problem ?? "It came back with nothing."));
  await admin.from(TABLE).update({ status: "done", result: saved.content.slice(0, 20_000), result_message_id: saved.id ?? null, finished_at: new Date().toISOString() }).eq("id", job.id);
}

/** The task of a piece of background work, for its turn: the job as kept, without its mark. */
export async function backgroundTask(admin: Admin, jobId: string, botId: string): Promise<string | null> {
  const { data } = await admin.from(TABLE).select("job, bot_id, status").eq("id", jobId).maybeSingle();
  const row = data as { job: string; bot_id: string; status: string } | null;
  if (!row || row.bot_id !== botId || row.status !== "running" || !row.job.startsWith(BACKGROUND_MARK)) return null;
  return row.job.slice(BACKGROUND_MARK.length);
}

// ---------------------------------------------------------------------------------------------
// Jobs that stop without a word, and what a bot knows of its own

/** How long work may go without coming back before it is taken as stopped. */
const STALLED_AFTER_MS = { computer: 10 * 60_000, background: 10 * 60_000 } as const;

/**
 * A job still "running" long after it should have come back has stopped without a word (its run
 * broke off, or hung): it is marked failed, and the bot tells them so in its own words, offering
 * to try again, rather than leaving them to ask. Safe to call often: once settled, it is not
 * running any more. True when this settled it.
 */
export async function settleIfStalled(admin: Admin, job: BotJob): Promise<boolean> {
  if (job.status !== "running") return false;
  const background = job.job.startsWith(BACKGROUND_MARK);
  const projectWork = !job.bot_id;
  const limit = projectWork
    ? (await import("@/lib/tensor-project-work")).PROJECT_WORK_STALLED_AFTER_MS
    : background
      ? STALLED_AFTER_MS.background
      : STALLED_AFTER_MS.computer;
  const minutes = Math.round((Date.now() - Date.parse(job.started_at)) / 60_000);
  if (Date.now() - Date.parse(job.started_at) < limit) return false;
  const why = `It stopped without finishing: nothing came back in ${minutes} minutes.`;
  // Only the first to see it settles it.
  const { data: taken } = await admin
    .from(TABLE)
    .update({ status: "failed", error: why, finished_at: new Date().toISOString() })
    .eq("id", job.id)
    .eq("status", "running")
    .select("id")
    .maybeSingle();
  if (!taken) return false;
  if (projectWork) {
    await (await import("@/lib/tensor-project-work")).settleStalledProjectWork(admin, job, why);
    return true;
  }
  const { data } = await admin.from("tensor_bots").select("*").eq("id", job.bot_id).maybeSingle();
  const bot = data as Bot | null;
  if (!bot) return true;
  const task = background ? job.job.slice(BACKGROUND_MARK.length) : job.job;
  if (job.asked_by_bot_id) {
    await relay(admin, bot, job, { failed: why });
    return true;
  }
  const said = await reportBack(bot, task, { failed: `${why} Offer to try it again; do not say it is still going.` });
  if (said) {
    const { addPlainMessage, updatePlainChat } = await import("@/lib/tensor-chats");
    const message = await addPlainMessage(admin, { chatId: job.plain_chat_id, userId: bot.user_id, role: "assistant", content: said, status: "complete", botId: bot.id, notify: true });
    await admin.from(TABLE).update({ result_message_id: message.id }).eq("id", job.id);
    await updatePlainChat(admin, job.plain_chat_id, { touch: true }).catch(() => undefined);
  }
  return true;
}

/**
 * What a bot knows of its own recent work (on its computer and in the background): what, when it
 * began, and where it stands, so "how's it going?" gets a true answer and not a guess. Stalled ones
 * are settled on the way.
 */
export async function workLine(admin: Admin, bot: Bot): Promise<string> {
  const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
  const { data } = await admin
    .from(TABLE)
    .select("*")
    .eq("bot_id", bot.id)
    .is("asked_by_bot_id", null)
    .gte("started_at", since)
    .order("started_at", { ascending: false })
    .limit(6);
  const jobs = (data ?? []) as BotJob[];
  if (!jobs.length) return "";
  for (const job of jobs) {
    if (await settleIfStalled(admin, job).catch(() => false)) job.status = "failed";
  }
  const ago = (iso: string) => {
    const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
    return minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 6) / 10} h`;
  };
  const lines = jobs.map((job) => {
    const background = job.job.startsWith(BACKGROUND_MARK);
    const what = (background ? job.job.slice(BACKGROUND_MARK.length) : job.job).replace(/\s+/g, " ").slice(0, 160);
    const where = background ? "in the background" : "on your computer";
    const state =
      job.status === "running"
        ? `running for ${ago(job.started_at)}`
        : job.status === "done"
          ? `done ${job.finished_at ? `${ago(job.finished_at)} ago` : ""}`.trim()
          : `failed${job.error ? `: ${job.error.slice(0, 160)}` : ""}`;
    return `- "${what}" (${where}, started ${ago(job.started_at)} ago): ${state}`;
  });
  return `Your work lately, as it stands now (the truth: when they ask how something is going, say this, never a guess; a job that failed has stopped, so say so and offer to try again, and start it again only with work_on_computer or in_background):\n${lines.join("\n")}`;
}

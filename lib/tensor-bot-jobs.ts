import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import type { Bot } from "@/lib/tensor-bots";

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
  bot_id: string;
  user_id: string;
  plain_chat_id: string;
  job: string;
  status: "running" | "done" | "failed";
  result: string | null;
  error: string | null;
  result_message_id: string | null;
  started_at: string;
  finished_at: string | null;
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
function jobPrompt(bot: Bot, job: string): string {
  return `[Tensor: work from your conversation with them, handed to your computer. Do it here, then answer with what you did and anything they need to know or decide, in a few short lines, as ${bot.name} telling them (your answer is posted in your conversation with them).] ${job}`;
}

/**
 * Starts a job: kept, then run on the bot's computer behind the answer. Its result (the computer's
 * answer, in the bot's own words) is posted into the conversation; a failure is kept on the job,
 * which the card shows.
 */
export async function startJob(admin: Admin, bot: Bot, input: { plainChatId: string; job: string }): Promise<{ ok: true; job: BotJob } | { ok: false; error: string }> {
  const job = input.job.trim().slice(0, 6000);
  if (!job) return { ok: false, error: "Say what the job is." };
  const { ensureBotComputer } = await import("@/lib/tensor-bots");
  const computer = await ensureBotComputer(admin, bot);
  if (!computer.task_id || !computer.chat_id) return { ok: false, error: "This bot has no computer on this plan." };
  const { data, error } = await admin.from(TABLE).insert({ bot_id: bot.id, user_id: bot.user_id, plain_chat_id: input.plainChatId, job }).select("*").single();
  if (error) throw error;
  const row = data as BotJob;
  const { waitUntil } = await import("@vercel/functions");
  waitUntil(runJob(admin, computer, row).catch((failure) => console.error(`[Tensor Bots] Job ${row.id} broke off`, failure)));
  return { ok: true, job: row };
}

async function runJob(admin: Admin, bot: Bot, job: BotJob): Promise<void> {
  const { runInProjectChat } = await import("@/lib/tensor-schedules");
  const { data: chat } = await admin.from("tensor_cloud_chats").select("thread_id").eq("id", bot.chat_id!).maybeSingle();
  const result = await runInProjectChat(admin, {
    userId: bot.user_id,
    taskId: bot.task_id!,
    cloudChatId: bot.chat_id!,
    prompt: jobPrompt(bot, job.job),
    startThread: !(chat as { thread_id: string | null } | null)?.thread_id,
  }).catch((failure: unknown) => ({ ok: false as const, error: failure instanceof Error ? failure.message : "The job broke off." }));
  const finished = new Date().toISOString();
  if (!result.ok) {
    await admin.from(TABLE).update({ status: "failed", error: result.error.slice(0, 500), finished_at: finished }).eq("id", job.id);
    return;
  }
  const { addPlainMessage, updatePlainChat } = await import("@/lib/tensor-chats");
  const message = await addPlainMessage(admin, { chatId: job.plain_chat_id, userId: bot.user_id, role: "assistant", content: result.message.content, status: "complete" });
  await updatePlainChat(admin, job.plain_chat_id, { touch: true }).catch(() => undefined);
  await admin.from(TABLE).update({ status: "done", result: result.message.content.slice(0, 20_000), result_message_id: message.id, finished_at: finished }).eq("id", job.id);
}

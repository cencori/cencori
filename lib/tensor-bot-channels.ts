import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import type { Bot } from "@/lib/tensor-bots";
import type { ReadyFile } from "@/lib/tensor-whatsapp-files";
import type { SentFile } from "@/lib/tensor-whatsapp-sent";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * A bot's owner texting it on one of its channels (WhatsApp, today): the message is theirs in the
 * bot's one conversation, the same one the apps show, answered as any message there is (its
 * memory, its computer, its other bots), through the conversation's own route as them. Only the
 * answer goes back on the channel; the app shows both.
 */

/** The bot a business is, when its owner is on the bots layout: where their WhatsApp goes. */
export async function botOfBusiness(admin: Admin, userId: string, taskId: string): Promise<Bot | null> {
  const { botsPreviewFor } = await import("@/lib/tensor-bots");
  if (!(await botsPreviewFor(userId))) return null;
  const { data } = await admin.from("tensor_bots").select("*").eq("user_id", userId).eq("task_id", taskId).is("archived_at", null).maybeSingle();
  const bot = data as Bot | null;
  return bot?.plain_chat_id ? bot : null;
}

/**
 * The owner's message in the bot's conversation, and the bot's answer to it; null when there is none.
 * Any plain chat of theirs works the same way (a classic account's WhatsApp chat, lib/tensor-shared-whatsapp.ts).
 */
export async function answerOnChannel(
  admin: Admin,
  bot: Pick<Bot, "user_id" | "plain_chat_id">,
  text: string,
  /** Tensor reacted to their message: the same reaction there (WhatsApp's own). */
  onReaction?: (emoji: string) => void,
  /** The answer as it is written (`pause`: it has gone to do something), and why there is none. */
  live?: { add: (text: string) => void; pause: () => void; failed: (why: string) => void },
  /**
   * What came with it: pictures and files, how many did not open, and a reply whose message could not
   * be read. `onFile`: a file made in the answer, to be sent after its words (`of`: what it is of, the
   * latest of each counting); without it, no file is made to go.
   */
  more: { lostReply?: boolean; files?: SentFile[]; missed?: number; onFile?: (of: string, file: ReadyFile) => void } = {},
): Promise<string | null> {
  const [{ readTensorCloudConfig, signChannelToken }, { NextRequest }, route] = await Promise.all([
    import("@/lib/tensor-cloud"),
    import("next/server"),
    import("@/app/api/tensor/chats/[chatId]/messages/route"),
  ]);
  const cloud = readTensorCloudConfig();
  if (!cloud || !bot.plain_chat_id) return null;
  const chatId = bot.plain_chat_id;
  const token = signChannelToken({ userId: bot.user_id, chatId, channel: "whatsapp" }, cloud.taskTokenSecret);
  const sent = more.files?.length ? await (await import("@/lib/tensor-whatsapp-sent")).forChat(chatId, more.files) : null;
  const missed = (more.missed ?? 0) + (sent?.missed ?? 0);
  const words = text || (sent?.images.length || sent?.files.length ? "" : "(Sent something that could not be opened.)");
  const response = await route.POST(
    new NextRequest(`http://localhost/api/tensor/chats/${chatId}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ content: words, ...(more.lostReply ? { lostReply: true } : {}), ...(sent?.images.length ? { images: sent.images } : {}), ...(sent?.files.length ? { files: sent.files } : {}), ...(missed ? { missed } : {}), ...(more.onFile ? { takesFiles: true } : {}) }),
    }),
    { params: Promise.resolve({ chatId }) },
  );
  if (!response.ok || !response.body) {
    const refused = (await response.json().catch(() => null)) as { error?: string } | null;
    if (refused?.error) live?.failed(refused.error);
    return null;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  let answer: string | null = null;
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
        const event = JSON.parse(line) as { type?: string; message?: { content?: string } | null; emoji?: string; by?: string; text?: string; error?: string; of?: string; file?: ReadyFile };
        if (event.type === "whatsapp_file" && event.of && event.file) more.onFile?.(event.of, event.file);
        if (event.type === "done" && typeof event.message?.content === "string") answer = event.message.content;
        if (event.type === "delta" && typeof event.text === "string") live?.add(event.text);
        if (event.type === "action") live?.pause();
        if (event.type === "error" && typeof event.error === "string") live?.failed(event.error);
        if (event.type === "reaction" && event.by === "tensor" && typeof event.emoji === "string") onReaction?.(event.emoji);
      } catch {
        // Not a line of the stream's.
      }
    }
  }
  return answer?.trim() || null;
}

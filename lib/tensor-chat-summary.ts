import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { leftOutOfContext, type PlainChatMessageRow } from "@/lib/tensor-chats";

/*
 * A long conversation's memory of itself (database/brimble/9340_tensor_chat_summaries.sql). Each
 * message sends only the newest part of the conversation; what has fallen out of that window is
 * folded into a running summary, kept per chat and read into every answer, so a chat that goes on
 * for months still knows what was said and done in it. It is written in the background after the
 * window has moved on by a batch of messages, never while they wait.
 */

const TABLE = "tensor_chat_summaries";
/** Written again once this many more messages have left the window. */
const BATCH = 8;
/** At most this much of the left-out conversation goes into one writing (the oldest first). */
const MAX_INPUT_CHARACTERS = 60_000;
const SUMMARY_MODEL = "maximo-atlas-1.5";

export type ChatSummary = { content: string; throughAt: string };

export async function readChatSummary(admin: SupabaseClient, chatId: string): Promise<ChatSummary | null> {
  const { data } = await admin.from(TABLE).select("content, through_at").eq("chat_id", chatId).maybeSingle();
  const row = data as { content: string; through_at: string } | null;
  return row?.content ? { content: row.content, throughAt: row.through_at } : null;
}

/** The summary as Tensor reads it, before the conversation. */
export function summaryLine(summary: ChatSummary | null): string {
  if (!summary) return "";
  return `\n\nEarlier in this conversation, before the messages you can see (a summary of what was said and done, oldest first). It is yours: use it as what you remember of this chat, without saying it is a summary.\n${summary.content}`;
}

type Message = Pick<PlainChatMessageRow, "role" | "content" | "status" | "created_at">;

/**
 * Folds what has left the window into the summary, when enough has. Safe to call after every
 * message: most calls find nothing to do. The messages are the conversation as read for the turn.
 */
export async function refreshChatSummary(admin: SupabaseClient, input: { chatId: string; userId: string; messages: Message[] }): Promise<void> {
  const out = leftOutOfContext(input.messages);
  if (out <= 0) return;
  const current = await readChatSummary(admin, input.chatId);
  const since = current ? Date.parse(current.throughAt) : -Infinity;
  const fresh = input.messages.slice(0, out).filter((message) => message.content && Date.parse(message.created_at) > since);
  if (fresh.length < (current ? BATCH : 1)) return;
  // The oldest first, up to what one writing takes; the rest go in the next.
  const taken: Message[] = [];
  let characters = 0;
  for (const message of fresh) {
    const length = message.content.length + 20;
    if (characters + length > MAX_INPUT_CHARACTERS && taken.length > 0) break;
    taken.push(message);
    characters += length;
  }
  const transcript = taken
    .map((message) => `${message.role === "user" ? "Them" : "You (Tensor)"}: ${message.content.slice(0, 8_000)}`)
    .join("\n\n");
  const content = await writeSummary(input.userId, current?.content ?? null, transcript);
  if (!content) return;
  const throughAt = taken[taken.length - 1]!.created_at;
  const { error } = await admin
    .from(TABLE)
    .upsert({ chat_id: input.chatId, user_id: input.userId, content, through_at: throughAt, updated_at: new Date().toISOString() }, { onConflict: "chat_id" });
  if (error) console.error("[Tensor Chats] Keeping the summary failed", error.message);
}

async function writeSummary(userId: string, before: string | null, transcript: string): Promise<string | null> {
  const { serverChatCall } = await import("@/lib/tensor-helper-call");
  const reply = await serverChatCall(
    userId,
    {
      model: SUMMARY_MODEL,
      max_tokens: 3_000,
      messages: [
        {
          role: "system",
          content:
            "You keep the running memory of one long conversation between a person and Tensor, their assistant. Write it as notes Tensor can rely on later: what they talked about, what was decided, what was made or changed (projects by name, sites and links, documents, orders, messages sent), names, numbers, dates and preferences that came up, and anything left open or promised. Oldest first, in short plain paragraphs or lines grouped by topic. Keep what matters and drop small talk. Never invent anything. At most about 1,200 words: when it would be longer, compress the oldest parts more.",
        },
        {
          role: "user",
          content: `${before ? `The memory so far:\n${before}\n\n` : ""}What was said next${before ? ", to fold in" : ""}:\n${transcript}\n\nWrite the whole memory again, ${before ? "with this folded in" : "from this"}. Reply with the memory only.`,
        },
      ],
    },
    { route: "chat-summary" },
  );
  const text = reply?.content?.trim();
  return text ? text.slice(0, 12_000) : null;
}

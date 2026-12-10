/**
 * What the person has read of their conversations with bots (database/brimble/7600): each
 * conversation's last message, and how many of the bot's messages came after they last read it.
 */

type Admin = { from: (table: string) => any };

export type ChatGlance = {
  /** The newest message: its start, when, and whether it is the bot's. */
  last: { text: string; at: string; fromBot: boolean } | null;
  /** The bot's messages since they last read it. */
  unread: number;
};

/** A message's start, as a list shows it: plain, one line. */
export function glanceText(text: string): string {
  return text
    .replace(/^>.*$/gm, "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_`#|]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}

/** Their conversations at a glance, by chat id: the newest message and the unread count. */
export async function glanceChats(admin: Admin, userId: string, chatIds: string[]): Promise<Map<string, ChatGlance>> {
  const glances = new Map<string, ChatGlance>();
  if (!chatIds.length) return glances;
  const { data: chats } = await admin.from("tensor_chats").select("id, read_at").eq("user_id", userId).in("id", chatIds);
  const readAt = new Map(((chats ?? []) as Array<{ id: string; read_at: string | null }>).map((chat) => [chat.id, chat.read_at]));
  await Promise.all(
    chatIds.map(async (chatId) => {
      const read = readAt.get(chatId) ?? null;
      const [{ data: newest }, counted] = await Promise.all([
        admin.from("tensor_chat_messages").select("content, role, created_at").eq("chat_id", chatId).neq("content", "").order("created_at", { ascending: false }).limit(1).maybeSingle(),
        // Never read since this began: nothing is unread (not the whole history at once).
        read
          ? admin.from("tensor_chat_messages").select("id", { count: "exact", head: true }).eq("chat_id", chatId).eq("role", "assistant").gt("created_at", read)
          : Promise.resolve({ count: 0 }),
      ]);
      const row = newest as { content: string; role: string; created_at: string } | null;
      glances.set(chatId, {
        last: row ? { text: glanceText(row.content), at: row.created_at, fromBot: row.role === "assistant" } : null,
        unread: (counted as { count: number | null }).count ?? 0,
      });
    }),
  );
  return glances;
}

/** Marks a conversation read now: what came before is no longer unread. */
export async function markChatRead(admin: Admin, userId: string, chatId: string): Promise<boolean> {
  const { data, error } = await admin.from("tensor_chats").update({ read_at: new Date().toISOString() }).eq("id", chatId).eq("user_id", userId).select("id");
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
}

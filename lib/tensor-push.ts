import "server-only";

/**
 * A bot reaching its person on their phone (database/brimble/7500_tensor_push_devices.sql): an
 * answer they did not stay for, work it finished in the background, a scheduled message. Sent through
 * Expo's push service, as Studio's are (lib/studio/push.ts); a token Expo says is gone is dropped.
 */

type Admin = { from: (table: string) => any };

const TABLE = "tensor_push_devices";
/** What a notification shows of a message: its start. */
const BODY_CHARS = 160;

export type BotPush = { userId: string; botId: string | null; botName: string; chatId: string; text: string };

export async function savePushToken(admin: Admin, userId: string, token: string, platform: string | null): Promise<void> {
  const { error } = await admin
    .from(TABLE)
    .upsert({ token, user_id: userId, platform: platform?.slice(0, 20) ?? null, updated_at: new Date().toISOString() }, { onConflict: "token" });
  if (error) throw error;
}

export async function removePushToken(admin: Admin, userId: string, token: string): Promise<void> {
  const { error } = await admin.from(TABLE).delete().eq("token", token).eq("user_id", userId);
  if (error) throw error;
}

/** A message's start, as a notification shows it: plain, one line, no Markdown. */
export function pushBody(text: string): string {
  const plain = text
    .replace(/^>.*$/gm, "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_`#>|]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > BODY_CHARS ? `${plain.slice(0, BODY_CHARS - 1).trimEnd()}…` : plain;
}

/** Tells their phones: the bot's name over the start of what it said. Best effort, never throws. */
export async function pushToPerson(admin: Admin, push: BotPush): Promise<void> {
  try {
    const body = pushBody(push.text);
    if (!body) return;
    const { data } = await admin.from(TABLE).select("token, user_id, created_at").eq("user_id", push.userId).limit(20);
    const devices = ((data ?? []) as Array<{ token: string; user_id: string; created_at: string }>).map((row) => ({ kind: "expo" as const, ...row }));
    if (!devices.length) return;
    const { sendExpo } = await import("@/lib/studio/push");
    const gone = await sendExpo(devices, {
      title: push.botName,
      body,
      // Where tapping it opens in the app: this bot's conversation.
      url: push.botId ? `tensor://bot/${push.botId}` : `tensor://chat/${push.chatId}`,
      // One notification per conversation: a newer message replaces the older.
      tag: `chat:${push.chatId}`,
    });
    if (gone.length) await admin.from(TABLE).delete().in("token", gone);
  } catch (error) {
    console.error("[Tensor Push] Sending failed", error);
  }
}

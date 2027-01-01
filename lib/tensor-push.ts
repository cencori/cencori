import "server-only";

import { readTensorAvatar } from "@/lib/tensor-profile";

/**
 * A bot reaching its person on their phone (database/brimble/7500_tensor_push_devices.sql): an
 * answer they did not stay for, work it finished in the background, a scheduled message. Sent through
 * Expo's push service, as Studio's are (lib/studio/push.ts); a token Expo says is gone is dropped.
 */

type Admin = { from: (table: string) => any };

const TABLE = "tensor_push_devices";
/** What a notification shows of a message: its start. */
const BODY_CHARS = 160;
/** How long after sending Expo is asked whether it reached the phone: it knows within moments. */
const RECEIPTS_AFTER_MS = 30_000;

export type BotPush = { userId: string; botId: string | null; botName: string; chatId: string; text: string; /** Said by one of the bots beside their main chat (a channel): from its face, and tapping it opens that. */ channel?: { avatar: unknown } | null };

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

/** Where the web draws a bot's face as a picture, for its notifications. */
const SITE = "https://www.tensorade.app";

/** A bot's face as a picture's address: its chosen face, or the one it starts with, or Tensor's. */
export function faceUrlFor(bot: { id: string; kind: string; avatar: unknown }): string {
  const spec = bot.avatar && typeof bot.avatar === "object" ? (bot.avatar as Record<string, unknown>) : null;
  if (spec && typeof spec.person === "string") {
    const query = new URLSearchParams({ person: spec.person, tone: typeof spec.tone === "string" ? spec.tone : "", bg: typeof spec.background === "string" ? spec.background : "" });
    return `${SITE}/api/face/avatar?${query}`;
  }
  return bot.kind === "tensor" ? `${SITE}/api/face/avatar?tensor=1` : `${SITE}/api/face/avatar?seed=${encodeURIComponent(bot.id)}`;
}

/** The face a notification comes from: a bot's, or, for their one chat, the face they gave Tensor. */
export async function faceUrl(admin: Admin, userId: string, botId: string | null): Promise<string | null> {
  if (!botId) {
    // Unread, it is Tensor's own: a notification always has a face.
    const { data } = await admin.from("user_profiles").select("tensor_avatar").eq("id", userId).maybeSingle();
    return faceUrlFor({ id: userId, kind: "tensor", avatar: readTensorAvatar((data as { tensor_avatar?: unknown } | null)?.tensor_avatar) });
  }
  const { data } = await admin.from("tensor_bots").select("id, kind, avatar").eq("id", botId).maybeSingle();
  return data ? faceUrlFor(data as { id: string; kind: string; avatar: unknown }) : null;
}

/** Tells their phones: the bot's name over the start of what it said. Best effort, never throws. */
export async function pushToPerson(admin: Admin, push: BotPush): Promise<void> {
  try {
    const body = pushBody(push.text);
    if (!body) return;
    const { data } = await admin.from(TABLE).select("token, user_id, created_at").eq("user_id", push.userId).limit(20);
    const devices = ((data ?? []) as Array<{ token: string; user_id: string; created_at: string }>).map((row) => ({ kind: "expo" as const, ...row }));
    if (!devices.length) return void console.info("[Tensor Push] No phone to tell", { user: push.userId });
    const { expoReceipts, sendExpo } = await import("@/lib/studio/push");
    const gone = await sendExpo(devices, {
      title: push.botName,
      body,
      // From the bot, as a message: its face (web's /api/face/avatar), and its conversation.
      sender: { id: push.botId ?? push.chatId, name: push.botName, image: push.channel ? faceUrlFor({ id: push.chatId, kind: "bot", avatar: push.channel.avatar }) : await faceUrl(admin, push.userId, push.botId), conversation: push.chatId },
      // Where tapping it opens in the app: this bot's conversation.
      url: push.botId ? `tensor://bot/${push.botId}` : `tensor://${push.channel ? "channel" : "chat"}/${push.chatId}`,
      // One notification per conversation: a newer message replaces the older.
      tag: `chat:${push.chatId}`,
    }, undefined, (ids) => {
      // Whether it got there, in the log: a phone that never rings is otherwise silent here too.
      setTimeout(() => {
        void expoReceipts(ids).then((told) =>
          told && !told.errors.length
            ? console.info("[Tensor Push] Told their phone", { user: push.userId, sent: ids.length, delivered: told.delivered })
            : console.error("[Tensor Push] Did not reach their phone", { user: push.userId, sent: ids.length, errors: told?.errors ?? ["no receipt"] }),
        );
      }, RECEIPTS_AFTER_MS).unref?.();
    });
    if (gone.length) await admin.from(TABLE).delete().in("token", gone);
  } catch (error) {
    console.error("[Tensor Push] Sending failed", error);
  }
}

import type { SupabaseClient } from "@supabase/supabase-js";
import { markMessageVia } from "@/lib/tensor-chats";
import { DEVICE_USE, kindLine } from "@/lib/tensor-device";
import type { ReadyFile } from "@/lib/tensor-whatsapp-files";

/**
 * The channels someone has Tensor on, besides the app: which reach a given conversation, whether
 * Tensor can write first there now, and writing there. Everything Tensor says of its own accord
 * (check-ins, follow-ups, scheduled tasks) goes through reachOnWhatsApp, and every turn is told by
 * channelsNote where it is being talked to and where its words go, so what it says of its channels
 * is what happens. A new channel (Telegram, email) is added here.
 */

/** WhatsApp lets a business write freely only within a day of the person's last message there. */
export const WHATSAPP_WINDOW_MS = 24 * 60 * 60_000 - 10 * 60_000;

/**
 * Their WhatsApp, for one conversation: not linked; linked with its texts landing in another
 * conversation or project; or landing here, and until when Tensor may write first.
 */
export type WhatsAppReach =
  | { state: "none" }
  | { state: "elsewhere" }
  | { state: "here"; phone: string; openUntil: string | null };

type Link = { phone: string; bot_id: string | null; chat_id: string | null; task_id: string | null; last_message_at: string | null };

/** Where their WhatsApp stands for this conversation. Null when it could not be read. */
export async function whatsAppReach(admin: SupabaseClient, userId: string, chatId: string): Promise<WhatsAppReach | null> {
  const { data, error } = await admin
    .from("tensor_whatsapp_links")
    .select("phone, bot_id, chat_id, task_id, last_message_at")
    .eq("user_id", userId)
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("[Tensor Channels] Reading their WhatsApp failed", error.message);
    return null;
  }
  const link = data as Link | null;
  if (!link) return { state: "none" };
  // A reply there has to land where this was said.
  if (link.task_id || (link.chat_id && link.chat_id !== chatId)) return { state: "elsewhere" };
  if (!link.chat_id && link.bot_id) {
    const { data: bot } = await admin.from("tensor_bots").select("plain_chat_id").eq("id", link.bot_id).maybeSingle();
    if ((bot as { plain_chat_id: string | null } | null)?.plain_chat_id !== chatId) return { state: "elsewhere" };
  }
  return { state: "here", phone: link.phone, openUntil: link.last_message_at ? new Date(Date.parse(link.last_message_at) + WHATSAPP_WINDOW_MS).toISOString() : null };
}

/** Whether Tensor may write first on their WhatsApp now, from this conversation. */
export function isOpen(reach: WhatsAppReach | null, now = Date.now()): reach is Extract<WhatsAppReach, { state: "here" }> {
  return reach?.state === "here" && reach.openUntil !== null && Date.parse(reach.openUntil) > now;
}

/**
 * Sends what Tensor said of its own accord to their WhatsApp too, when it can go there, and marks
 * the message as said there; whether it went. Never throws: it is in the app either way.
 */
export async function reachOnWhatsApp(admin: SupabaseClient, input: { userId: string; chatId: string; messageId?: string | null; text: string; why: string; files?: ReadyFile[] }): Promise<boolean> {
  let went = false;
  try {
    const token = process.env.META_SYSTEM_USER_TOKEN;
    if (!token || !input.text.trim()) return false;
    const reach = await whatsAppReach(admin, input.userId, input.chatId);
    if (!isOpen(reach)) {
      // Not linked is the usual case, and not worth a line.
      if (reach && reach.state !== "none") console.info("[Tensor Channels] Not sent on WhatsApp", { user: input.userId, why: input.why, reason: reach.state === "elsewhere" ? "linked to another conversation" : "a day since they last wrote there" });
      return false;
    }
    const [{ liveSharedNumber }, whatsapp, { inTexts }] = await Promise.all([import("@/lib/tensor-shared-whatsapp"), import("@/lib/channels/whatsapp"), import("@/lib/tensor-texts")]);
    const { keepSaid } = await import("@/lib/tensor-whatsapp-replies");
    const live = await liveSharedNumber(admin as never);
    if (!live) return false;
    const channel = {
      id: "tensor-shared-whatsapp",
      projectId: "",
      status: "active",
      accessTokenEncrypted: null,
      metadata: { kind: "whatsapp_channel", phone_number_id: live.phoneNumberId, enabled: true },
    } as unknown as Parameters<typeof whatsapp.sendText>[0];
    // Each bubble a message of its own, as in the app.
    const texts = inTexts(async (one) => {
      await whatsapp.sendText(channel, token, reach.phone, one, undefined, (id, body) => keepSaid(admin, { phone: reach.phone, userId: input.userId }, id, body));
      went = true;
    });
    texts.add(input.text);
    await texts.end();
    if (went && input.files?.length) {
      const { notSent, sendReady } = await import("@/lib/tensor-whatsapp-files");
      const failed = await sendReady(channel, token, reach.phone, input.files, (id, body) => keepSaid(admin, { phone: reach.phone, userId: input.userId }, id, body));
      if (failed.length) await whatsapp.sendText(channel, token, reach.phone, notSent(failed));
    }
    if (went) console.info("[Tensor Channels] Sent on WhatsApp", { user: input.userId, why: input.why });
    else console.error("[Tensor Channels] WhatsApp took none of it", { user: input.userId, why: input.why });
  } catch (error) {
    console.error("[Tensor Channels] Sending on WhatsApp failed", { user: input.userId, why: input.why, error: error instanceof Error ? error.message : String(error) });
  }
  if (went && input.messageId) {
    await markMessageVia(admin, input.messageId, "whatsapp").catch((error: unknown) => console.error("[Tensor Channels] Marking a message failed", error instanceof Error ? error.message : String(error)));
  }
  return went;
}

/** Whether WhatsApp is where they last wrote in this conversation. */
async function lastWroteThere(admin: SupabaseClient, chatId: string): Promise<boolean> {
  const { data } = await admin.from("tensor_chat_messages").select("via").eq("chat_id", chatId).eq("role", "user").order("created_at", { ascending: false }).limit(1).maybeSingle();
  return (data as { via: string | null } | null)?.via === "whatsapp";
}

/** Whether finished work will be told on WhatsApp (followOnWhatsApp): asked before it is put into words. Never throws. */
export async function followsOnWhatsApp(admin: SupabaseClient, input: { userId: string; chatId: string }): Promise<boolean> {
  try {
    return (await lastWroteThere(admin, input.chatId)) && isOpen(await whatsAppReach(admin, input.userId, input.chatId));
  } catch {
    return false;
  }
}

/** Finished work, told on WhatsApp when that is where they last wrote in this conversation. */
export async function followOnWhatsApp(admin: SupabaseClient, input: { userId: string; chatId: string; messageId: string; text: string; files?: ReadyFile[] }): Promise<boolean> {
  if (!(await lastWroteThere(admin, input.chatId))) return false;
  return reachOnWhatsApp(admin, { ...input, why: "finished work" });
}

/** How a turn came about: they wrote in the app, they wrote on WhatsApp, or Tensor is speaking first. */
export type TurnPlace = "app" | "whatsapp" | "first";

/**
 * What Tensor is told about its channels, each turn: where it is being talked to, where its answer
 * goes, and what reaches them where. Facts only; how it says them is its own.
 */
export function channelsNote(input: { place: TurnPlace; reach: WhatsAppReach | null; clock: (at: Date) => string; phoneTold: boolean; device?: string | null; now?: number }): string {
  const { place, reach } = input;
  const open = isOpen(reach, input.now);
  const lines = [
    "Your channels. One conversation can be read in more than one place, and \"this chat\" is not a place: say which one you mean (the Tensor app, or WhatsApp).",
    place === "whatsapp"
      ? "- Now: they are writing on WhatsApp, and this answer goes to them there. It is kept in the Tensor app too."
      : place === "app"
        ? `- Now: they are writing ${input.device ?? "in the Tensor app (web, phone or desktop; which one is not known)"}, not on WhatsApp. This answer shows in the app only, wherever they are signed in.${input.device ? ` ${DEVICE_USE}` : ""}`
        : `- Now: you are speaking first. This goes in the Tensor app${open ? ", and to their WhatsApp too" : ", and not to WhatsApp"}.`,
  ];
  if (!reach) lines.push("- WhatsApp: whether it is linked could not be checked just now. Say so if it matters; do not guess.");
  else if (reach.state === "none") lines.push("- WhatsApp: not linked. Nothing you say reaches them there until they link it.");
  else if (reach.state === "elsewhere") lines.push("- WhatsApp: linked, but their texts there land in another conversation or project of theirs. What you say first here, scheduled tasks included, does not go to WhatsApp.");
  else {
    lines.push(
      "- WhatsApp: linked to this conversation. What you say first here (scheduled tasks, follow-ups, check-ins) goes there as well as the app, but only within 24 hours of their last message on WhatsApp: WhatsApp's rule, for every business. Past that it reaches them in the app only, until they text you there again. " +
        (reach.openUntil === null
          ? "They have not texted there yet, so nothing can go there now."
          : `${open ? "You can write there until" : "That ran out"} ${input.clock(new Date(reach.openUntil))}${open ? "; each message from them there starts the 24 hours again" : ""}.`),
      "- On WhatsApp they can send you text, voice notes, pictures and files (a PDF, a Word document, plain text and the like); videos, stickers, locations and contacts do not reach you there.",
      "- Files you make in answer to them on WhatsApp (documents, spreadsheets, what your work made) are sent to them there as files.",
      "- Work you finish later is told where they last wrote, the app or WhatsApp. A research report is posted in the app only.",
      "- Asked to send something regularly on WhatsApp, say yes and tell them this limit plainly, once. Never promise it will always arrive there.",
    );
  }
  lines.push(
    ...(input.phoneTold ? ["- What you say first here also shows as a notification on their phone, when they have the Tensor app there with notifications on."] : []),
    "- Telegram, Slack messages to you, texting you by SMS, calling you, and writing to an email address of yours: not available yet. Do not offer them or say you are on them.",
    "- Messages of theirs marked as from WhatsApp were written there; the others in Tensor itself. A note on one says the device when they moved to it, and it holds until the next note; before the first, it is not known. If something you said about where a message goes turns out wrong, own it and say what is true. Never mention these notes.",
  );
  return lines.join("\n");
}

/** For the model: which of their messages came from WhatsApp, and the device where they moved to another. */
export function withChannelNotes<T extends { role: string; content: string | null; via?: string | null }>(messages: T[]): T[] {
  let last: string | null = null;
  return messages.map((message) => {
    if (message.role !== "user" || !message.via || !message.content) return message;
    const moved = message.via !== last;
    last = message.via;
    const place = message.via === "whatsapp" ? "on WhatsApp" : moved ? kindLine(message.via) : null;
    return place ? { ...message, content: `${message.content}\n\n[Tensor's note: they wrote this ${place}.]` } : message;
  });
}

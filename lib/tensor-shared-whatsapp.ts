import "server-only";

import { randomInt } from "crypto";
import type { createAdminClient } from "@/lib/supabaseAdmin";
import type { Bot } from "@/lib/tensor-bots";
import type { InboundMessage, WhatsAppChannel } from "@/lib/channels/whatsapp";
import { namedIn, notSent, readyFromWork, sendReady, type ReadyFile } from "@/lib/tensor-whatsapp-files";
import { canOpen, gathered, openSent, saidIn, type SentFile } from "@/lib/tensor-whatsapp-sent";
import { forgetOld, keepSaid, repliedTo, replyNote, withQuote } from "@/lib/tensor-whatsapp-replies";

/*
 * Tensor's own WhatsApp number, shared by everyone (database/brimble/8000_tensor_shared_whatsapp.sql).
 *
 * - The number goes on Cencori's WhatsApp Business Account as a business's own number does
 *   (lib/channels/whatsapp-own-number.ts): Meta texts it a code, someone at Cencori gives the code
 *   to Tensor (whatsapp.shared_setup), and it is registered. Done once.
 * - Anyone links their WhatsApp with one tap: a link that opens WhatsApp to the number with
 *   "Hi! Link 123456" typed in (whatsapp.link). Sending it links that WhatsApp to them.
 * - From a linked WhatsApp, each message goes to the bot they last talked to there, Tensor first;
 *   "@Eve" at the start goes to Eve and stays with her. The bot answers in its one conversation
 *   (lib/tensor-bot-channels.ts answerOnChannel), so the apps show both, and the answer goes back
 *   on WhatsApp under the bot's name.
 * - Accounts not on the bots layout (classic Tensor) have no bots: their messages go to a plain chat
 *   of theirs (the one they linked from, or a new "WhatsApp" chat), or to one of their projects:
 *   the one they linked from, or "@Project" at the start, which stays until "@Tensor".
 */

type Admin = ReturnType<typeof createAdminClient>;

const DISPLAY_NAME = "Tensor";
const CODE_TTL_MS = 30 * 60_000;
/** Key label for the registration PIN (encryptApiKey derives its key from it). */
const PIN_LABEL = "tensor-shared-whatsapp";

type SharedRow = { phone: string; phone_number_id: string; status: "pending" | "live"; pin_encrypted: string | null; code_sent_at: string | null };

async function sharedRow(admin: Admin): Promise<SharedRow | null> {
  const { data } = await admin.from("tensor_shared_whatsapp").select("phone, phone_number_id, status, pin_encrypted, code_sent_at").eq("id", 1).maybeSingle();
  return (data as SharedRow | null) ?? null;
}

/** Whether Tensor's number is waiting on Meta's code (sent, not yet given). */
export async function sharedNumberPending(admin: Admin): Promise<boolean> {
  const row = await sharedRow(admin).catch(() => null);
  return row?.status === "pending";
}

/** The number, once it is live: its Meta id and how people dial it. */
export async function liveSharedNumber(admin: Admin): Promise<{ phone: string; phoneNumberId: string } | null> {
  const row = await sharedRow(admin).catch(() => null);
  return row?.status === "live" ? { phone: row.phone, phoneNumberId: row.phone_number_id } : null;
}

function account(): { wabaId: string; token: string } | null {
  const wabaId = process.env.STUDIO_WABA_ID;
  const token = process.env.META_SYSTEM_USER_TOKEN;
  return wabaId && token ? { wabaId, token } : null;
}

/** The number as a channel, for the sending helpers (it belongs to no project). */
function channelFor(phoneNumberId: string): WhatsAppChannel {
  return {
    id: "tensor-shared-whatsapp",
    projectId: "",
    status: "active",
    accessTokenEncrypted: null,
    metadata: { kind: "whatsapp_channel", phone_number_id: phoneNumberId, enabled: true } as WhatsAppChannel["metadata"],
  };
}

/* ---------------------------------------------------------------------------
   Setting the number up (once)
   --------------------------------------------------------------------------- */

/** Step one: the number on Cencori's WhatsApp account, and Meta's code sent to it. */
export async function startSharedNumber(
  admin: Admin,
  input: { phone: string; voice?: boolean },
): Promise<{ ok: true; phone: string; live?: { from: string | null } } | { ok: false; message: string }> {
  const meta = account();
  if (!meta) return { ok: false, message: "Cencori's WhatsApp account is not set up on this server (STUDIO_WABA_ID, META_SYSTEM_USER_TOKEN)." };
  const { readNumber, explainMetaError } = await import("@/lib/channels/whatsapp-own-number");
  const { addPhoneNumber, findPhoneNumber, requestVerificationCode } = await import("@/lib/channels/whatsapp");
  const number = readNumber(input.phone);
  if (!number) return { ok: false, message: "That is not a phone number." };
  try {
    const found = await findPhoneNumber(meta.wabaId, meta.token, number.e164);
    // Already on WhatsApp through Cencori's own account (one of our agents' numbers): it is taken
    // over as it is, with no code, since only Meta's app can text a number that is in use.
    if (found && found.status === "CONNECTED") {
      try {
        const adopted = await adoptConnectedNumber(admin, { phoneNumberId: found.id, e164: number.e164, token: meta.token, wabaId: meta.wabaId });
        return { ok: true, phone: number.pretty, live: { from: adopted.from } };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : "The number could not be taken over." };
      }
    }
    const phoneNumberId = found?.id ?? (await addPhoneNumber(meta.wabaId, meta.token, { cc: number.cc, phoneNumber: number.national, verifiedName: DISPLAY_NAME }));
    await requestVerificationCode(phoneNumberId, meta.token, input.voice ? "VOICE" : "SMS");
    const { error } = await admin
      .from("tensor_shared_whatsapp")
      .upsert({ id: 1, phone: number.e164, phone_number_id: phoneNumberId, status: "pending", code_sent_at: new Date().toISOString(), updated_at: new Date().toISOString() }, { onConflict: "id" });
    if (error) return { ok: false, message: "The number could not be saved." };
    return { ok: true, phone: number.pretty };
  } catch (error) {
    return { ok: false, message: explainMetaError(error).message };
  }
}

/**
 * A number already registered on Cencori's account, made Tensor's: the agent it was connected to
 * stops answering on it (its channel turned off, kept so it can be seen), its registration PIN is
 * kept for Tensor's number, and Tensor's official profile goes on it.
 */
async function adoptConnectedNumber(
  admin: Admin,
  input: { phoneNumberId: string; e164: string; token: string; wabaId: string },
): Promise<{ from: string | null }> {
  const { decryptApiKey, encryptApiKey } = await import("@/lib/encryption");
  const { data: rows } = await admin
    .from("tool_connections")
    .select("id, project_id, metadata")
    .eq("connector_slug", "whatsapp-channel")
    .eq("metadata->>phone_number_id", input.phoneNumberId);
  const channels = (rows ?? []) as Array<{ id: string; project_id: string; metadata: Record<string, unknown> | null }>;
  let pin: string | null = null;
  let from: string | null = null;
  for (const row of channels) {
    const metadata = row.metadata ?? {};
    const { data: project } = await admin.from("projects").select("name, organization_id").eq("id", row.project_id).maybeSingle();
    from ??= (project as { name?: string } | null)?.name ?? null;
    const sealed = typeof metadata.registration_pin_encrypted === "string" ? metadata.registration_pin_encrypted : null;
    const organizationId = (project as { organization_id?: string } | null)?.organization_id;
    if (!pin && sealed && organizationId) {
      try {
        pin = decryptApiKey(sealed, organizationId);
      } catch {
        // Unreadable: Tensor's number is live without it; moving it again would need a new code.
      }
    }
  }
  // Tensor's first: only once it is saved does the agent let go, so a failed save leaves it as it was.
  const { error } = await admin.from("tensor_shared_whatsapp").upsert(
    {
      id: 1,
      phone: input.e164,
      phone_number_id: input.phoneNumberId,
      status: "live",
      pin_encrypted: pin ? encryptApiKey(pin, PIN_LABEL) : null,
      code_sent_at: null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "id" },
  );
  if (error) throw new Error(`The number could not be saved as Tensor's (database: ${error.message}).`);
  for (const row of channels) {
    await admin
      .from("tool_connections")
      .update({ metadata: { ...(row.metadata ?? {}), enabled: false, moved_to_tensor_at: new Date().toISOString() } })
      .eq("id", row.id);
  }
  const { subscribeAppToWaba } = await import("@/lib/channels/whatsapp");
  await subscribeAppToWaba(input.wabaId, input.token).catch((failure) => console.error("[Tensor WhatsApp] Subscribing the app failed", failure instanceof Error ? failure.message : failure));
  await officialProfile(input.phoneNumberId, input.token).catch((failure) => console.error("[Tensor WhatsApp] Setting the profile failed", failure instanceof Error ? failure.message : failure));
  return { from };
}

/** Step two: Meta's code, and the number registered and live. */
export async function finishSharedNumber(admin: Admin, input: { code: string }): Promise<{ ok: true; phone: string } | { ok: false; message: string }> {
  const meta = account();
  if (!meta) return { ok: false, message: "Cencori's WhatsApp account is not set up on this server." };
  const row = await sharedRow(admin);
  if (!row) return { ok: false, message: "Send the code first (whatsapp.shared_setup with the phone number)." };
  if (row.status === "live") return { ok: true, phone: `+${row.phone}` };
  const code = input.code.replace(/\D/g, "");
  if (code.length !== 6) return { ok: false, message: "Meta's code is 6 digits." };
  const { explainMetaError } = await import("@/lib/channels/whatsapp-own-number");
  const { registerPhoneNumber, subscribeAppToWaba, verifyPhoneCode } = await import("@/lib/channels/whatsapp");
  try {
    await verifyPhoneCode(row.phone_number_id, meta.token, code);
  } catch (error) {
    if (!/already verified/i.test(error instanceof Error ? error.message : "")) return { ok: false, message: explainMetaError(error).message };
  }
  // On for the Cloud API, with a two-step PIN kept (needed to move or register it again).
  const pin = String(randomInt(0, 1_000_000)).padStart(6, "0");
  try {
    await registerPhoneNumber(row.phone_number_id, meta.token, pin);
  } catch (error) {
    if (!/already registered/i.test(error instanceof Error ? error.message : "")) return { ok: false, message: explainMetaError(error).message };
  }
  await subscribeAppToWaba(meta.wabaId, meta.token).catch((error) => console.error("[Tensor WhatsApp] Subscribing the app failed", error instanceof Error ? error.message : error));
  await officialProfile(row.phone_number_id, meta.token).catch((error) => console.error("[Tensor WhatsApp] Setting the profile failed", error instanceof Error ? error.message : error));
  const { encryptApiKey } = await import("@/lib/encryption");
  await admin.from("tensor_shared_whatsapp").update({ status: "live", pin_encrypted: encryptApiKey(pin, PIN_LABEL), updated_at: new Date().toISOString() }).eq("id", 1);
  return { ok: true, phone: `+${row.phone}` };
}

/**
 * What people see when they open Tensor's chat on WhatsApp: Tensor's mark, by Cencori, and where
 * Tensor lives. The name over the chat is the number's display name ("Tensor"), which Meta approves.
 */
async function officialProfile(phoneNumberId: string, token: string): Promise<{ picture: "set" | "none" | "failed" }> {
  const { setBusinessProfile } = await import("@/lib/channels/whatsapp");
  const [{ readFile }, path] = await Promise.all([import("node:fs/promises"), import("node:path")]);
  const bytes = await readFile(path.join(process.cwd(), "public", "brand", "tensor-whatsapp.png")).catch(() => null);
  return setBusinessProfile(phoneNumberId, token, {
    about: "Tensor, by Cencori. The official Tensor on WhatsApp.",
    description: "Tensor is Cencori's AI. Link your WhatsApp from Tensor, then text it here as you do in the app.",
    websites: ["https://tensorade.app", "https://cencori.com"],
    vertical: "PROF_SERVICES",
    ...(bytes ? { picture: { bytes: new Uint8Array(bytes), type: "image/png" as const } } : {}),
  });
}

/** The live number's profile set again (after the picture or the words change). */
export async function refreshSharedProfile(admin: Admin): Promise<{ ok: true; phone: string; picture: "set" | "none" | "failed" } | { ok: false; message: string }> {
  const meta = account();
  if (!meta) return { ok: false, message: "Cencori's WhatsApp account is not set up on this server." };
  const live = await liveSharedNumber(admin);
  if (!live) return { ok: false, message: "Tensor's WhatsApp number is not live yet." };
  try {
    const done = await officialProfile(live.phoneNumberId, meta.token);
    return { ok: true, phone: `+${live.phone}`, picture: done.picture };
  } catch (error) {
    const { explainMetaError } = await import("@/lib/channels/whatsapp-own-number");
    return { ok: false, message: explainMetaError(error).message };
  }
}

/* ---------------------------------------------------------------------------
   Linking someone's WhatsApp
   --------------------------------------------------------------------------- */

/** A one-tap link: WhatsApp opens to Tensor's number with "Hi! Link 123456" typed in. */
export async function linkWhatsapp(
  admin: Admin,
  input: { userId: string; botId?: string | null; chatId?: string | null; taskId?: string | null },
): Promise<{ ok: true; url: string; number: string } | { ok: false; message: string }> {
  const live = await liveSharedNumber(admin);
  if (!live) return { ok: false, message: "Tensor's WhatsApp number is not live yet." };
  // One code at a time for them; an old one stops working.
  await admin.from("tensor_whatsapp_link_codes").delete().eq("user_id", input.userId);
  let code = "";
  for (let tries = 0; tries < 5 && !code; tries++) {
    const candidate = String(randomInt(100_000, 1_000_000));
    const { error } = await admin
      .from("tensor_whatsapp_link_codes")
      .insert({
        code: candidate,
        user_id: input.userId,
        bot_id: input.botId ?? null,
        chat_id: input.chatId ?? null,
        task_id: input.taskId ?? null,
        expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(),
      });
    if (!error) code = candidate;
  }
  if (!code) return { ok: false, message: "A link could not be made just now." };
  return { ok: true, url: `https://wa.me/${live.phone}?text=${encodeURIComponent(`Hi! Link ${code}`)}`, number: `+${live.phone}` };
}

/** Whether they have linked a WhatsApp, and which. */
export async function linkedWhatsapp(admin: Admin, userId: string): Promise<string | null> {
  const { data } = await admin.from("tensor_whatsapp_links").select("phone").eq("user_id", userId).order("linked_at", { ascending: false }).limit(1).maybeSingle();
  return (data?.phone as string | undefined) ? `+${data!.phone as string}` : null;
}

/** Unlinks their WhatsApp: texts from it no longer reach Tensor as them, and nothing goes to it. */
export async function unlinkWhatsapp(admin: Admin, userId: string): Promise<void> {
  const [links, codes] = await Promise.all([
    admin.from("tensor_whatsapp_links").delete().eq("user_id", userId),
    admin.from("tensor_whatsapp_link_codes").delete().eq("user_id", userId),
  ]);
  if (links.error) throw links.error;
  if (codes.error) throw codes.error;
}

/* ---------------------------------------------------------------------------
   Messages to the number
   --------------------------------------------------------------------------- */

const LINK_CODE = /\blink\s*(\d{6})\b/i;

async function theirBots(admin: Admin, userId: string): Promise<Bot[]> {
  const { data } = await admin.from("tensor_bots").select("*").eq("user_id", userId).is("archived_at", null).order("position", { ascending: true });
  return ((data ?? []) as Bot[]).filter((bot) => bot.plain_chat_id);
}

/** "@Eve what's next" → Eve, "what's next". A name that is none of theirs is left in the text. */
function addressed(text: string, bots: Bot[]): { bot: Bot | null; rest: string } {
  const match = /^@([\p{L}\p{N}_-]+)[\s,:]*/u.exec(text);
  if (!match) return { bot: null, rest: text };
  const wanted = match[1]!.toLowerCase();
  const bot = bots.find((one) => one.name.toLowerCase() === wanted) ?? bots.find((one) => one.name.toLowerCase().startsWith(wanted)) ?? null;
  return bot ? { bot, rest: text.slice(match[0].length).trim() } : { bot: null, rest: text };
}

/** Each sender's newest message on Tensor's number, as this server has seen them. */
const latestFrom = new Map<string, string>();

/** Each message to Tensor's number: linking, or one of their bots answering. */
export async function handleSharedMessages(admin: Admin, phoneNumberId: string, messages: InboundMessage[]): Promise<void> {
  const token = process.env.META_SYSTEM_USER_TOKEN;
  if (!token) return;
  const channel = channelFor(phoneNumberId);
  const { markReadAndTyping, sendText } = await import("@/lib/channels/whatsapp");
  // One sender's messages in order; different senders side by side.
  const bySender = new Map<string, InboundMessage[]>();
  for (const message of messages) bySender.set(message.from, [...(bySender.get(message.from) ?? []), message]);
  await Promise.all(
    [...bySender.entries()].map(async ([from, theirs]) => {
      latestFrom.set(from, theirs[theirs.length - 1]!.id);
      // A reply quotes their message only when they have written again since it (in this delivery or
      // a later one), so it is clear which one it answers; otherwise it is a plain text, as with a person.
      const send: Pick<typeof import("@/lib/channels/whatsapp"), "markReadAndTyping" | "sendText"> = {
        markReadAndTyping,
        sendText: (to, accessToken, phone, text, replyTo, onSent) =>
          sendText(to, accessToken, phone, text, replyTo && latestFrom.get(from) !== replyTo ? replyTo : undefined, onSent),
      };
      // A reaction to a message is not a message.
      const said = theirs.filter((one) => one.type !== "reaction");
      if (!said.length) return;
      // Seen at once, even while the rest of an album is waited for.
      if (said.some((one) => one.media)) void markReadAndTyping(channel, token, said[said.length - 1]!.id).catch(() => {});
      for (const together of await gathered(from, said)) {
        try {
          await answerOne(admin, channel, token, from, together, send);
        } catch (error) {
          console.error("[Tensor WhatsApp] A message could not be answered", error instanceof Error ? error.message : error);
        }
      }
    }),
  );
}

async function answerOne(
  admin: Admin,
  channel: WhatsAppChannel,
  token: string,
  from: string,
  /** Answered as one: usually one, more when there are pictures or files among them. */
  messages: InboundMessage[],
  send: Pick<typeof import("@/lib/channels/whatsapp"), "markReadAndTyping" | "sendText">,
): Promise<void> {
  const message = messages[messages.length - 1]!;
  void send.markReadAndTyping(channel, token, message.id).catch(() => {});
  let text = messages.map((one) => one.text ?? "").filter(Boolean).join("\n\n");

  // Linking: the code they were given, in the message the link typed for them.
  const code = LINK_CODE.exec(text)?.[1];
  if (code) {
    const { data } = await admin.from("tensor_whatsapp_link_codes").select("user_id, bot_id, chat_id, task_id, expires_at").eq("code", code).maybeSingle();
    const found = data as { user_id: string; bot_id: string | null; chat_id: string | null; task_id: string | null; expires_at: string } | null;
    if (found && Date.parse(found.expires_at) > Date.now()) {
      await admin.from("tensor_whatsapp_link_codes").delete().eq("code", code);
      await admin
        .from("tensor_whatsapp_links")
        .upsert(
          { phone: from, user_id: found.user_id, bot_id: found.bot_id, chat_id: found.chat_id, task_id: found.task_id, linked_at: new Date().toISOString() },
          { onConflict: "phone" },
        );
      // What else they wrote ("Hi!") is their first message to the bot.
      text = text.replace(LINK_CODE, "").trim() || "Hi!";
    } else if (!found || Date.parse(found.expires_at) <= Date.now()) {
      await send.sendText(channel, token, from, "That link has expired. Ask Tensor for a new one.", message.id);
      return;
    }
  }

  const { data: link } = await admin.from("tensor_whatsapp_links").select("user_id, bot_id, chat_id, task_id").eq("phone", from).maybeSingle();
  if (!link) {
    await send.sendText(channel, token, from, "This is Tensor. To text Tensor here, open Tensor and ask it to link your WhatsApp.", message.id);
    return;
  }
  const userId = link.user_id as string;
  // What they said, and the pictures and files with it.
  if (!messages.some(canOpen)) {
    await send.sendText(channel, token, from, "Text, voice notes, pictures and files reach Tensor here. That one did not.", message.id);
    return;
  }
  const sent = await openSent(channel, token, userId, messages);
  text = code ? text : sent.text;
  if (!text && !sent.files.length) {
    if (messages.every((one) => one.audio)) {
      await send.sendText(channel, token, from, "That voice note could not be heard. Try again, or type it.", message.id);
      return;
    }
    text = "(Sent something that could not be opened.)";
  }

  // Which message they replied to, and this one and the answer kept to be replied to in turn.
  const whose = { phone: from, userId };
  const replyTo = messages.find((one) => one.replyTo)?.replyTo ?? null;
  const [said] = await Promise.all([
    replyTo ? repliedTo(admin, whose, replyTo) : null,
    forgetOld(admin, from),
    ...messages.map((one) => keepSaid(admin, whose, one.id, saidIn(one) || (messages.length === 1 ? text : "[Voice note]"))),
  ]);
  const lost = Boolean(replyTo) && !said;
  // Files made in the answer, sent under its words.
  const going = new Map<string, ReadyFile>();
  const carries = { files: sent.files, missed: sent.missed, onFile: (of: string, file: ReadyFile) => void going.set(of, file) };
  if (lost) console.info("[Tensor WhatsApp] The message they replied to is not known");
  const keep = (id: string, body: string) => keepSaid(admin, whose, id, body);

  // Tensor reacting to their message: the same reaction on it in WhatsApp.
  const react = (emoji: string) => {
    void import("@/lib/channels/whatsapp")
      .then(({ sendReaction }) => sendReaction(channel, token, from, message.id, emoji))
      .catch((error: unknown) => console.error("[Tensor WhatsApp] Reacting failed", error instanceof Error ? error.message : error));
  };
  // The answer as a person texts it: each bubble as it is written. "typing…" shows only
  // while it is writing, not while it is off doing something, as with a person.
  const { inTexts } = await import("@/lib/tensor-texts");
  const answering = (name: string | null) => {
    let problem = "";
    let writing = true;
    const typing = () => void (writing && send.markReadAndTyping(channel, token, message.id).catch(() => {}));
    // WhatsApp drops "typing…" after about 25 seconds.
    const still = setInterval(typing, 20_000);
    const texts = inTexts(async (one, first) => {
      await send.sendText(channel, token, from, first && name ? `*${name}*\n${one}` : one, first ? message.id : undefined, keep);
      typing();
    });
    return {
      live: {
        add(piece: string) {
          if (!writing) {
            writing = true;
            typing();
          }
          texts.add(piece);
        },
        pause() {
          writing = false;
          texts.pause();
        },
        failed: (why: string) => void (problem = why),
      },
      /** The rest of it sent; one that failed says so rather than leaving them waiting. */
      async finish(answer: string | null, reacted: boolean) {
        writing = false;
        clearInterval(still);
        const sent = await texts.end();
        if (problem) await send.sendText(channel, token, from, problem, sent ? undefined : message.id, keep);
        else if (!sent && answer?.trim()) {
          const whole = inTexts((one, first) => send.sendText(channel, token, from, first && name ? `*${name}*\n${one}` : one, first ? message.id : undefined, keep));
          whole.add(answer);
          await whole.end();
        } else if (!sent && !reacted && !going.size) console.warn("[Tensor WhatsApp] An answer had nothing to send");
        const failed = await sendReady(channel, token, from, [...going.values()], keep);
        if (failed.length) await send.sendText(channel, token, from, notSent(failed), undefined, keep);
      },
    };
  };
  let reacted = false;
  const reacting = (emoji: string) => {
    reacted = true;
    react(emoji);
  };
  // Classic Tensor (not on the bots layout): a plain chat of theirs, or one of their projects. It is
  // the dashboard they are on that decides, not whether they could switch to the bots one.
  const [{ botsPreviewFor }, { readDashboard }] = await Promise.all([import("@/lib/tensor-bots"), import("@/lib/tensor-dashboards")]);
  if (!(await botsPreviewFor(userId)) || (await readDashboard(admin, userId)) === "classic") {
    await answerClassic(admin, from, { userId, chatId: (link.chat_id as string | null) ?? null, taskId: (link.task_id as string | null) ?? null }, text, { said, lost, ...carries }, async (name, run) => {
      const to = answering(name);
      let answer: string | null = null;
      try {
        answer = await run(to.live, reacting);
      } finally {
        await to.finish(answer, reacted);
      }
    });
    return;
  }

  const bots = await theirBots(admin, userId);
  const asked = addressed(text, bots);
  const bot = asked.bot ?? bots.find((one) => one.id === link.bot_id) ?? bots.find((one) => one.kind === "tensor") ?? bots[0] ?? null;
  if (!bot) {
    await send.sendText(channel, token, from, "There is no bot on your Tensor account to answer here yet.", message.id);
    return;
  }
  await admin
    .from("tensor_whatsapp_links")
    .update({ bot_id: bot.id, last_message_at: new Date().toISOString() })
    .eq("phone", from);

  const { answerOnChannel } = await import("@/lib/tensor-bot-channels");
  // Another bot than Tensor (they asked it with "@Name") answers under its name; Tensor needs none.
  const to = answering(bots.length > 1 && bot.kind !== "tensor" ? bot.name : null);
  let answer: string | null = null;
  try {
    answer = await answerOnChannel(admin, bot, withQuote(said, asked.rest || text), reacting, to.live, { lostReply: lost, ...carries });
  } finally {
    await to.finish(answer, reacted);
  }
}

/* ---------------------------------------------------------------------------
   Classic Tensor: a plain chat, or one of their projects
   --------------------------------------------------------------------------- */

type ClassicProject = { id: string; name: string };

async function classicProjects(admin: Admin, userId: string): Promise<ClassicProject[]> {
  const { data } = await admin
    .from("tensor_cloud_tasks")
    .select("id, project_name")
    .eq("user_id", userId)
    .not("project_name", "is", null)
    .not("status", "in", "(deleted,failed,spare)")
    .is("archived_at", null)
    .order("updated_at", { ascending: false })
    .limit(200);
  return ((data ?? []) as Array<{ id: string; project_name: string }>).map((row) => ({ id: row.id, name: row.project_name }));
}

/**
 * "@Shop what came in today" → the Shop project; "@Tensor ..." → back to their chat. Names with
 * spaces are matched as typed ("@Lekki Salon hi"), the longest first. A name that is none of theirs
 * is left in the text.
 */
export function addressedClassic(text: string, projects: ClassicProject[]): { to: ClassicProject | "tensor" | null; rest: string } {
  if (!text.startsWith("@")) return { to: null, rest: text };
  const after = text.slice(1);
  const lower = after.toLowerCase();
  const rest = (length: number) => after.slice(length).replace(/^[\s,:]+/, "").trim();
  const ends = (length: number) => length === after.length || /[\s,:]/.test(after[length]!);
  if (lower.startsWith("tensor") && ends("tensor".length)) return { to: "tensor", rest: rest("tensor".length) };
  for (const project of [...projects].sort((a, b) => b.name.length - a.name.length)) {
    const name = project.name.toLowerCase();
    if (name && lower.startsWith(name) && ends(name.length)) return { to: project, rest: rest(name.length) };
  }
  return { to: null, rest: text };
}

/** The chat they talk to Tensor in from WhatsApp: the one kept, or a new one called WhatsApp. */
async function classicChat(admin: Admin, userId: string, chatId: string | null): Promise<string | null> {
  if (chatId) {
    const { data } = await admin.from("tensor_chats").select("id").eq("id", chatId).eq("user_id", userId).is("archived_at", null).maybeSingle();
    if (data) return chatId;
  }
  const { createPlainChat } = await import("@/lib/tensor-chats");
  const made = await createPlainChat(admin, userId, "WhatsApp").catch((error) => {
    console.error("[Tensor WhatsApp] Making a WhatsApp chat failed", error instanceof Error ? error.message : error);
    return null;
  });
  return made?.id ?? null;
}

/** A project's chat that WhatsApp talks in: its business's chat when it is one, else its latest. */
async function projectChatFor(admin: Admin, taskId: string): Promise<string | null> {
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
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as { id: string } | null)?.id ?? null;
}

const FROM_WHATSAPP =
  "[Tensor's note, not written by them: this came from them on WhatsApp, and your answer goes back there: write it as a WhatsApp text (short, plain text, no tables or headings, links written out in full). Do not mention this note.]";

/** Where an answer goes as it is written (lib/tensor-bot-channels.ts). */
type Live = NonNullable<Parameters<typeof import("@/lib/tensor-bot-channels").answerOnChannel>[4]>;

/** A classic account's message on Tensor's number: answered in their chat or in a project's, and kept there. */
async function answerClassic(
  admin: Admin,
  from: string,
  link: { userId: string; chatId: string | null; taskId: string | null },
  text: string,
  /** The message they replied to, or that it could not be read; and what they sent with their words. */
  sentWith: { said: string | null; lost: boolean; files: SentFile[]; missed: number; onFile: (of: string, file: ReadyFile) => void },
  /** Sends what `run` answers, under a name when it needs one: as it is written, when it can be. */
  reply: (name: string | null, run: (live: Live, onReaction: (emoji: string) => void) => Promise<string | null>) => Promise<void>,
): Promise<void> {
  const projects = await classicProjects(admin, link.userId);
  const asked = addressedClassic(text, projects);
  // "@Shop" alone switches to Shop and says hello there.
  const words = withQuote(sentWith.said, asked.rest || (asked.to && !sentWith.files.length ? "Hi!" : asked.to ? "" : text));
  const project =
    asked.to === "tensor" ? null : asked.to ?? (link.taskId ? projects.find((one) => one.id === link.taskId) ?? null : null);

  if (project) {
    const cloudChatId = await projectChatFor(admin, project.id);
    if (cloudChatId) {
      await admin.from("tensor_whatsapp_links").update({ task_id: project.id, last_message_at: new Date().toISOString() }).eq("phone", from);
      return reply(project.name, async (live) => {
        // Off working in the project: not typing.
        live.pause();
        const [{ runInProjectChat }, { uploadPath }, { missedNote }] = await Promise.all([import("@/lib/tensor-schedules"), import("@/lib/tensor-business-owner"), import("@/lib/tensor-whatsapp-sent")]);
        const now = new Date();
        const files = sentWith.files.map((file, index) => ({ ...file, path: uploadPath({ ...file, index }, now) }));
        const notes = [
          replyNote(words, sentWith.lost),
          files.length ? `They sent ${files.length === 1 ? "a file" : `${files.length} files`} with this, now in this project: ${files.map((file) => file.path.replace("/data/repo/", "")).join(", ")}. Look at ${files.length === 1 ? "it" : "them"} and use ${files.length === 1 ? "it" : "them"} for what they ask; if they only sent ${files.length === 1 ? "it" : "them"}, say what you can do with ${files.length === 1 ? "it" : "them"}.` : "",
          missedNote(sentWith.missed),
        ].map((one) => one.trim()).filter(Boolean).join(" ");
        const { WHATSAPP_WORK } = await import("@/lib/tensor-project-work");
        const { gatherSteps } = await import("@/lib/tensor-work-steps");
        const steps = gatherSteps(async () => undefined);
        const result = await runInProjectChat(admin, {
          userId: link.userId,
          taskId: project.id,
          cloudChatId,
          prompt: [FROM_WHATSAPP, `[Tensor's note, not written by them:${WHATSAPP_WORK} Do not mention this note.]`, notes && `[Tensor's note, not written by them: ${notes} Do not mention this note.]`, words].filter(Boolean).join("\n\n"),
          files: files.map((file) => ({ path: file.path, bytes: file.bytes })),
          busyWaitMs: 3 * 60_000,
          notified: steps.hear,
        });
        if (!result.ok) {
          console.warn("[Tensor WhatsApp] Answering in a project failed", { task: project.id, error: result.error });
          live.failed(`${project.name} could not answer just now. Try again in a little while.`);
          return null;
        }
        const { toWhatsApp } = await import("@/lib/tensor-business-owner");
        await steps.end();
        const answer = toWhatsApp(result.message.content).slice(0, 3500);
        // What it opened or named for them goes there as files.
        if (!steps.shown().length && !namedIn(result.message.content).length) return answer;
        const made = await readyFromWork(admin, { user_id: link.userId, started_at: now.toISOString() }, project.id, result.message.content, steps.shown());
        for (const file of made.ready) sentWith.onFile(file.name, file);
        return made.missed.length ? `${answer}\n\n${notSent(made.missed)}` : answer;
      });
    }
    // A project nobody has talked to yet has no conversation to carry on: their chat answers instead.
    if (asked.to === project) return reply(null, async () => `${project.name} has no chat yet. Open it in Tensor once, then text it here.`);
  }

  const chatId = await classicChat(admin, link.userId, link.chatId);
  if (!chatId) return;
  await admin.from("tensor_whatsapp_links").update({ chat_id: chatId, task_id: null, last_message_at: new Date().toISOString() }).eq("phone", from);
  const { answerOnChannel } = await import("@/lib/tensor-bot-channels");
  await reply(projects.length && (asked.to === "tensor" || link.taskId) ? "Tensor" : null, (live, onReaction) =>
    answerOnChannel(admin, { user_id: link.userId, plain_chat_id: chatId }, words, onReaction, live, { lostReply: sentWith.lost, files: sentWith.files, missed: sentWith.missed, onFile: sentWith.onFile }),
  );
}

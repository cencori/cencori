import type { InboundMessage, WhatsAppChannel } from "@/lib/channels/whatsapp";
import { CHAT_FILE_MAX_BYTES, CHAT_FILES_MAX } from "@/lib/tensor-chat-files";

/*
 * What people send Tensor on its WhatsApp number besides words: voice notes, heard; pictures and
 * files, fetched to go with their message as ones attached in the apps do. WhatsApp delivers an
 * album, and a picture with words after it, as separate messages: they are waited for and answered
 * as one.
 */

/** The most pictures one message carries (the chat's own limit). */
const PICTURES_MAX = 4;
/** How long nothing more must come after a picture or a file, and the longest it is waited for. */
export const GATHER = { quietMs: 2_500, mostMs: 12_000, lookMs: 100 };

export type SentFile = { bytes: ArrayBuffer; mimeType: string; kind: "image" | "document"; caption: string | null; filename: string | null };
export type Sent = {
  /** Their words: typed, said, and written under pictures. */
  text: string;
  files: SentFile[];
  /** How many of what they sent could not be opened. */
  missed: number;
};

/** Each sender's messages being waited for (this server's). */
const gathering = new Map<string, { messages: InboundMessage[]; at: number }>();

/**
 * One sender's messages, as they are to be answered: each by itself, or all together when there is
 * a picture or a file among them. Empty when an earlier delivery is still waiting, and takes these.
 */
export async function gathered(from: string, messages: InboundMessage[]): Promise<InboundMessage[][]> {
  const open = gathering.get(from);
  if (open) {
    open.messages.push(...messages);
    open.at = Date.now();
    return [];
  }
  if (!messages.some((one) => one.media)) return messages.map((one) => [one]);
  const own = { messages: [...messages], at: Date.now() };
  gathering.set(from, own);
  const began = Date.now();
  try {
    while (Date.now() - own.at < GATHER.quietMs && Date.now() - began < GATHER.mostMs) await new Promise((done) => setTimeout(done, GATHER.lookMs));
  } finally {
    gathering.delete(from);
  }
  return [own.messages];
}

/** Whether Tensor can take this message at all: not a video, a sticker, a place or a contact. */
export const canOpen = (message: InboundMessage) => Boolean(message.text || message.audio || message.media);

/** What a message says when it is replied to later: its words, or what it was. */
export function saidIn(message: InboundMessage): string {
  if (message.text) return message.text;
  if (!message.media) return "";
  const what = message.media.kind === "image" ? "[Picture]" : `[File${message.media.filename ? `: ${message.media.filename}` : ""}]`;
  return message.media.caption ? `${what} ${message.media.caption}` : what;
}

/** Fetches and hears what they sent. What fails is counted, never thrown. */
export async function openSent(channel: WhatsAppChannel, token: string, userId: string, messages: InboundMessage[]): Promise<Sent> {
  const [{ downloadMedia }, { hear }] = await Promise.all([import("@/lib/channels/whatsapp"), import("@/lib/tensor-hearing")]);
  const taken = { image: 0, document: 0 };
  const opened = await Promise.all(
    messages.map(async (message): Promise<{ text?: string; file?: SentFile; missed?: true }> => {
      try {
        if (message.text) return { text: message.text };
        if (message.audio) {
          const media = await downloadMedia(channel, token, message.audio.id, message.audio.mimeType ?? "audio/ogg");
          const heard = await hear(userId, media.bytes, media.mimeType);
          if (heard.ok && heard.text) return { text: `[Voice note] ${heard.text}` };
          console.warn("[Tensor WhatsApp] A voice note was not heard", heard.ok ? "silent" : heard.code);
          return { missed: true };
        }
        const media = message.media;
        if (!media) return { missed: true };
        const caption = media.caption ?? undefined;
        taken[media.kind] += 1;
        if (taken[media.kind] > (media.kind === "image" ? PICTURES_MAX : CHAT_FILES_MAX)) return { text: caption, missed: true };
        try {
          const got = await downloadMedia(channel, token, media.id, media.mimeType ?? "application/octet-stream", CHAT_FILE_MAX_BYTES);
          return { text: caption, file: { bytes: got.bytes, mimeType: got.mimeType, kind: media.kind, caption: media.caption, filename: media.filename } };
        } catch (error) {
          console.error("[Tensor WhatsApp] A file could not be fetched", error instanceof Error ? error.message : error);
          return { text: caption, missed: true };
        }
      } catch (error) {
        console.error("[Tensor WhatsApp] A voice note could not be fetched", error instanceof Error ? error.message : error);
        return { missed: true };
      }
    }),
  );
  return {
    text: opened.map((one) => one.text).filter(Boolean).join("\n\n"),
    files: opened.flatMap((one) => (one.file ? [one.file] : [])),
    missed: opened.filter((one) => one.missed).length,
  };
}

const SEEN = /^image\/(png|jpe?g|gif|webp)$/;
/** A picture the chat looks at itself, as a data URL: a kind it reads, and no more than 5 MB. */
const LOOKED_AT_BYTES = 5 * 1024 * 1024;

/** What goes with their message in a chat: pictures to look at, and files kept with the conversation. */
export async function forChat(chatId: string, files: SentFile[]): Promise<{ images: string[]; files: { key: string; name: string }[]; missed: number }> {
  const seen = files.filter((file) => SEEN.test(file.mimeType) && file.bytes.byteLength <= LOOKED_AT_BYTES).slice(0, PICTURES_MAX);
  const rest = files.filter((file) => !seen.includes(file));
  const { keepChatFile } = await import("@/lib/tensor-chat-files");
  const kept = await Promise.all(
    rest.slice(0, CHAT_FILES_MAX).map((file) =>
      keepChatFile(chatId, { name: file.filename ?? (file.kind === "image" ? "picture" : "file"), type: file.mimeType, bytes: new Uint8Array(file.bytes) }).catch((error: unknown) => {
        console.error("[Tensor WhatsApp] A file could not be kept", error instanceof Error ? error.message : error);
        return null;
      }),
    ),
  );
  const files_ = kept.flatMap((file) => (file ? [{ key: file.key, name: file.name }] : []));
  return {
    images: seen.map((file) => `data:${file.mimeType};base64,${Buffer.from(file.bytes).toString("base64")}`),
    files: files_,
    missed: rest.length - files_.length,
  };
}

/** For the model: that some of what they sent did not open. */
export function missedNote(count: number): string {
  if (!count) return "";
  return `\n\n${count === 1 ? "One thing" : `${count} things`} they sent on WhatsApp with this message (a picture, a file or a voice note) could not be opened, so you have not seen or heard ${count === 1 ? "it" : "them"}: tell them so, and never guess what was in ${count === 1 ? "it" : "them"}. At most ${PICTURES_MAX} pictures and ${CHAT_FILES_MAX} files are taken at once, each up to ${CHAT_FILE_MAX_BYTES / 1024 / 1024} MB.`;
}

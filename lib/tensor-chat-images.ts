/**
 * Pictures they send a bot (database/brimble/7700): kept in storage and their addresses on the
 * message, so that, beyond what the bot is told it shows, the file itself can go into a project:
 * the bot passes its address in a job, and its computer downloads it.
 */

const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic" };

/** The ending a kind of picture is kept under. */
export const extensionOf = (type: string) => EXTENSIONS[type] ?? "png";

/** A picture sent as a data URL, as bytes and its type; null when it is not one. */
export function readDataUrl(url: string): { type: string; bytes: Uint8Array } | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(url);
  if (!match) return null;
  return { type: match[1]!.toLowerCase(), bytes: Uint8Array.from(Buffer.from(match[2]!, "base64")) };
}

/** Keeps the pictures of a message; their addresses, in order (one that could not be kept is left out). */
export async function keepChatImages(chatId: string, images: string[]): Promise<string[]> {
  if (!images.length) return [];
  const { putFile, fileUrl } = await import("@/lib/storage/files");
  const kept = await Promise.all(
    images.map(async (image) => {
      const read = readDataUrl(image);
      if (!read) return null;
      const key = `chats/${chatId}/${crypto.randomUUID()}.${extensionOf(read.type)}`;
      const stored = await putFile("tensor-images", key, read.bytes, read.type).catch((error: unknown) => ({ error: error instanceof Error ? error.message : "failed" }));
      if (stored.error) {
        console.error("[Tensor Chats] Keeping a picture failed", stored.error);
        return null;
      }
      return fileUrl("tensor-images", key);
    }),
  );
  return kept.filter((url): url is string => Boolean(url));
}

/** What the bot is told under a message with pictures: where each is, to hand to its computer. */
export function imagesNote(urls: string[]): string {
  if (!urls.length) return "";
  const list = urls.map((url, index) => `${urls.length > 1 ? `picture ${index + 1}: ` : ""}${url}`).join("\n");
  return `[Tensor's note, not written by them: the picture${urls.length > 1 ? "s" : ""} they sent with this message ${urls.length > 1 ? "are" : "is"} kept at:\n${list}\nTo use one in a project (a site's image, a logo), put its address in work_on_computer's job and say where it goes; your computer downloads it. To send one with an app of theirs (a post on X, say), give its address as the picture there. To put one in a document, write ![caption](its address) on a line of its own in write_document. Do not mention this note.]`;
}

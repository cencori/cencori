import { createHash, randomUUID } from "node:crypto";
import { extensionOf, readDataUrl } from "@/lib/tensor-chat-images";

/**
 * Pictures made ready in the composer (app/api/tensor/pictures): kept and looked at the moment
 * they are attached, with what each shows kept beside it. A message then only names them, so it
 * goes at once, and a picture that cannot be looked at says so in the box, before it is sent,
 * never to the model.
 */

export type SeenPicture = { key: string; url: string; shows: string };

/** The most pictures one message carries. */
const PICTURES_MAX = 4;

/** Where a person's pictures are kept: a key under it is one of theirs. The address is public, so it does not carry their id. */
export const folderOf = (userId: string) => `seen/${createHash("sha256").update(`tensor-pictures:${userId}`).digest("hex").slice(0, 32)}/`;

/** Keeps a picture (a data URL). Throws if it cannot be stored. */
export async function keepPicture(userId: string, image: string): Promise<{ key: string; url: string }> {
  const { putFile, fileUrl } = await import("@/lib/storage/files");
  const read = readDataUrl(image);
  if (!read) throw new Error("not a picture");
  const key = `${folderOf(userId)}${randomUUID()}.${extensionOf(read.type)}`;
  const stored = await putFile("tensor-images", key, read.bytes, read.type);
  if (stored.error) throw new Error(stored.error);
  return { key, url: fileUrl("tensor-images", key) };
}

/** Keeps what a picture shows beside it. Throws if it cannot be stored. */
export async function keepWhatItShows(key: string, shows: string): Promise<void> {
  const { putFile } = await import("@/lib/storage/files");
  const stored = await putFile("tensor-images", `${key}.txt`, new TextEncoder().encode(shows), "text/plain; charset=utf-8");
  if (stored.error) throw new Error(stored.error);
}

/** The keys a message names, as sent: only this person's own, each once. */
export function pictureKeys(userId: string, given: unknown): string[] {
  if (!Array.isArray(given)) return [];
  const own = new RegExp(`^${folderOf(userId)}[0-9a-f-]{36}\\.[a-z]{3,4}$`);
  const keys = given.map((one) => (one && typeof one === "object" ? (one as { key?: unknown }).key : null));
  return [...new Set(keys.filter((key): key is string => typeof key === "string" && own.test(key)))].slice(0, PICTURES_MAX);
}

/** The pictures a message names, with what each shows. Null when one of them is not there. */
export async function readSeenPictures(userId: string, given: unknown[]): Promise<SeenPicture[] | null> {
  const { getFile, fileUrl } = await import("@/lib/storage/files");
  const keys = pictureKeys(userId, given);
  if (keys.length !== given.length) return null;
  const pictures = await Promise.all(
    keys.map(async (key) => {
      const shows = await getFile("tensor-images", `${key}.txt`).then((file) => file?.text()).catch(() => null);
      return shows ? { key, url: fileUrl("tensor-images", key), shows } : null;
    }),
  );
  return pictures.every((one) => one !== null) ? pictures : null;
}

/** The key a picture is kept under, from its address; null when it is not one of Tensor's. */
export function pictureKeyOf(url: string): string | null {
  const at = url.indexOf("/tensor-images/");
  if (at < 0) return null;
  try {
    const key = decodeURIComponent(url.slice(at + "/tensor-images/".length));
    return /^(seen|chats)\/[\w-]+\/[\w-]+\.[a-z]{3,4}$/.test(key) ? key : null;
  } catch {
    return null;
  }
}

/** What pictures sent before show, by their addresses; one that was never described is left out. */
export async function readWhatTheyShow(urls: string[]): Promise<{ url: string; shows: string }[]> {
  const { getFile } = await import("@/lib/storage/files");
  const read = await Promise.all(
    urls.map(async (url) => {
      const key = pictureKeyOf(url);
      const shows = key ? await getFile("tensor-images", `${key}.txt`).then((file) => file?.text()).catch(() => null) : null;
      return shows ? { url, shows: shows.slice(0, 1500) } : null;
    }),
  );
  return read.filter((one) => one !== null);
}

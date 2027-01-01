/**
 * Pictures people and Tensor put in a document. Each is kept privately, under its owner, and named in
 * the document's Markdown: `![Its caption](image:<id>-1600x900-50)`, with its own size in pixels and,
 * if it was given one, its width as a share of the page's words (50%). So its place on a page is
 * known without opening it. Only these are ever shown or put in a download: an address elsewhere
 * stays words (lib/tensor-research-export.ts). The web app reads the same names (app/lib/document/images.ts).
 */
import { DocumentError } from "@/lib/tensor-documents";
import { fileUrl, getFile, putFile } from "@/lib/storage/files";
import { readImageName, type DocumentImage, type DocumentImages } from "@/lib/tensor-document-image-names";
import { pictureType } from "@/lib/tensor-document-word";
import { folderOf } from "@/lib/tensor-seen-pictures";

const BUCKET = "tensor-document-images" as const;
/** The most one may be as it is sent. */
export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
/** The longest side kept: sharp on paper across a whole page. */
const MAX_SIDE = 2_000;
/** An opaque picture over this is kept as JPEG. */
const PNG_KEPT = 1_500_000;
/** The most of them one download holds. */
const MAX_IN_FILE = 60;

const keyOf = (userId: string, id: string) => `${userId}/${id}`;

/** Keeps a picture for the documents of one person, upright and without what its camera said of it. Gives its name. */
export async function keepImage(userId: string, bytes: Uint8Array): Promise<string> {
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new DocumentError("That picture is too large: 12 MB at most.", 413);
  if (!pictureType(bytes)) throw new DocumentError("That kind of picture cannot be added. Use a PNG, JPEG, GIF or WebP.", 415);
  let made: { data: Buffer; info: { width: number; height: number } };
  let type = "image/png";
  try {
    const { default: sharp } = await import("sharp");
    const image = sharp(bytes, { limitInputPixels: 80_000_000 }).rotate().resize({ fit: "inside", height: MAX_SIDE, width: MAX_SIDE, withoutEnlargement: true });
    const isPhoto = pictureType(bytes) === "image/jpeg";
    const isSeenThrough = !isPhoto && !(await sharp(bytes, { limitInputPixels: 80_000_000 }).stats()).isOpaque;
    const asJpeg = () => image.clone().flatten({ background: "#fff" }).jpeg({ quality: 88 }).toBuffer({ resolveWithObject: true });
    made = isPhoto ? await asJpeg() : await image.clone().png().toBuffer({ resolveWithObject: true });
    if (!isPhoto && !isSeenThrough && made.data.byteLength > PNG_KEPT) made = await asJpeg();
    type = pictureType(made.data) ?? type;
  } catch (error) {
    console.error("[Tensor Documents] Reading a picture failed", error instanceof Error ? error.message : error);
    throw new DocumentError("That picture could not be read. Try another copy of it.", 415);
  }
  const id = crypto.randomUUID().replaceAll("-", "");
  const kept = await putFile(BUCKET, keyOf(userId, id), new Uint8Array(made.data), type);
  if (kept.error) throw new DocumentError("The picture could not be kept just now. Try again in a moment.", 503);
  return `image:${id}-${made.info.width}x${made.info.height}`;
}

/** One of their pictures by its name, or null when there is none. */
export async function readImage(userId: string, name: string): Promise<DocumentImage | null> {
  const image = readImageName(name);
  if (!image) return null;
  const kept = await getFile(BUCKET, keyOf(userId, image.id));
  if (!kept?.ok) return null;
  const bytes = new Uint8Array(await kept.arrayBuffer());
  const type = pictureType(bytes);
  return type ? { bytes, type } : null;
}

/** Every picture a document names, for a download of it. */
export async function imagesIn(userId: string, body: string): Promise<DocumentImages> {
  const names = [...new Set(body.match(/image:[0-9a-f]{32}-\d+x\d+(?:-\d+)?/g) ?? [])].slice(0, MAX_IN_FILE);
  const out: DocumentImages = new Map();
  for (let at = 0; at < names.length; at += 6) {
    const some = names.slice(at, at + 6);
    const found = await Promise.all(some.map((name) => readImage(userId, name)));
    found.forEach((image, n) => image && out.set(some[n]!, image));
  }
  return out;
}

const WRITTEN = /!\[((?:\\.|[^\]\\\n]){0,500})\]\( {0,3}<?(https?:\/\/[^\s)>]{1,2000})>?(?: {1,3}"[^"\n]{0,300}")? {0,3}\)/g;

/**
 * The document with the pictures they sent, or of this conversation, that Tensor put in it by their address kept as
 * its own. Nothing else is fetched: any other address stays as it was written, and is counted if it is not in `was`, the document before.
 */
export async function withSentImages(userId: string, chatId: string, body: string, was = ""): Promise<{ body: string; missed: number }> {
  const addresses = [...new Set([...body.matchAll(WRITTEN)].map((one) => one[2]!))].slice(0, MAX_IN_FILE);
  if (!addresses.length) return { body, missed: 0 };
  const names = new Map<string, string>();
  for (const address of addresses) {
    for (const [bucket, place] of [["tensor-images", folderOf(userId)], ["tensor-images", `chats/${chatId}/`], ["tensor-files", `chats/${chatId}/`]] as const) {
      const folder = fileUrl(bucket, place);
      const rest = address.startsWith(folder) ? decodeURIComponent(address.slice(folder.length)) : "";
      if (!/^[\w.-]+(?:\/[\w.-]+)?$/.test(rest) || rest.includes("..")) continue;
      const sent = await getFile(bucket, `${place}${rest}`).catch(() => null);
      if (!sent?.ok) continue;
      const name = await keepImage(userId, new Uint8Array(await sent.arrayBuffer())).catch(() => null);
      if (name) names.set(address, name);
    }
  }
  return { body: body.replace(WRITTEN, (all, caption: string, address: string) => (names.has(address) ? `![${caption}](${names.get(address)})` : all)), missed: addresses.filter((address) => !names.has(address) && !was.includes(address)).length };
}

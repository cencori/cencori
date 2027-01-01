/** The names a document gives the pictures put in it (lib/tensor-document-images.ts keeps them), and how large each is drawn. */
const NAME = /^image:([0-9a-f]{32})-([1-9]\d{0,4})x([1-9]\d{0,4})(?:-([1-9]\d?|100))?$/;
/** The tallest one is drawn, in CSS pixels: the words of an A4 page, with room for its caption. */
const TALLEST = 860;

export type DocumentImage = { bytes: Uint8Array; type: string };
export type DocumentImages = Map<string, DocumentImage>;

export function readImageName(name: string): { id: string; width: number; height: number; share?: number } | null {
  const [, id, width, height, share] = NAME.exec(name) ?? [];
  return id ? { height: Number(height), id, width: Number(width), ...(share ? { share: Number(share) } : {}) } : null;
}

/** How large one is drawn where the words are `room` wide, and a page's `high` tall, in CSS pixels. */
export function shownSize(name: string, room: number, high = Infinity): { width: number; height: number } | null {
  const image = readImageName(name);
  if (!image) return null;
  const wide = Math.min(room, image.share ? (room * image.share) / 100 : image.width);
  const by = Math.min(wide / image.width, Math.min(TALLEST, high - 50) / image.height);
  return { height: Math.max(1, Math.round(image.height * by)), width: Math.max(1, Math.round(image.width * by)) };
}

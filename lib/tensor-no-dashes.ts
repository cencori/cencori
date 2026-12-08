/*
 * Tensor writes no em dashes (nor en dashes used as one): they are asked not to, and what still
 * comes out with one is mended here, before anyone sees it or it is kept. Code is left as it is.
 */

const DASH = /[ \t]*[—–][ \t]*/g;

/** A finished text without em dashes: " — " becomes ", ", outside code. */
export function noDashes(text: string): string {
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((piece, index) => (index % 2 === 1 ? piece : tidy(piece.replace(DASH, (match, offset: number, whole: string) => (atLineStart(whole, offset) ? "- " : ", ")))))
    .join("");
}

/** One piece of an answer as it streams: mended the same way, unless it falls inside code. */
export function noDashesStreaming(piece: string, before: string): string {
  const fences = (before.match(/```/g) ?? []).length;
  if (fences % 2 === 1 || piece.includes("`")) return piece;
  return piece.replace(DASH, (match, offset: number) => (offset === 0 && /(^|\n)$/.test(before) ? "- " : ", "));
}

function atLineStart(whole: string, offset: number): boolean {
  return offset === 0 || whole[offset - 1] === "\n";
}

/** What mending can leave: a space before a comma, a comma doubled or before a full stop. */
function tidy(text: string): string {
  return text.replace(/ +,/g, ",").replace(/,\s*,/g, ",").replace(/,(\s*[.!?])/g, "$1").replace(/, {2,}/g, ", ");
}

// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/**
 * A number format with its words in quotes, as Excel keeps it: ₦#,##0 typed into Excel is saved as
 * "₦"#,##0. Left bare, the reader here refuses it, and Excel may call a file with KSh#,##0 in it
 * damaged.
 */
const WORDS = /"[^"]*"|\[[^\]]*\]|[\\_*][\s\S]|AM\/PM|A\/P|General|E[+-]|[A-Za-z\u0080-\uffff]+/gi
/** What letters may stand bare: a date's own, and signs every reader takes. */
const BARE = /^(?:[ymdhs]+|b+|e+|g+|€|\s+)$/i
const isGiven = (part: string): boolean =>
  /^["[\\_*]/.test(part) || /^(?:AM\/PM|A\/P|General|E[+-])$/i.test(part)

export const quotedFormat = (code: string): string =>
  code.replace(WORDS, (part) => (isGiven(part) || BARE.test(part) ? part : `"${part}"`))

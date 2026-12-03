/** Longest summary posted in the chat; the whole report opens beside it. */
const MAX_SUMMARY_CHARS = 1_500;

/**
 * What a research report says in the chat: its bottom line, while the whole report opens beside
 * the conversation from the card under it. The method (research-guide.md in the Tensor repo) puts
 * a "Bottom line" first; a report without one gives its opening paragraphs, before its first
 * section. Either way it ends at a paragraph, never mid-sentence, and never runs long.
 */
export function reportSummary(report: string): string {
  const lines = report.replace(/\r\n/g, "\n").split("\n");
  const heading = (line: string) => /^#{1,6}\s/.test(line);
  // The brief's bottom line, or the academic version's abstract.
  const bottomLine = (line: string) => /^(#{1,6}\s+|\*\*)\s*(bottom line|abstract)\b/i.test(line.trim());

  let body: string[];
  const start = lines.findIndex(bottomLine);
  if (start !== -1) {
    const first = lines[start].trim();
    // "**Bottom line:** the answer…" keeps its words; a heading is dropped for the card's own.
    const inline = first.startsWith("**") ? first.replace(/^\*\*\s*(bottom line|abstract)\s*:?\s*\*\*\s*:?\s*/i, "") : "";
    const rest = lines.slice(start + 1);
    const end = rest.findIndex(heading);
    body = [inline, ...(end === -1 ? rest : rest.slice(0, end))];
  } else {
    // No bottom line: the opening, after the title, up to the first section.
    const from = heading(lines[0] ?? "") ? 1 : 0;
    const rest = lines.slice(from);
    const end = rest.findIndex(heading);
    body = end === -1 ? rest : rest.slice(0, end);
  }

  const paragraphs = body.join("\n").split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter(Boolean);
  const kept: string[] = [];
  let length = 0;
  for (const paragraph of paragraphs) {
    if (kept.length > 0 && length + paragraph.length > MAX_SUMMARY_CHARS) break;
    kept.push(paragraph);
    length += paragraph.length;
  }
  const summary = kept.join("\n\n");
  if (!summary) return "The research is done. The full report is below.";
  return summary.length > MAX_SUMMARY_CHARS ? `${summary.slice(0, MAX_SUMMARY_CHARS).replace(/\s+\S*$/, "")}…` : summary;
}

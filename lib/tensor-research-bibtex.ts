/** BibTeX to RIS, for a research run's references (lib/tensor-research-export.ts). */

const RIS_TYPES: Record<string, string> = {
  article: "JOUR",
  book: "BOOK",
  inbook: "CHAP",
  incollection: "CHAP",
  inproceedings: "CPAPER",
  conference: "CPAPER",
  proceedings: "CONF",
  phdthesis: "THES",
  mastersthesis: "THES",
  techreport: "RPRT",
  report: "RPRT",
  online: "ELEC",
  misc: "GEN",
};

/** One BibTeX field's value, without its braces or quotes and with LaTeX accents left as they are. */
function fieldValue(raw: string): string {
  let value = raw.trim().replace(/,$/, "").trim();
  if ((value.startsWith("{") && value.endsWith("}")) || (value.startsWith('"') && value.endsWith('"'))) value = value.slice(1, -1);
  return value.replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
}

/** The entries of a BibTeX file: type and fields, read with braces balanced. */
export function parseBibtex(bib: string): { type: string; fields: Record<string, string> }[] {
  const entries: { type: string; fields: Record<string, string> }[] = [];
  const start = /@(\w+)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = start.exec(bib))) {
    const type = match[1].toLowerCase();
    if (type === "comment" || type === "preamble" || type === "string") continue;
    let depth = 1;
    let index = start.lastIndex;
    while (index < bib.length && depth > 0) {
      if (bib[index] === "{") depth += 1;
      else if (bib[index] === "}") depth -= 1;
      index += 1;
    }
    const body = bib.slice(start.lastIndex, index - 1);
    start.lastIndex = index;
    const comma = body.indexOf(",");
    const rest = comma === -1 ? "" : body.slice(comma + 1);
    const fields: Record<string, string> = {};
    // name = {value} | "value" | bare, split at top-level commas.
    let depthField = 0;
    let quoted = false;
    let piece = "";
    const pieces: string[] = [];
    for (const char of rest) {
      if (char === '"' && depthField === 0) quoted = !quoted;
      if (!quoted && char === "{") depthField += 1;
      if (!quoted && char === "}") depthField -= 1;
      if (char === "," && depthField === 0 && !quoted) {
        pieces.push(piece);
        piece = "";
      } else piece += char;
    }
    pieces.push(piece);
    for (const part of pieces) {
      const equals = part.indexOf("=");
      if (equals === -1) continue;
      const name = part.slice(0, equals).trim().toLowerCase();
      if (name) fields[name] = fieldValue(part.slice(equals + 1));
    }
    entries.push({ type, fields });
  }
  return entries;
}

/** The references as RIS, which Zotero, Mendeley and EndNote import. */
export function bibtexToRis(bib: string): string {
  const lines: string[] = [];
  for (const { type, fields } of parseBibtex(bib)) {
    const tag = (name: string, value: string | undefined) => {
      if (value) lines.push(`${name}  - ${value}`);
    };
    tag("TY", RIS_TYPES[type] ?? "GEN");
    for (const author of (fields.author ?? "").split(/\s+and\s+/i)) tag("AU", author.trim());
    for (const editor of (fields.editor ?? "").split(/\s+and\s+/i)) tag("ED", editor.trim());
    tag("TI", fields.title);
    tag(type === "article" ? "JO" : "T2", fields.journal ?? fields.journaltitle ?? fields.booktitle);
    tag("PY", fields.year ?? fields.date?.slice(0, 4));
    tag("VL", fields.volume);
    tag("IS", fields.number ?? fields.issue);
    const [first, last] = (fields.pages ?? "").split(/-+|–/);
    tag("SP", first?.trim());
    tag("EP", last?.trim());
    tag("PB", fields.publisher ?? fields.institution ?? fields.school);
    tag("DO", fields.doi);
    tag("UR", fields.url ?? (fields.doi ? `https://doi.org/${fields.doi}` : undefined));
    tag("SN", fields.issn ?? fields.isbn);
    tag("AB", fields.abstract);
    lines.push("ER  - ", "");
  }
  return lines.join("\r\n");
}

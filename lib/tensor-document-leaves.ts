/**
 * A document as the row of paragraphs and tables it is, one after the other, whichever way it is
 * written: what a Word file is made of, and what its Markdown comes to. Between the two it can be
 * told which paragraph is which (lib/tensor-document-word.ts).
 */
import type { BlockContent, List, ListItem, PhrasingContent, Root, RootContent, TableCell } from "mdast";
import { gfmToMarkdown } from "mdast-util-gfm";
import { toMarkdown } from "mdast-util-to-markdown";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

/** Words that look alike. A line break is "\n". `keep` is something only shown by its name, like a picture. */
export type Span = { text: string; bold?: boolean; italic?: boolean; strike?: boolean; code?: boolean; link?: string; keep?: string };
export type LeafKind = "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "p" | "ul" | "ol" | "quote" | "code" | "rule" | "table";
export type Leaf = {
  kind: LeafKind;
  /** How deep in lists it is, from 0. */
  depth: number;
  spans: Span[];
  /** A table's cells, row by row. */
  rows?: Span[][][];
  /** Its number, or whether another list starts with it: how it is written, never what it is. */
  number?: number;
  starts?: boolean;
};

const MARKS = ["bold", "italic", "strike", "code", "link", "keep"] as const;
export const alike = (a: Span, b: Span) => MARKS.every((mark) => (a[mark] || undefined) === (b[mark] || undefined));

/** Neighbours that look alike made one, and no space at the ends of a line: Markdown has none there. */
export function joined(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const span of spans) {
    if (!span.text) continue;
    const last = out.at(-1);
    if (last && !span.keep && alike(last, span)) out[out.length - 1] = { ...last, text: last.text + span.text };
    else out.push({ ...span });
  }
  return out;
}

export const textOf = (spans: Span[]) => spans.map((span) => span.text).join("");

/** What makes two of them the same: their words and looks, not the spaces between. */
export function keyOf(leaf: Leaf): string {
  const said = (spans: Span[]) =>
    joined(
      spans.flatMap((span): Span[] => {
        if (span.keep) return [span];
        // A space is no bolder than another.
        const [, before = "", words = "", after = ""] = /^(\s*)([^]*?)(\s*)$/.exec(span.text.replace(/[^\S\n]+/g, " "))!;
        return [{ text: before }, { ...span, text: words }, { text: after }];
      }),
    )
      .map((span) => (/^\s*$/.test(span.text) ? span.text : `${span.bold ? "b" : ""}${span.italic ? "i" : ""}${span.strike ? "s" : ""}${span.code ? "c" : ""}${span.link ? `(${span.link})` : ""}${span.keep ? `{${span.keep}}` : `|${span.text}`}`))
      .join("¦")
      .trim();
  return `${leaf.kind}:${leaf.kind === "ul" || leaf.kind === "ol" ? leaf.depth : ""}:${leaf.rows ? leaf.rows.map((row) => row.map(said).join("‖")).join("⏎") : said(leaf.spans)}`;
}

/* From Markdown ------------------------------------------------------------ */

const plain = (node: { type: string }): string => ("value" in node ? String(node.value) : "children" in node ? (node.children as { type: string }[]).map(plain).join("") : "");
export const isLink = (url: string) => /^(https?:\/\/|mailto:)/i.test(url);

function spansOf(nodes: PhrasingContent[], links: Map<string, string>, marks: Partial<Span> = {}): Span[] {
  return nodes.flatMap((node): Span[] => {
    switch (node.type) {
      case "text":
        return [{ ...marks, text: node.value.replace(/[ \t]*\r?\n[ \t]*/g, "\n") }];
      case "break":
        return [{ text: "\n" }];
      case "strong":
        return spansOf(node.children, links, { ...marks, bold: true });
      case "emphasis":
        return spansOf(node.children, links, { ...marks, italic: true });
      case "delete":
        return spansOf(node.children, links, { ...marks, strike: true });
      case "inlineCode":
        return [{ ...marks, code: true, text: node.value }];
      case "link":
      case "linkReference": {
        const url = node.type === "link" ? node.url : (links.get(node.identifier) ?? "");
        return spansOf(node.children, links, isLink(url) ? { ...marks, link: url } : marks);
      }
      case "image":
        return [{ text: node.alt || "Picture", ...(/^(word|image):/.test(node.url) ? { keep: node.url } : {}) }];
      case "html":
        return /^<br\s*\/?>$/i.test(node.value) ? [{ text: "\n" }] : [];
      default:
        return [{ ...marks, text: plain(node) }];
    }
  });
}

/** A picture by itself has its caption under it. */
function captioned(nodes: PhrasingContent[], spans: Span[]): Span[] {
  const [one, ...others] = nodes;
  return one?.type === "image" && !others.length && one.alt && one.url.startsWith("image:") ? [...spans, { text: "\n" }, { italic: true, text: one.alt }] : spans;
}

const reader = unified().use(remarkParse).use(remarkGfm).freeze();

/** The rows of a table read at once: each cell takes longer than the one before it, and thousands together took minutes. */
const ROWS_AT_ONCE = 25;
function readTable(block: string): RootContent[] {
  const lines = block.split("\n");
  if (lines.length < ROWS_AT_ONCE + 2 || !lines.every((line) => line.startsWith("|"))) return (reader.parse(block) as Root).children;
  const [head, rule, ...rows] = lines;
  const parts = Array.from({ length: Math.ceil(rows.length / ROWS_AT_ONCE) }, (_, n) => (reader.parse([head, rule, ...rows.slice(n * ROWS_AT_ONCE, (n + 1) * ROWS_AT_ONCE)].join("\n")) as Root).children);
  const tables = parts.flatMap((part) => (part.length === 1 && part[0]!.type === "table" ? [part[0]] : []));
  if (tables.length !== parts.length) return (reader.parse(block) as Root).children;
  return [{ ...tables[0]!, children: tables.flatMap((table, n) => (n ? table.children.slice(1) : table.children)) }];
}

/** Each table is read by itself, for the same reason. */
function read(markdown: string): RootContent[] {
  // Where a blank line may be inside something (code, HTML), it is read whole.
  if (!/(^|\n\n)\|/.test(markdown) || /(^|\n)\s*(```|~~~)|<(pre|script|style|textarea|!)/i.test(markdown)) return (reader.parse(markdown) as Root).children;
  const pieces: string[] = [];
  let isTable = false;
  for (const block of markdown.split(/\n{2,}(?=\S)/)) {
    const isNow = block.startsWith("|");
    if (pieces.length && !isNow && !isTable) pieces[pieces.length - 1] += `\n\n${block}`;
    else pieces.push(block);
    isTable = isNow;
  }
  return pieces.flatMap((piece) => (piece.startsWith("|") ? readTable(piece) : (reader.parse(piece) as Root).children));
}

/** The paragraphs and tables a document's Markdown comes to, empty ones left out. */
export function leavesOf(markdown: string): Leaf[] {
  const children = read(markdown.replace(/\r\n?/g, "\n"));
  const links = new Map(children.flatMap((node) => (node.type === "definition" ? [[node.identifier, node.url] as const] : [])));
  const out: Leaf[] = [];
  const add = (kind: LeafKind, depth: number, spans: Span[], more: Partial<Leaf> = {}) => {
    const clean = joined(spans);
    if (textOf(clean).trim() || kind === "rule") out.push({ depth, kind, spans: clean, ...more });
  };
  const walk = (nodes: (RootContent | BlockContent)[], depth: number, quote: boolean) => {
    for (const node of nodes) {
      switch (node.type) {
        case "heading":
          add(`h${node.depth}`, 0, spansOf(node.children, links));
          break;
        case "paragraph":
          add(quote ? "quote" : "p", depth, captioned(node.children, spansOf(node.children, links)));
          break;
        case "blockquote":
          walk(node.children as BlockContent[], depth, true);
          break;
        case "list":
          node.children.forEach((item, at) => {
            const [first, ...rest] = item.children;
            const isSaid = first?.type === "paragraph";
            const tick = typeof item.checked === "boolean" ? [{ text: item.checked ? "☑ " : "☐ " }] : [];
            if (isSaid) add(node.ordered ? "ol" : "ul", depth, [...tick, ...spansOf(first.children, links)], { starts: at === 0, ...(node.ordered ? { number: (node.start ?? 1) + at } : {}) });
            walk((isSaid ? rest : item.children) as BlockContent[], depth + 1, quote);
          });
          break;
        case "code":
          add("code", depth, [{ text: node.value }]);
          break;
        case "thematicBreak":
          add("rule", 0, []);
          break;
        case "table": {
          const width = Math.max(1, ...node.children.map((row) => row.children.length));
          out.push({ depth: 0, kind: "table", rows: node.children.map((row) => Array.from({ length: width }, (_, at) => joined(spansOf(row.children[at]?.children ?? [], links)))), spans: [] });
          break;
        }
        default:
          break;
      }
    }
  };
  walk(children, 0, false);
  return out;
}

/* To Markdown -------------------------------------------------------------- */

const MADE = { bold: "strong", italic: "emphasis", strike: "delete" } as const;

/** Spans as Markdown's words, neighbours under one mark together. Spaces just inside a mark go outside it, or it would not take. */
function phrases(spans: Span[], inCell: boolean, done: readonly string[] = []): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  for (let at = 0; at < spans.length; ) {
    const span = spans[at]!;
    const reach = (mark: "link" | "bold" | "italic" | "strike") => {
      let end = at;
      while (end < spans.length && spans[end]![mark] && spans[end]![mark] === span[mark]) end += 1;
      return end;
    };
    const widest = (["link", "bold", "italic", "strike"] as const)
      .filter((mark) => !done.includes(mark) && span[mark])
      .map((mark) => ({ end: reach(mark), mark }))
      .sort((a, b) => b.end - a.end)[0];
    if (!widest) {
      if (span.keep) out.push({ type: "image", url: span.keep, alt: span.text });
      else
        span.text.split("\n").forEach((line, n) => {
          if (n) out.push(inCell ? { type: "html", value: "<br>" } : { type: "break" });
          if (line) out.push(span.code ? { type: "inlineCode", value: line } : { type: "text", value: line });
        });
      at += 1;
      continue;
    }
    const within = spans.slice(at, widest.end).map((one) => ({ ...one }));
    at = widest.end;
    const before = /^\s*/.exec(textOf(within))![0];
    if (before.length === textOf(within).length) {
      out.push(...phrases([{ text: before }], inCell, done));
      continue;
    }
    const after = /\s*$/.exec(textOf(within))![0];
    const cut = (length: number, from: "start" | "end") => {
      for (let left = length; left > 0; ) {
        const one = from === "start" ? within[0]! : within.at(-1)!;
        const take = Math.min(left, one.text.length);
        one.text = from === "start" ? one.text.slice(take) : one.text.slice(0, one.text.length - take);
        left -= take;
        if (!one.text) within.splice(from === "start" ? 0 : -1, 1);
      }
    };
    cut(before.length, "start");
    cut(after.length, "end");
    if (before) out.push(...phrases([{ text: before }], inCell));
    const children = phrases(within, inCell, [...done, widest.mark]);
    out.push(widest.mark === "link" ? { type: "link", url: span.link!, children: children as never } : ({ type: MADE[widest.mark], children } as PhrasingContent));
    if (after) out.push(...phrases([{ text: after }], inCell));
  }
  return out;
}

const evened = (spans: Span[]) => joined(spans.map((span) => ({ ...span, text: span.text.replace(/[^\S\n]+/g, " ") })));

/** The document's Markdown, from its paragraphs and tables. */
export function markdownOf(leaves: Leaf[]): string {
  const root: Root = { type: "root", children: [] };
  /** The lists open now, the outermost first. */
  let open: List[] = [];
  for (const leaf of leaves) {
    const words = phrases(evened(leaf.spans), false);
    if (leaf.kind === "ul" || leaf.kind === "ol") {
      open = open.slice(0, leaf.depth + 1);
      const ordered = leaf.kind === "ol";
      const last = open[leaf.depth];
      const item: ListItem = { type: "listItem", spread: false, children: [{ type: "paragraph", children: words }] };
      if (last && last.ordered === ordered && !leaf.starts) {
        last.children.push(item);
        continue;
      }
      const list: List = { type: "list", ordered, spread: false, start: ordered ? (leaf.number ?? 1) : null, children: [item] };
      const parent = open[leaf.depth - 1]?.children.at(-1);
      if (parent) {
        parent.children.push(list);
        // Numbers that do not start from 1 make a list only after a blank line.
        if (ordered && list.start !== 1) parent.spread = true;
      }
      else root.children.push(list);
      open = [...open.slice(0, leaf.depth), list];
      continue;
    }
    open = [];
    if (leaf.kind === "table")
      root.children.push({
        type: "table",
        children: leaf.rows!.map((row) => ({ type: "tableRow", children: row.map((cell): TableCell => ({ type: "tableCell", children: phrases(evened(cell), true) })) })),
      });
    else if (leaf.kind === "rule") root.children.push({ type: "thematicBreak" });
    else if (leaf.kind === "code") root.children.push({ type: "code", value: textOf(leaf.spans) });
    else if (leaf.kind === "quote") root.children.push({ type: "blockquote", children: [{ type: "paragraph", children: words }] });
    else if (leaf.kind === "p") root.children.push({ type: "paragraph", children: words });
    else root.children.push({ type: "heading", depth: Number(leaf.kind[1]) as 1, children: phrases(evened(leaf.spans.map((span) => ({ ...span, text: span.text.replace(/\n/g, " ") }))), false) });
  }
  return toMarkdown(root, {
    bullet: "-",
    emphasis: "*",
    extensions: [gfmToMarkdown({ tablePipeAlign: false })],
    fences: true,
    handlers: {
      break: () => "\n",
      // Spaces at a line's end and escapes nothing needs are left out, as on the page (the web's app/lib/document/markdown.ts).
      text: (node, _parent, state, info) =>
        state
          .safe(node.value, info)
          .replace(/(^|\n)(?:&#x20;)+|(?<!\\)(?:&#x20;)+(?=\n|$)/g, "$1")
          .replace(/(?<=[A-Za-z0-9])\\_(?=[A-Za-z0-9])/g, "_"),
    },
    listItemIndent: "one",
    rule: "-",
  }).trim();
}

/** Which of `before` each of `after` is, in order: the longest run of them that is in both. */
export function matched(before: string[], after: string[]): (number | null)[] {
  const out: (number | null)[] = after.map(() => null);
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) out[start] = start++;
  let [a, b] = [before.length, after.length];
  while (a > start && b > start && before[a - 1] === after[b - 1]) out[--b] = --a;
  const [rows, columns] = [a - start, b - start];
  if (!rows || !columns || rows * columns > 16_000_000) return out;
  const width = columns + 1;
  const best = new Uint16Array((rows + 1) * width);
  for (let r = rows - 1; r >= 0; r -= 1)
    for (let c = columns - 1; c >= 0; c -= 1)
      best[r * width + c] = before[start + r] === after[start + c] ? best[(r + 1) * width + c + 1]! + 1 : Math.max(best[(r + 1) * width + c]!, best[r * width + c + 1]!);
  for (let r = 0, c = 0; r < rows && c < columns; ) {
    if (before[start + r] === after[start + c]) out[start + c++] = start + r++;
    else if (best[(r + 1) * width + c]! >= best[r * width + c + 1]!) r += 1;
    else c += 1;
  }
  return out;
}

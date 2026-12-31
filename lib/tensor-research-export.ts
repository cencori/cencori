import "server-only";

import {
  AlignmentType,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  LevelFormat,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ParagraphChild,
} from "docx";
import { toHtml } from "hast-util-to-html";
import type { Root as HastRoot } from "hast";
import type { Root, RootContent, PhrasingContent, ListItem } from "mdast";
import puppeteer from "puppeteer";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

import type { WordLook } from "@/lib/tensor-document-word";

/**
 * A research report in the formats people write and submit in: Word and PDF, made from the
 * report's Markdown when they download it. The Markdown is written by a model that has been
 * reading the web, so it is treated as untrusted: raw HTML in it is dropped (remark-rehype's
 * default), images become their description (a remote image is a request from our server to an
 * address of the text's choosing), and the PDF is printed with JavaScript off and every request
 * refused.
 */

/**
 * The report as a Markdown tree, with images turned into their description, and each line of a
 * paragraph on a line of its own, as it was written and as Tensor shows it ("Date:" under
 * "Prepared for:"). Markdown alone would run them together.
 */
function parse(markdown: string, pictures?: Pictures): Root {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown) as Root;
  const strip = (nodes: RootContent[]) => {
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      const picture = node.type === "image" ? pictures?.get(node.url) : undefined;
      if (node.type === "image" && picture) {
        node.title = node.url;
        node.url = `data:${picture.type};base64,${Buffer.from(picture.bytes).toString("base64")}`;
      } else if (node.type === "image" || node.type === "imageReference") {
        nodes[index] = { type: "text", value: node.alt ? `[${node.alt}]` : "" };
      } else if (node.type === "html") {
        nodes[index] = { type: "text", value: "" };
      } else if (node.type === "text" && node.value.includes("\n")) {
        const lines = node.value.split(/[ \t]*\n[ \t]*/).flatMap((value, line): RootContent[] => [
          ...(line ? [{ type: "break" as const }] : []),
          ...(value ? [{ type: "text" as const, value }] : []),
        ]);
        nodes.splice(index, 1, ...lines);
        index += lines.length - 1;
      } else if ("children" in node && Array.isArray(node.children)) {
        strip(node.children as RootContent[]);
      }
    }
  };
  strip(tree.children);
  return tree;
}

/** The report's title: its first heading, or the question. */
function titleOf(tree: Root, fallback: string): string {
  const heading = tree.children.find((node) => node.type === "heading");
  const text = heading ? plain(heading.children as PhrasingContent[]) : "";
  return text.trim() || fallback;
}

function plain(nodes: PhrasingContent[]): string {
  return nodes
    .map((node) => ("value" in node ? node.value : "children" in node ? plain(node.children as PhrasingContent[]) : ""))
    .join("");
}

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The pictures of a document that is a Word file, by their name in its text: bytes of ours, never an address. */
type Pictures = Map<string, { bytes: Uint8Array; type: string }>;
type OwnFile = { look?: WordLook; pictures?: Pictures };

/** A Word file's own fonts, sizes, colours and paper, over the usual ones. Everything in it was checked as it was read; it is checked again here. */
function lookCss(look: WordLook): string {
  const number = (value: unknown, unit = "pt") => (typeof value === "number" && Number.isFinite(value) ? `${Math.round(value * 100) / 100}${unit}` : null);
  const rule = (which: string, parts: Record<string, string | null | undefined>) => {
    const said = Object.entries(parts).flatMap(([name, value]) => (value ? [`${name}: ${value}`] : []));
    return said.length ? `  ${which} { ${said.join("; ")}; }\n` : "";
  };
  const font = (name: unknown) => (typeof name === "string" && /^[\p{L}\p{N} ._-]{1,60}$/u.test(name) ? `"${name}", ${/times|georgia|garamond|cambria|palatino|book|serif|roman/i.test(name) && !/sans/i.test(name) ? '"Liberation Serif", Georgia, "DejaVu Serif", serif' : '"Carlito", "Liberation Sans", Helvetica, Arial, "DejaVu Sans", sans-serif'}` : null);
  const color = (value: unknown) => (typeof value === "string" && /^#[0-9a-f]{6}$/.test(value) ? value : null);
  const page = look.page;
  return [
    page ? rule("@page", { margin: [page.top, page.right, page.bottom, page.left].map((one) => number(one)).join(" "), size: `${number(page.width)} ${number(page.height)}` }) : "",
    rule("html", { color: color(look.color), "font-family": font(look.font), "font-size": number(look.size), "line-height": number(look.line ? look.line * 1.2 : undefined, "") }),
    rule("p", { margin: `0 0 ${number(look.after) ?? "0"}` }),
    ...["h1", "h2", "h3"].map((name) => {
      const one = look.headings?.[name];
      return one ? rule(name, { color: color(one.color), "font-family": font(one.font), "font-size": number(one.size), "font-weight": one.bold ? "700" : "400", margin: `${number(one.before) ?? "0"} 0 ${number(one.after) ?? "0"}`, "text-align": one.center ? "center" : null }) : "";
    }),
    "  img { max-width: 100%; }\n",
    ...Object.entries(look.pictures ?? {}).map(([name, size]) => (/^word:\d+$/.test(name) ? rule(`img[title="${name}"]`, { width: number(size.width) }) : "")),
  ].join("");
}

/** The report as a standalone, printable HTML page. */
export async function reportHtml(markdown: string, fallbackTitle: string, file: OwnFile = {}): Promise<string> {
  const { look, pictures } = file;
  const tree = parse(markdown, pictures);
  const hast = (await unified().use(remarkRehype).run(tree)) as HastRoot;
  const body = toHtml(hast);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(titleOf(tree, fallbackTitle))}</title>
<style>
  /* Signs the first fonts lack (the naira, ₦) come from DejaVu, installed with the server (deploy/app/Dockerfile). */
  @page { size: A4; margin: 22mm 20mm 24mm; }
  html { font-family: Georgia, "Times New Roman", "Liberation Serif", "DejaVu Serif", serif; font-size: 11pt; line-height: 1.55; color: #111; }
  body { margin: 0; }
  h1, h2, h3, h4 { font-family: -apple-system, "Segoe UI", Helvetica, Arial, "Liberation Sans", "DejaVu Sans", sans-serif; line-height: 1.25; page-break-after: avoid; }
  h1 { font-size: 20pt; margin: 0 0 14pt; }
  h2 { font-size: 14pt; margin: 20pt 0 8pt; }
  h3 { font-size: 12pt; margin: 16pt 0 6pt; }
  p, li { orphans: 3; widows: 3; }
  a { color: #1a4fd6; text-decoration: none; word-break: break-word; }
  blockquote { margin: 10pt 0; padding: 0 0 0 12pt; border-left: 2pt solid #ccc; color: #444; }
  code { font-family: Menlo, Consolas, monospace; font-size: 9.5pt; }
  pre { background: #f5f5f5; padding: 8pt; white-space: pre-wrap; }
  table { border-collapse: collapse; width: 100%; margin: 10pt 0; font-size: 9.5pt; page-break-inside: avoid; }
  th, td { border: 0.5pt solid #bbb; padding: 4pt 6pt; text-align: left; vertical-align: top; }
  th { background: #f2f2f2; }
  hr { border: 0; border-top: 0.5pt solid #ccc; margin: 16pt 0; }
${look ? lookCss(look) : ""}</style></head>
<body>${body}</body></html>`;
}

/** The report as a PDF, printed by the headless Chrome the server already carries. */
export async function reportPdf(markdown: string, fallbackTitle: string, file?: OwnFile): Promise<Buffer> {
  const html = await reportHtml(markdown, fallbackTitle, file);
  const browser = await puppeteer.launch({
    headless: true,
    // The server runs as root, where Chrome will not start sandboxed (as the pitch export finds).
    // The page has JavaScript off and every request refused, so it holds only the report's text.
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--disable-background-networking", "--no-first-run"],
  });
  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    // Nothing leaves the page: the report is printed from what it holds.
    page.on("request", (request) => void request.abort().catch(() => undefined));
    await page.setContent(html, { waitUntil: "domcontentloaded", timeout: 20_000 });
    const pdf = await page.pdf({
      format: "A4",
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate:
        '<div style="width:100%;font-size:8pt;color:#888;text-align:center;font-family:Helvetica,Arial,sans-serif"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
    return Buffer.from(pdf);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/* Word ------------------------------------------------------------------ */

type Marks = { bold?: boolean; italics?: boolean; code?: boolean; strike?: boolean };

function runs(nodes: PhrasingContent[], marks: Marks = {}): ParagraphChild[] {
  const out: ParagraphChild[] = [];
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        out.push(new TextRun({ text: node.value, bold: marks.bold, italics: marks.italics, strike: marks.strike, font: marks.code ? "Consolas" : undefined }));
        break;
      case "inlineCode":
        out.push(new TextRun({ text: node.value, font: "Consolas", bold: marks.bold, italics: marks.italics }));
        break;
      case "strong":
        out.push(...runs(node.children, { ...marks, bold: true }));
        break;
      case "emphasis":
        out.push(...runs(node.children, { ...marks, italics: true }));
        break;
      case "delete":
        out.push(...runs(node.children, { ...marks, strike: true }));
        break;
      case "break":
        out.push(new TextRun({ text: "", break: 1 }));
        break;
      case "link":
        if (/^https?:\/\//i.test(node.url)) {
          out.push(
            new ExternalHyperlink({
              link: node.url,
              children: [new TextRun({ text: plain(node.children) || node.url, style: "Hyperlink", bold: marks.bold, italics: marks.italics })],
            }),
          );
        } else {
          out.push(...runs(node.children, marks));
        }
        break;
      default:
        if ("children" in node) out.push(...runs(node.children as PhrasingContent[], marks));
        else if ("value" in node && typeof node.value === "string") out.push(new TextRun({ text: node.value }));
    }
  }
  return out;
}

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];

/** Each numbered list counts from 1: Word numbers lists that share an instance as one. */
type Lists = { next: number };

function blocks(nodes: RootContent[], depth = 0, quote = false, lists: Lists = { next: 0 }): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [];
  for (const node of nodes) {
    switch (node.type) {
      case "heading":
        out.push(new Paragraph({ heading: HEADINGS[node.depth - 1], children: runs(node.children) }));
        break;
      case "paragraph":
        out.push(new Paragraph({ children: runs(node.children), ...(quote ? { indent: { left: 567 }, style: "Quote" } : {}) }));
        break;
      case "blockquote":
        out.push(...blocks(node.children, depth, true, lists));
        break;
      case "list": {
        const instance = node.ordered ? (lists.next += 1) : 0;
        for (const item of node.children as ListItem[]) {
          const [first, ...rest] = item.children;
          const children = first?.type === "paragraph" ? runs(first.children) : [];
          out.push(
            new Paragraph({
              children,
              ...(node.ordered ? { numbering: { reference: "numbered", level: Math.min(depth, 8), instance } } : { bullet: { level: Math.min(depth, 8) } }),
            }),
          );
          const more = first?.type === "paragraph" ? rest : item.children;
          out.push(...blocks(more as RootContent[], depth + 1, quote, lists));
        }
        break;
      }
      case "code":
        for (const line of node.value.split("\n")) out.push(new Paragraph({ children: [new TextRun({ text: line, font: "Consolas", size: 18 })] }));
        break;
      case "thematicBreak":
        out.push(new Paragraph({ border: { bottom: { style: "single", size: 6, color: "CCCCCC", space: 1 } }, children: [] }));
        break;
      case "table":
        out.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: node.children.map(
              (row, rowIndex) =>
                new TableRow({
                  tableHeader: rowIndex === 0,
                  children: row.children.map(
                    (cell) =>
                      new TableCell({
                        children: [new Paragraph({ children: runs(cell.children, rowIndex === 0 ? { bold: true } : {}) })],
                      }),
                  ),
                }),
            ),
          }),
        );
        break;
      default:
        if ("children" in node && Array.isArray(node.children)) out.push(...blocks(node.children as RootContent[], depth, quote, lists));
    }
  }
  return out;
}

/** The report as a Word document, with real headings, lists, links and tables to edit. */
export async function reportDocx(markdown: string, fallbackTitle: string): Promise<Buffer> {
  const tree = parse(markdown);
  const document = new Document({
    title: titleOf(tree, fallbackTitle),
    creator: "Tensor",
    styles: { default: { document: { run: { font: "Calibri", size: 22 } } } },
    numbering: {
      config: [
        {
          reference: "numbered",
          levels: Array.from({ length: 9 }, (_, level) => ({
            level,
            format: LevelFormat.DECIMAL,
            text: `%${level + 1}.`,
            alignment: AlignmentType.START,
            style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
          })),
        },
      ],
    },
    sections: [{ children: blocks(tree.children) }],
  });
  return Packer.toBuffer(document);
}

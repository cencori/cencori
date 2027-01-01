import "server-only";

import {
  AlignmentType,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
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
import type { Image, Root, RootContent, PhrasingContent, ListItem } from "mdast";
import puppeteer, { type Page } from "puppeteer";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

import type { Strip, Strips } from "@/lib/tensor-document-word-look";
import { shownSize, type DocumentImage, type DocumentImages } from "@/lib/tensor-document-image-names";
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
function parse(markdown: string, images?: DocumentImages, room = 642): Root {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown) as Root;
  const strip = (nodes: RootContent[], wide: number) => {
    // A picture by itself has its caption under it.
    const [only, ...others] = nodes;
    if (only?.type === "image" && !others.length && only.alt && images?.has(only.url)) nodes.push({ type: "break" }, { type: "emphasis", children: [{ type: "text", value: only.alt }], data: { hProperties: { className: ["caption"] } } } as RootContent);
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      const image = node.type === "image" ? images?.get(node.url) : undefined;
      const size = image && shownSize((node as Image).url, wide);
      if (image && size) {
        // One of the document's own, kept by us: it goes in whole. Every other is its description.
        (node as Shown).data = { hProperties: { style: `width:${size.width}px;height:${size.height}px` }, picture: { ...image, ...size } };
        (node as Image).url = `data:${image.type};base64,${Buffer.from(image.bytes).toString("base64")}`;
        continue;
      }
      if (node.type === "image" || node.type === "imageReference") {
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
        strip(node.children as RootContent[], node.type === "tableRow" ? Math.max(24, wide / Math.max(1, node.children.length) - 16) : wide);
      }
    }
  };
  strip(tree.children, room);
  return tree;
}

/** A picture that is shown, with what it is and how large. */
type Shown = Image & { data?: { hProperties: { style: string }; picture: DocumentImage & { width: number; height: number } } };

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

/** The report as a standalone, printable HTML page. */
export async function reportHtml(markdown: string, fallbackTitle: string, images?: DocumentImages): Promise<string> {
  const tree = parse(markdown, images);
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
  img { max-width: 100%; vertical-align: bottom; }
  p:has(> img) { page-break-inside: avoid; }
  .caption { color: #555; font-size: 9.5pt; }
  hr { border: 0; border-top: 0.5pt solid #ccc; margin: 16pt 0; }
</style></head>
<body>${body}</body></html>`;
}

/** The headless Chrome the server already carries, with one page that holds only what it is given. */
async function printing<T>(html: string, print: (page: Page) => Promise<T>): Promise<T> {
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
    // Nothing leaves the page: it is printed from what it holds (a picture in it is a data: address).
    page.on("request", (request) => void (request.url().startsWith("data:") ? request.continue() : request.abort()).catch(() => undefined));
    await page.setContent(html, { waitUntil: "domcontentloaded", timeout: 20_000 });
    return await print(page);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** The report as a PDF. */
export async function reportPdf(markdown: string, fallbackTitle: string, images?: DocumentImages): Promise<Buffer> {
  return printing(await reportHtml(markdown, fallbackTitle, images), async (page) =>
    Buffer.from(
      await page.pdf({
        format: "A4",
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: true,
        headerTemplate: "<span></span>",
        footerTemplate:
          '<div style="width:100%;font-size:8pt;color:#888;text-align:center;font-family:Helvetica,Arial,sans-serif"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
      }),
    ),
  );
}

/**
 * A Word file as a PDF: on its own paper, with its own headers and footers. Its side margins are the
 * words' own padding, not the sheet's: Chrome cuts what reaches past a sheet's, as wide tables do.
 */
export async function wordPdf(html: string, strips: Strips, paper: NonNullable<WordLook["page"]>, title: string): Promise<Buffer> {
  const frame = (strip: Strip | undefined, isFoot: boolean) =>
    `<div style="box-sizing:border-box;width:100%;padding:${isFoot ? 0 : (strip?.from ?? 0)}pt ${paper.right}pt ${isFoot ? (strip?.from ?? 0) : 0}pt ${paper.left}pt;font-size:10pt;-webkit-print-color-adjust:exact">${strip?.html ?? ""}</div>`;
  const kinds = {
    even: [strips.evenHeader, strips.evenFooter],
    first: [strips.firstHeader, strips.firstFooter],
    usual: [strips.header, strips.footer],
  } as const;
  const used = [kinds.usual, ...(strips.isFirstOwn ? [kinds.first] : []), ...(strips.isEvenOwn ? [kinds.even] : [])];
  const document_ = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>html{margin:0;padding:0}body{margin:0;padding:0 ${paper.right}pt 0 ${paper.left}pt}p,h1,h2,h3,h4,h5,h6{white-space:pre-wrap;overflow-wrap:break-word;orphans:2;widows:2}a{color:inherit}</style></head><body>${used
    .flat()
    .map((strip) => `<div class="strip" style="position:absolute;visibility:hidden;width:${paper.width - paper.left - paper.right}pt">${strip?.html ?? ""}</div>`)
    .join("")}<main>${html}</main></body></html>`;
  return printing(document_, async (page) => {
    // A header taller than its margin sets the page's words lower, as Word does.
    const tall = await page.$$eval(".strip", (all) =>
      all.map((one) => {
        const height = (one.getBoundingClientRect().height * 72) / 96;
        one.remove();
        return height;
      }),
    );
    const most = (at: 0 | 1) => Math.max(0, ...used.map((pair, n) => (pair[at] ? pair[at]!.from + tall[n * 2 + at]! + 4 : 0)));
    const print = async (pair: readonly [Strip | undefined, Strip | undefined], pageRanges?: string) =>
      page.pdf({
        displayHeaderFooter: true,
        footerTemplate: frame(pair[1], true),
        headerTemplate: frame(pair[0], false),
        height: `${paper.height / 72}in`,
        margin: { bottom: `${Math.min(paper.height / 2 - 40, Math.max(paper.bottom, most(1))) / 72}in`, left: 0, right: 0, top: `${Math.min(paper.height / 2 - 40, Math.max(paper.top, most(0))) / 72}in` },
        printBackground: true,
        width: `${paper.width / 72}in`,
        ...(pageRanges ? { pageRanges } : {}),
      });
    const all = await print(kinds.usual);
    if (used.length === 1) return Buffer.from(all);
    // Chrome puts one header on every page: the first and the even ones are printed with theirs, and put in place.
    const { PDFDocument } = await import("pdf-lib");
    const made = await PDFDocument.load(all);
    const count = made.getPageCount();
    const evens = Array.from({ length: Math.floor(count / 2) }, (_, n) => 2 * (n + 1));
    for (const [pair, pages] of [[kinds.even, strips.isEvenOwn ? evens : []], [kinds.first, strips.isFirstOwn ? [1] : []]] as const) {
      if (!pages.length) continue;
      const own = await PDFDocument.load(await print(pair, pages.join(",")));
      const copies = await made.copyPages(own, own.getPageIndices());
      pages.forEach((number, n) => {
        if (!copies[n]) return;
        made.removePage(number - 1);
        made.insertPage(number - 1, copies[n]);
      });
    }
    return Buffer.from(await made.save());
  });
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
      case "image": {
        const picture = (node as Shown).data?.picture;
        if (picture) out.push(new ImageRun({ data: Buffer.from(picture.bytes), transformation: { height: picture.height, width: picture.width }, type: ({ "image/gif": "gif", "image/jpeg": "jpg" } as const)[picture.type as "image/gif"] ?? "png" }));
        break;
      }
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
export async function reportDocx(markdown: string, fallbackTitle: string, images?: DocumentImages): Promise<Buffer> {
  // Word's own margins leave its words a little less room than the PDF's.
  const tree = parse(markdown, images, 602);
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

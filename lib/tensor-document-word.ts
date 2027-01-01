/**
 * A document started from their own Word file. The file is read into the document's Markdown, which
 * is what they, their phone and Tensor all work on; its Word download is that same file with only
 * what was changed written into it. A paragraph nobody touched is not touched here either, so their
 * letterhead, fonts, colours, pictures, footnotes, headers and footers stay as they were. In one that
 * was, only the words that changed are new, and they look like the words beside them.
 */
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import JSZip from "jszip";

import { shownSize, type DocumentImages } from "@/lib/tensor-document-image-names";
import { isLink, joined, keyOf, leavesOf, markdownOf, matched, textOf, type Leaf, type LeafKind, type Span } from "@/lib/tensor-document-leaves";

const WORD_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const isWord = (name: string, type: string): boolean => type === WORD_TYPE || /\.docx$/i.test(name) || isDoc(name, type);
/** Whether it is one of the older kind, which is made into the newer when it is opened (lib/tensor-document-doc.ts). */
export const isDoc = (name: string, type: string): boolean => type === "application/msword" || /\.doc$/i.test(name);

/** Their file could not be opened, said so they can be told. */
export class WordError extends Error {}

/** How the file's own page looks, for showing it: sizes in points. */
export type WordLook = {
  font?: string;
  size?: number;
  color?: string;
  line?: number;
  after?: number;
  /** Its pictures, by the name each has in the text (word:1), in points. */
  pictures?: Record<string, { width: number; height: number }>;
  page?: { width: number; height: number; top: number; right: number; bottom: number; left: number };
  headings?: Record<string, { font?: string; size?: number; color?: string; line?: number; bold?: boolean; before?: number; after?: number; center?: boolean }>;
};

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
/** What a file may come to unpacked: a small zip can hold far more than the server should open. */
const MAX_UNPACKED = 60 * 1024 * 1024;

/* XML ---------------------------------------------------------------------- */

export const kids = (node: Element | null | undefined): Element[] => {
  const out: Element[] = [];
  for (let one = node?.firstChild ?? null; one; one = one.nextSibling) if (one.nodeType === 1) out.push(one as Element);
  return out;
};
export const named = (node: Element) => node.localName ?? node.nodeName.replace(/^.*:/, "");
export const kid = (node: Element | null | undefined, name: string): Element | null => kids(node).find((one) => named(one) === name) ?? null;
export const at = (node: Element | null | undefined, ...path: string[]): Element | null => path.reduce<Element | null>((one, name) => kid(one, name), node ?? null);
/** An attribute of Word's own, whatever its prefix. */
export const val = (node: Element | null | undefined, name = "val"): string | null => {
  if (!node) return null;
  for (let n = 0; n < node.attributes.length; n += 1) {
    const one = node.attributes.item(n)!;
    if (one.nodeName === `w:${name}` || one.nodeName === name) return one.nodeValue;
  }
  return null;
};
export const isOn = (node: Element | null): boolean => node !== null && !["0", "false", "off", "none"].includes(val(node) ?? "1");
export const all = (node: Element | Document, name: string): Element[] => Array.from({ length: node.getElementsByTagName(name).length }, (_, n) => node.getElementsByTagName(name)[n]!);

const parsed = (xml: string): Document => {
  const problems: string[] = [];
  const doc = new DOMParser({ errorHandler: { error: (said: string) => problems.push(said), fatalError: (said: string) => problems.push(said), warning: () => {} } }).parseFromString(xml, "text/xml");
  if (problems.length || !doc?.documentElement) throw new WordError("That Word file could not be opened. It may be damaged.");
  return doc;
};

/** A file saved as "Strict Open XML" says the same under other names: it is given the usual ones. */
async function madeUsual(zip: JSZip): Promise<void> {
  if (!(await zip.file("_rels/.rels")?.async("string"))?.includes("purl.oclc.org/ooxml")) return;
  for (const file of Object.values(zip.files)) {
    if (file.dir || !/\.(xml|rels)$/.test(file.name)) continue;
    const xml = await file.async("string");
    zip.file(
      file.name,
      xml
        .replace(/http:\/\/purl\.oclc\.org\/ooxml\/(wordprocessingml|officeDocument|drawingml|presentationml|spreadsheetml|schemaLibrary)\//g, "http://schemas.openxmlformats.org/$1/2006/")
        .replace(/ (?:w:)?conformance="strict"/, ""),
    );
  }
}

/* Reading ------------------------------------------------------------------ */

type Style = { id: string; name: string; type: string; basedOn: string | null; xml: Element };

/** One letter of a paragraph, or something in it that is not one. */
export type Atom = {
  /** What it reads as; empty for what does not show (a bookmark, a footnote's mark). */
  text: string;
  span: Omit<Span, "text">;
  /** The run it is in, or null when it stands beside the runs. */
  run: Element | null;
  /** What it is in the file, when it is not a letter. */
  node: Element | null;
  /** What is around the run: a link, someone's tracked insertion. */
  around: Element[];
};
type Placed = { leaf: Leaf; element: Element };

/** Shown by a name in place of itself. */
const NAMES: Record<string, string> = { drawing: "Drawing", object: "Object", pict: "Drawing" };

export class WordFile {
  readonly styles = new Map<string, Style>();
  private readonly links = new Map<string, string>();
  readonly lists = new Map<string, Element>();
  readonly nums = new Map<string, string>();
  private kept = 0;
  readonly placed: Placed[] = [];
  /** Once written into: the paragraph or table each part of the document is. */
  now: Element[] = [];
  readonly body: Element;

  private constructor(
    readonly zip: JSZip,
    readonly path: string,
    readonly doc: Document,
    readonly rels: Document | null,
    readonly stylesDoc: Document | null,
    public numbering: Document | null,
    readonly theme: Document | null,
  ) {
    const body = kid(doc.documentElement, "body");
    if (!body || doc.documentElement.namespaceURI !== W) throw new WordError("That Word file is saved in a way Tensor does not read. Save it again as a .docx and send it.");
    this.body = body;
    for (const xml of kids(stylesDoc?.documentElement)) {
      const id = named(xml) === "style" ? val(xml, "styleId") : null;
      if (id) this.styles.set(id, { basedOn: val(kid(xml, "basedOn")), id, name: (val(kid(xml, "name")) ?? id).toLowerCase(), type: val(xml, "type") ?? "", xml });
    }
    for (const one of kids(rels?.documentElement)) if (/\/hyperlink$/.test(one.getAttribute("Type") ?? "")) this.links.set(one.getAttribute("Id") ?? "", one.getAttribute("Target") ?? "");
    this.readNumbering();
    this.walk(body);
  }

  static async open(bytes: Uint8Array): Promise<WordFile> {
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(bytes);
    } catch {
      throw new WordError("That Word file could not be opened. If it is an old .doc or has a password, save it again as .docx without one.");
    }
    const size = Object.values(zip.files).reduce((sum, file) => sum + ((file as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0), 0);
    if (size > MAX_UNPACKED) throw new WordError("That Word file is too large to open here.");
    await madeUsual(zip);
    const text = async (path: string) => (await zip.file(path)?.async("string")) ?? null;
    const part = async (path: string) => {
      const xml = await text(path);
      return xml === null ? null : parsed(xml.replace(/^\ufeff/, ""));
    };
    const root = await part("_rels/.rels");
    const main = kids(root?.documentElement).find((one) => /\/officeDocument$/.test(one.getAttribute("Type") ?? ""))?.getAttribute("Target") ?? "word/document.xml";
    const path = main.replace(/^\//, "");
    const doc = await part(path);
    if (!doc) throw new WordError("That is not a Word file Tensor can open.");
    const folder = path.replace(/[^/]*$/, "");
    const rels = await part(`${folder}_rels/${path.slice(folder.length)}.rels`);
    const other = (kind: string) => {
      const target = kids(rels?.documentElement).find((one) => (one.getAttribute("Type") ?? "").endsWith(`/${kind}`))?.getAttribute("Target");
      return target ? (target.startsWith("/") ? target.slice(1) : `${folder}${target}`) : null;
    };
    const [styles, numbering, theme] = await Promise.all(["styles", "numbering", "theme"].map((kind) => (other(kind) ? part(other(kind)!) : null)));
    return new WordFile(zip, path, doc, rels, styles ?? null, numbering ?? null, theme ?? null);
  }

  private readNumbering(): void {
    for (const one of kids(this.numbering?.documentElement)) {
      if (named(one) === "abstractNum") this.lists.set(val(one, "abstractNumId") ?? "", one);
      if (named(one) === "num") this.nums.set(val(one, "numId") ?? "", val(kid(one, "abstractNumId")) ?? "");
    }
  }

  /** A style and those it builds on, itself first. */
  chain(id: string | null): Style[] {
    const out: Style[] = [];
    for (let style = id ? this.styles.get(id) : undefined; style && !out.includes(style); style = style.basedOn ? this.styles.get(style.basedOn) : undefined) out.push(style);
    return out;
  }
  defaultStyle(): string | null {
    return [...this.styles.values()].find((one) => one.type === "paragraph" && val(one.xml, "default") === "1")?.id ?? null;
  }

  /** The list a paragraph is in, by itself or by its style. */
  listOf(p: Element): { num: string; level: number; ordered: boolean } | null {
    const pPr = kid(p, "pPr");
    const places = [kid(pPr, "numPr"), ...this.chain(val(kid(pPr, "pStyle"))).map((one) => at(one.xml, "pPr", "numPr"))].filter((one): one is Element => one !== null);
    const num = places.map((one) => val(kid(one, "numId"))).find((one) => one !== null);
    if (!num || num === "0") return null;
    const level = Math.min(8, Number(places.map((one) => val(kid(one, "ilvl"))).find((one) => one !== null) ?? 0) || 0);
    let list = this.lists.get(this.nums.get(num) ?? "");
    const through = val(kid(list, "numStyleLink"));
    if (through) list = [...this.lists.values()].find((one) => val(kid(one, "styleLink")) === through) ?? list;
    const format = val(kid(kids(list).find((one) => named(one) === "lvl" && val(one, "ilvl") === String(level)), "numFmt"));
    if (!list || format === "none") return null;
    return { level, num, ordered: format !== "bullet" };
  }

  kindOf(p: Element): LeafKind {
    const pPr = kid(p, "pPr");
    const styles = this.chain(val(kid(pPr, "pStyle")));
    for (const one of styles) {
      const heading = /^heading (\d)$/.exec(one.name);
      if (heading) return `h${Math.min(6, Number(heading[1]))}` as LeafKind;
      if (one.name === "title") return "h1";
      if (/^(intense )?quote$/.test(one.name)) return "quote";
    }
    const level = val(kid(pPr, "outlineLvl")) ?? styles.map((one) => val(at(one.xml, "pPr", "outlineLvl"))).find((one) => one !== null);
    if (level !== null && level !== undefined && Number(level) < 6) return `h${Number(level) + 1}` as LeafKind;
    return "p";
  }

  private walk(parent: Element): void {
    /** Where each list has counted to, by list and level. */
    const counts = new Map<string, number>();
    let before: { num: string; depth: number; kind: LeafKind } | null = null;
    const visit = (nodes: Element[]) => {
      for (const element of nodes) {
        const name = named(element);
        if (name === "p") {
          // A blank line within a paragraph would end it in Markdown.
          const spans = this.spansOf(this.atomsOf(element)).map((one) => (one.keep ? one : { ...one, text: one.text.replace(/\n+/g, "\n") }));
          if (!textOf(spans).trim()) continue;
          const kind = this.kindOf(element);
          const list = kind === "p" ? this.listOf(element) : null;
          if (!list) {
            // A heading's own bold is its look, not a word's.
            this.placed.push({ element, leaf: { depth: 0, kind, spans: kind.startsWith("h") ? joined(spans.map((one) => ({ ...one, bold: undefined }))) : spans } });
            before = null;
            continue;
          }
          const count = `${list.num}:${list.level}`;
          counts.set(count, (counts.get(count) ?? 0) + 1);
          for (let deeper = list.level + 1; deeper < 9; deeper += 1) counts.delete(`${list.num}:${deeper}`);
          const depth: number = Math.min(list.level, before ? before.depth + 1 : 0);
          const made: LeafKind = list.ordered ? "ol" : "ul";
          const starts: boolean = !before || depth > before.depth || (depth === before.depth && (before.num !== list.num || before.kind !== made));
          this.placed.push({ element, leaf: { depth, kind: made, spans, starts, ...(list.ordered ? { number: counts.get(count)! } : {}) } });
          before = { depth, kind: made, num: list.num };
        } else if (name === "tbl") {
          const rows = this.rowsOf(element);
          if (rows.length && rows[0]!.length) this.placed.push({ element, leaf: { depth: 0, kind: "table", rows, spans: [] } });
          before = null;
        } else if (name === "sdt") {
          // Word makes the table of contents itself.
          if (/table of contents/i.test(val(at(element, "sdtPr", "docPartObj", "docPartGallery")) ?? "")) {
            this.placed.push({ element, leaf: { depth: 0, kind: "p", spans: [{ keep: this.nextName(), text: "Table of contents" }] } });
            before = null;
          } else visit(kids(kid(element, "sdtContent")));
        } else if (["customXml", "ins", "moveTo"].includes(name)) visit(kids(element));
      }
    };
    visit(kids(parent));
  }

  /** Pictures are told apart by where they come in the file. */
  private nextName(): string {
    this.kept += 1;
    return `word:${this.kept}`;
  }
  private readonly names = new Map<Element, string>();

  /** A cell as it stands in the grid: one over several columns is followed by empty ones. */
  private rowsOf(table: Element): Span[][][] {
    const rows = kids(table)
      .filter((one) => named(one) === "tr")
      .map((row) =>
        cellsOf(row).flatMap((cell) => {
          const spans = isCovered(cell) ? [] : cellParagraphs(cell).flatMap((p, n): Span[] => [...(n ? [{ text: "\n" }] : []), ...this.spansOf(this.atomsOf(p))]);
          return [trimmed(spans), ...Array.from({ length: widthOf(cell) - 1 }, (): Span[] => [])];
        }),
      );
    const width = Math.max(0, ...rows.map((row) => row.length));
    // Markdown's first row is its heading, always: that it is bold says nothing.
    return rows.map((row, r) => Array.from({ length: width }, (_, c) => (r ? (row[c] ?? []) : joined((row[c] ?? []).map((one) => ({ ...one, bold: undefined }))))));
  }

  spansOf(atoms: Atom[]): Span[] {
    return trimmed(joined(atoms.map((one) => ({ ...one.span, text: one.text === "\t" ? " " : one.text }))));
  }

  /** What a paragraph is made of, in order. */
  atomsOf(p: Element): Atom[] {
    const out: Atom[] = [];
    let field: { code: string; isShown: boolean; link?: string }[] = [];
    const visit = (parent: Element, around: Element[], link: string | undefined) => {
      for (const node of kids(parent)) {
        const name = named(node);
        if (name === "pPr") continue;
        if (name === "r") {
          const rPr = kid(node, "rPr");
          const styles = this.chain(val(kid(rPr, "rStyle")));
          const has = (...names: string[]) => {
            for (const set of [rPr, ...styles.map((one) => kid(one.xml, "rPr"))]) for (const one of names) if (kid(set, one)) return isOn(kid(set, one));
            return false;
          };
          const inField = field.at(-1)?.link;
          const span = { ...(has("b") ? { bold: true } : {}), ...(has("i") ? { italic: true } : {}), ...(has("strike", "dstrike") ? { strike: true } : {}), ...((link ?? inField) ? { link: link ?? inField } : {}) };
          for (const piece of kids(node)) {
            const kind = named(piece);
            const other = (text = "", keep?: string) => out.push({ around, node: piece, run: node, span: keep ? { keep } : text ? span : {}, text });
            if (kind === "rPr") continue;
            if (kind === "t") for (const letter of piece.textContent ?? "") out.push({ around, node: null, run: node, span, text: letter === "\n" ? " " : letter });
            else if (kind === "tab" || kind === "ptab") other("\t");
            else if (kind === "br" && !["column", "page"].includes(val(piece, "type") ?? "")) other("\n");
            else if (kind === "cr") other("\n");
            else if (kind === "noBreakHyphen") other("-");
            else if (kind === "fldChar") {
              const type = val(piece, "fldCharType");
              if (type === "begin") field = [...field, { code: "", isShown: false }];
              else if (type === "separate" && field.length) {
                const target = /^\s*HYPERLINK\s+"([^"]+)"/.exec(field.at(-1)!.code)?.[1];
                field = [...field.slice(0, -1), { ...field.at(-1)!, isShown: true, ...(target && isLink(target) ? { link: target } : {}) }];
              } else field = field.slice(0, -1);
              other();
            } else if (kind === "instrText") {
              if (field.length) field.at(-1)!.code += piece.textContent ?? "";
              other();
            } else if (kind in NAMES || kind === "AlternateContent") {
              const isPicture = all(piece, "a:blip").length > 0 || all(piece, "v:imagedata").length > 0;
              if (!this.names.has(piece)) this.names.set(piece, this.nextName());
              other(isPicture ? "Picture" : (NAMES[kind] ?? "Drawing"), this.names.get(piece));
            } else other();
          }
        } else if (name === "hyperlink") {
          const target = this.links.get(node.getAttributeNS(R, "id") || node.getAttribute("r:id") || "") ?? "";
          visit(node, [...around, node], isLink(target) ? target : link);
        } else if (name === "ins" || name === "moveTo" || name === "fldSimple" || name === "smartTag" || name === "customXml") visit(node, [...around, node], link);
        else if (name === "sdt") visit(kid(node, "sdtContent") ?? node, around, link);
        else out.push({ around, node, run: null, span: {}, text: "" });
      }
    };
    visit(p, [], undefined);
    return out;
  }

  /* Writing ---------------------------------------------------------------- */

  make(name: string, attributes: Record<string, string> = {}): Element {
    const made = this.doc.createElementNS(W, `w:${name}`);
    for (const [key, value] of Object.entries(attributes)) made.setAttributeNS(W, `w:${key}`, value);
    return made;
  }

  private linkId(url: string): string {
    const root = this.rels!.documentElement;
    const there = kids(root).find((one) => one.getAttribute("Target") === url && /\/hyperlink$/.test(one.getAttribute("Type") ?? ""));
    if (there) return there.getAttribute("Id")!;
    return this.relate("hyperlink", url, true);
  }

  /** The pictures that may be put in the file, by their names in the text. */
  images: DocumentImages = new Map();
  private readonly madePictures = new Map<string, string>();
  private pictureCount = 0;
  /** Ties something to the file's text: a picture in it, or an address outside. */
  private relate(kind: string, target: string, isOutside = false): string {
    const root = this.rels!.documentElement;
    const taken = new Set(kids(root).map((one) => one.getAttribute("Id")));
    let n = 1;
    while (taken.has(`rIdT${n}`)) n += 1;
    const made = this.rels!.createElementNS(root.namespaceURI, "Relationship");
    for (const [key, value] of [["Id", `rIdT${n}`], ["Type", `${R}/${kind}`], ["Target", target]] as const) made.setAttribute(key, value);
    if (isOutside) made.setAttribute("TargetMode", "External");
    root.appendChild(made);
    return `rIdT${n}`;
  }

  /** A run with this picture in it, as large as its place has room for. */
  private newPicture(name: string, p: Element): Element | null {
    const image = this.images.get(name);
    if (!image || !this.rels) return null;
    const page = this.look().page;
    let room = page ? ((page.width - page.left - page.right) * 96) / 72 : 600;
    let table: Element | null = p;
    while (table && named(table) !== "tbl") table = table.parentNode as Element | null;
    if (table) room = Math.max(24, room / Math.max(1, kids(kid(table, "tblGrid")).length) - 16);
    const size = shownSize(name, room, page ? ((page.height - page.top - page.bottom) * 96) / 72 : undefined);
    if (!size) return null;
    let id = this.madePictures.get(name);
    if (!id) {
      const extension = image.type.slice("image/".length);
      let n = this.madePictures.size + 1;
      const folder = this.path.replace(/[^/]*$/, "");
      while (this.zip.file(`${folder}media/tensor${n}.${extension}`)) n += 1;
      this.zip.file(`${folder}media/tensor${n}.${extension}`, image.bytes);
      id = this.relate("image", `media/tensor${n}.${extension}`);
      this.madePictures.set(name, id);
    }
    if (!this.pictureCount) this.pictureCount = Math.max(0, ...all(this.doc, "wp:docPr").map((one) => Number(one.getAttribute("id")) || 0));
    const number = (this.pictureCount += 1);
    const [cx, cy] = [size.width * 9_525, size.height * 9_525];
    const A = "http://schemas.openxmlformats.org/drawingml/2006";
    const made = parsed(
      `<w:r xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${A}/wordprocessingDrawing" xmlns:a="${A}/main" xmlns:pic="${A}/picture"><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${number}" name="Picture ${number}"/><a:graphic><a:graphicData uri="${A}/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${number}" name="Picture ${number}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`,
    );
    return this.doc.importNode(made.documentElement, true) as Element;
  }

  /** A run's looks, with these marks on it and no others. */
  private looks(from: Element | null, was: Omit<Span, "text">, now: Omit<Span, "text">): Element | null {
    const rPr = (kid(from, "rPr")?.cloneNode(true) as Element | undefined) ?? this.make("rPr");
    const set = (names: string[], isNow: boolean, isThen: boolean) => {
      if (isNow === isThen) return;
      for (const name of names) for (const one of kids(rPr).filter((each) => named(each) === name)) rPr.removeChild(one);
      const first = kids(rPr).find((one) => !["rFonts", "rStyle"].includes(named(one))) ?? null;
      for (const name of names) if (isNow || name !== "dstrike") rPr.insertBefore(this.make(name, isNow ? {} : { val: "0" }), first);
    };
    set(["b", "bCs"], Boolean(now.bold), Boolean(was.bold));
    set(["i", "iCs"], Boolean(now.italic), Boolean(was.italic));
    set(["strike"], Boolean(now.strike), Boolean(was.strike));
    if (now.code && !was.code) {
      for (const one of kids(rPr).filter((each) => named(each) === "rFonts")) rPr.removeChild(one);
      const fonts = this.make("rFonts", { ascii: "Consolas", cs: "Consolas", hAnsi: "Consolas" });
      const style = kid(rPr, "rStyle");
      rPr.insertBefore(fonts, style ? style.nextSibling : rPr.firstChild);
    }
    const linkStyle = [...this.styles.values()].find((one) => one.type === "character" && one.name === "hyperlink")?.id;
    if (now.link && !was.link) {
      if (linkStyle) {
        for (const one of kids(rPr).filter((each) => named(each) === "rStyle")) rPr.removeChild(one);
        rPr.insertBefore(this.make("rStyle", { val: linkStyle }), rPr.firstChild);
      } else {
        for (const one of kids(rPr).filter((each) => ["color", "u"].includes(named(each)))) rPr.removeChild(one);
        rPr.appendChild(this.make("color", { val: "0563C1" }));
        rPr.appendChild(this.make("u", { val: "single" }));
      }
    } else if (was.link && !now.link) for (const one of kids(rPr)) if (["rStyle", "color", "u"].includes(named(one))) rPr.removeChild(one);
    return rPr.firstChild ? rPr : null;
  }

  /** A paragraph with these words in it: those that were there are as they were, and the new ones look like their neighbours. */
  setWords(p: Element, now: Span[], ignoresBold: boolean, isCell = false): void {
    const atoms = this.atomsOf(p);
    const pieces = (letters: { text: string; keep?: string }[]) => {
      const out: { from: number; to: number; key: string }[] = [];
      letters.forEach((one, n) => {
        const last = out.at(-1);
        const kind = one.keep ? "keep" : one.text === "" ? "none" : one.text === "\n" ? "line" : /\s/.test(one.text) ? "space" : /[\p{L}\p{N}]/u.test(one.text) ? "word" : "sign";
        const before = last && letters[last.to - 1]!;
        const isSame = before && !before.keep && kind === (before.text === "\n" ? "line" : /^\s$/.test(before.text) ? "space" : /[\p{L}\p{N}]/u.test(before.text) ? "word" : "sign") && (kind === "word" || kind === "space" || (kind === "line" && !isCell));
        if (isSame && before.text !== "") {
          last.to = n + 1;
          if (kind === "word") last.key += one.text;
        } else out.push({ from: n, key: one.keep ? `{${one.keep}}` : kind === "space" ? " " : kind === "none" ? `\u0000${n}` : one.text, to: n + 1 });
      });
      return out;
    };
    const wanted = now.flatMap((span) => {
      const { text, ...marks } = span;
      return span.keep ? [{ keep: span.keep, marks, text }] : [...text].map((letter) => ({ keep: undefined as string | undefined, marks, text: letter }));
    });
    const old = pieces(atoms.map((one) => ({ keep: one.span.keep, text: one.text === "\t" ? " " : one.text })));
    const next = pieces(wanted);
    const from = matched(old.map((one) => one.key), next.map((one) => one.key));

    type Out = { atom: Atom; span: Omit<Span, "text">; was: Omit<Span, "text"> };
    const out: Out[] = [];
    let done = 0;
    const isShown = (one: Atom) => one.text !== "";
    /** What was between two parts that stayed, and has no words, stays too. */
    const passOver = (to: number) => {
      for (; done < to; done += 1) {
        const piece = old[done]!;
        const isEdge = out.every((one) => /^\s*$/.test(one.atom.text)) || to === old.length;
        for (const atom of atoms.slice(piece.from, piece.to)) if (!isShown(atom) || (isEdge && /^[^\S\n]$/.test(atom.text) && !next.length)) out.push({ atom, span: atom.span, was: atom.span });
      }
    };
    next.forEach((piece, n) => {
      const to = from[n]!;
      if (to !== null) {
        passOver(to);
        const marks = wanted[piece.from]!.marks;
        for (const [m, atom] of atoms.slice(old[to]!.from, old[to]!.to).entries()) {
          const mine = wanted[Math.min(piece.from + m, piece.to - 1)]?.marks ?? marks;
          const isBlank = !atom.text.trim() || atom.span.keep;
          out.push({ atom, span: isBlank ? { ...atom.span, link: atom.span.keep ? undefined : atom.span.link && mine.link ? atom.span.link : mine.link } : { ...mine, ...(ignoresBold ? { bold: atom.span.bold } : {}) }, was: atom.span });
        }
        done = to + 1;
        return;
      }
      // New: like the words it takes the place of, or what is just before it, or what comes after when it is first.
      const until = from.slice(n).find((one) => one !== null) ?? old.length;
      const replaced = old.slice(done, until).flatMap((one) => atoms.slice(one.from, one.to)).find((one) => one.run && one.text.trim() && !one.span.keep);
      const near = replaced ?? [...out].reverse().find((one) => one.atom.run && isShown(one.atom) && !one.atom.span.keep)?.atom ?? atoms.slice(old[done]?.from ?? 0).find((one) => one.run && isShown(one) && !one.span.keep) ?? atoms.find((one) => one.run) ?? null;
      for (const one of wanted.slice(piece.from, piece.to)) {
        if (one.keep) {
          // One they or Tensor put in. A picture of another place in the file is not copied.
          const node = this.newPicture(one.keep, p);
          if (node) out.push({ atom: { around: [], node, run: null, span: {}, text: "\ufffc" }, span: {}, was: {} });
          continue;
        }
        const around = (near?.around ?? []).filter((each) => named(each) !== "hyperlink" && named(each) !== "fldSimple");
        const isLinked = one.marks.link !== undefined && near?.span.link === one.marks.link;
        const node = one.text === "\n" ? this.make("br") : null;
        out.push({ atom: { around: isLinked ? near!.around : around, node, run: near?.run ?? null, span: near?.span ?? {}, text: one.text }, span: { ...one.marks, ...(ignoresBold ? { bold: near?.span.bold } : {}) }, was: near?.span ?? {} });
      }
    });
    passOver(old.length);

    for (const node of kids(p)) if (named(node) !== "pPr") p.removeChild(node);
    /** The wrappers open now, and what each is a copy of. */
    let open: { of: Element | string; made: Element }[] = [];
    let run: { of: Element | null; key: string; made: Element } | null = null;
    const markKey = (one: Omit<Span, "text">) => [one.bold, one.italic, one.strike, one.code, one.link].map((each) => each || "").join("|");
    for (const { atom, span, was } of out) {
      const isLinkNew = span.link !== undefined && span.link !== was.link;
      const isLinkGone = was.link !== undefined && span.link !== was.link;
      const around: (Element | string)[] = [...atom.around.filter((one) => !((isLinkGone || isLinkNew) && named(one) === "hyperlink")), ...(isLinkNew && this.rels ? [span.link!] : [])];
      let same = 0;
      while (same < open.length && same < around.length && open[same]!.of === around[same]) same += 1;
      if (same < open.length || same < around.length) run = null;
      open = open.slice(0, same);
      for (const one of around.slice(same)) {
        const made = typeof one === "string" ? this.make("hyperlink") : (one.cloneNode(false) as Element);
        if (typeof one === "string") made.setAttributeNS(R, "r:id", this.linkId(one));
        (open.at(-1)?.made ?? p).appendChild(made);
        open.push({ made, of: one });
      }
      const parent = open.at(-1)?.made ?? p;
      if (!atom.run && atom.node && named(atom.node) !== "br") {
        parent.appendChild(atom.node);
        run = null;
        continue;
      }
      const key = `${markKey(was)}>${markKey(span)}`;
      if (!run || run.of !== atom.run || run.key !== key) {
        const made = this.make("r");
        const rPr = this.looks(atom.run, was, span);
        if (rPr) made.appendChild(rPr);
        parent.appendChild(made);
        run = { key, made, of: atom.run };
      }
      if (atom.node) run.made.appendChild(atom.node.parentNode && atom.node.parentNode !== run.made ? atom.node.cloneNode(true) : atom.node);
      else {
        let last = run.made.lastChild as Element | null;
        if (!last || named(last) !== "t") {
          last = this.make("t");
          last.setAttribute("xml:space", "preserve");
          run.made.appendChild(last);
        }
        const text = last.firstChild;
        const clean = atom.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");
        // Not `data +=`: read back before the file is saved (the PDF is), it would still be the first letter.
        if (text) (text as Text).appendData(clean);
        else last.appendChild(this.doc.createTextNode(clean));
      }
    }
  }

  styleNamed(name: string): string | null {
    return [...this.styles.values()].find((one) => one.type === "paragraph" && one.name === name)?.id ?? null;
  }

  /** A list of the kind asked for, counting from its start: one the file has, or one made for it. */
  private newList(ordered: boolean): string {
    if (!this.numbering) {
      this.numbering = parsed(`<w:numbering xmlns:w="${W}"/>`);
      this.isListsNew = true;
    }
    const root = this.numbering.documentElement;
    const numbering = this.numbering;
    const make = (name: string, attributes: Record<string, string> = {}, inside: Element[] = []) => {
      const made = numbering.createElementNS(W, `w:${name}`);
      for (const [key, value] of Object.entries(attributes)) made.setAttributeNS(W, `w:${key}`, value);
      for (const one of inside) made.appendChild(one);
      return made;
    };
    const next = (ids: Iterable<string>, least: number) => String(Math.max(least - 1, ...[...ids].map(Number).filter(Number.isFinite)) + 1);
    let list = this.madeLists[ordered ? "ol" : "ul"];
    if (!list) {
      list = this.madeLists[ordered ? "ol" : "ul"] = next(this.lists.keys(), 0);
      const levels = Array.from({ length: 9 }, (_, level) =>
        make("lvl", { ilvl: String(level) }, [
          make("start", { val: "1" }),
          make("numFmt", { val: ordered ? (["decimal", "lowerLetter", "lowerRoman"][level % 3] ?? "decimal") : "bullet" }),
          make("lvlText", { val: ordered ? `%${level + 1}.` : (["•", "◦", "▪"][level % 3] ?? "•") }),
          make("lvlJc", { val: "left" }),
          make("pPr", {}, [make("ind", { hanging: "360", left: String(720 * (level + 1)) })]),
        ]),
      );
      const made = make("abstractNum", { abstractNumId: list }, [make("multiLevelType", { val: "hybridMultilevel" }), ...levels]);
      // Every list's shape comes before the lists themselves.
      root.insertBefore(made, kids(root).find((one) => named(one) === "num") ?? null);
      this.lists.set(list, made);
    }
    const num = next(this.nums.keys(), 1);
    const made = make("num", { numId: num }, [make("abstractNumId", { val: list }), ...(ordered ? [make("lvlOverride", { ilvl: "0" }, [make("startOverride", { val: "1" })])] : [])]);
    root.insertBefore(made, kids(root).find((one) => named(one) === "numIdMacAtCleanup") ?? null);
    this.nums.set(num, list);
    return num;
  }
  private readonly madeLists: Partial<Record<"ol" | "ul", string>> = {};
  private isListsNew = false;

  /** A paragraph's own settings for what it is to be, taken from one of the same kind where the file has it. */
  private setKind(p: Element, leaf: Leaf, like: Placed | null, list: string | null): void {
    const old = kid(p, "pPr");
    const section = kid(old, "sectPr");
    if (old) p.removeChild(old);
    const pPr = (like ? (kid(like.element, "pPr")?.cloneNode(true) as Element | undefined) : undefined) ?? this.make("pPr");
    for (const one of kids(pPr)) if (["pPrChange", "sectPr", "framePr"].includes(named(one)) || (named(one) === "pageBreakBefore")) pPr.removeChild(one);
    const style = (id: string) => {
      for (const one of kids(pPr)) if (named(one) === "pStyle") pPr.removeChild(one);
      pPr.insertBefore(this.make("pStyle", { val: id }), pPr.firstChild);
    };
    if (!like) {
      if (leaf.kind.startsWith("h")) {
        const id = this.styleNamed(`heading ${leaf.kind[1]}`);
        if (id) style(id);
        else pPr.appendChild(this.make("outlineLvl", { val: String(Number(leaf.kind[1]) - 1) }));
      } else if (leaf.kind === "quote") {
        const id = this.styleNamed("quote");
        if (id) style(id);
        else pPr.appendChild(this.make("ind", { left: "567" }));
      } else if (leaf.kind === "rule") {
        const border = this.make("pBdr");
        border.appendChild(this.make("bottom", { color: "BFBFBF", space: "1", sz: "6", val: "single" }));
        pPr.appendChild(border);
      } else if (leaf.depth && leaf.kind === "p") pPr.appendChild(this.make("ind", { left: String(720 * leaf.depth) }));
    }
    if (list !== null) {
      for (const one of kids(pPr)) if (named(one) === "numPr") pPr.removeChild(one);
      const numPr = this.make("numPr");
      numPr.appendChild(this.make("ilvl", { val: String(leaf.depth) }));
      numPr.appendChild(this.make("numId", { val: list }));
      // In its place: after the style and what keeps lines together, before borders and spaces.
      const first = kids(pPr).find((one) => !["keepLines", "keepNext", "pStyle", "widowControl"].includes(named(one))) ?? null;
      pPr.insertBefore(numPr, first);
    }
    if (section) pPr.appendChild(section);
    if (pPr.firstChild) p.insertBefore(pPr, p.firstChild);
  }

  /** Brings the file from what it was to `now`. */
  write(was: Leaf[], now: Leaf[]): void {
    const from = matched(was.map(keyOf), now.map(keyOf));
    const used = new Set(from.filter((one) => one !== null));
    // Moved whole: taken from where it was.
    const spare = new Map<string, number[]>();
    was.forEach((leaf, n) => {
      if (!used.has(n)) spare.set(keyOf(leaf), [...(spare.get(keyOf(leaf)) ?? []), n]);
    });
    const moved = now.map((leaf, n) => {
      if (from[n] !== null) return null;
      const n2 = spare.get(keyOf(leaf))?.shift() ?? null;
      if (n2 !== null) used.add(n2);
      return n2;
    });
    // Changed: the one between the same neighbours that says most of the same.
    const edited: (number | null)[] = now.map(() => null);
    for (let n = 0; n < now.length; n += 1) {
      if (from[n] !== null) continue;
      let end = n;
      while (end < now.length && from[end] === null) end += 1;
      const first = n ? from[n - 1]! + 1 : 0;
      const last = end < now.length ? from[end]! : was.length;
      const mine = Array.from({ length: end - n }, (_, one) => n + one).filter((one) => moved[one] === null);
      const theirs = Array.from({ length: last - first }, (_, one) => first + one).filter((one) => !used.has(one));
      for (const [a, b] of paired(theirs.map((one) => was[one]!), mine.map((one) => now[one]!))) edited[mine[b]!] = theirs[a]!;
      n = end;
    }

    const taken = new Set([...from, ...moved, ...edited].filter((one) => one !== null));
    const nearest = (n: number, isLike: (leaf: Leaf) => boolean): Placed | null => {
      const place = [...from.slice(0, n + 1)].reverse().find((one) => one !== null) ?? 0;
      let best: Placed | null = null;
      let far = Infinity;
      this.placed.forEach((one, at) => {
        if (one.element.localName === "p" && isLike(was[at]!) && Math.abs(at - place) < far) [best, far] = [one, Math.abs(at - place)];
      });
      return best;
    };
    // Settings are copied from paragraphs as the file has them, before any is changed.
    const settings = now.map((leaf, n) => {
      const old = edited[n];
      if (leaf.kind === "table" || from[n] !== null || moved[n] !== null || (old !== null && was[old!]!.kind === leaf.kind && was[old!]!.depth === leaf.depth)) return null;
      const isOf = (id: string | null) => nearest(n, (one) => one.kind === leaf.kind && one.depth === leaf.depth && (id === null || val(at(this.placed[was.indexOf(one)]!.element, "pPr", "pStyle")) === id));
      const heading = leaf.kind.startsWith("h") ? this.styleNamed(`heading ${leaf.kind[1]}`) : null;
      const like = leaf.kind === "rule" || leaf.kind === "code" ? null : heading ? isOf(heading) : leaf.kind === "p" && leaf.depth ? null : isOf(null);
      return { like: like && ({ element: like.element.cloneNode(true) as Element, leaf: like.leaf } as Placed) };
    });

    const home = this.placed[0]?.element.parentNode ?? this.body;
    let last: Element | null = null;
    /** The list being added to, by depth: its next items go in it too. */
    let list: { kind: LeafKind; num: string } | null = null;
    const elements = this.placed.map((one) => one.element);
    /** The list of the item just before, if this one goes on with it. */
    const goesOn = (n: number) => {
      for (let back = n - 1; back >= 0 && ["ol", "ul"].includes(now[back]!.kind); back -= 1) {
        if (now[back]!.depth < now[n]!.depth) return null;
        if (now[back]!.depth === now[n]!.depth) return now[back]!.kind === now[n]!.kind && !(now[n]!.starts && back === n - 1) ? made[back]! : null;
      }
      return null;
    };
    const made: (Element | null)[] = [];
    this.now = made as Element[];
    now.forEach((leaf, n) => {
      const old = from[n] ?? moved[n] ?? edited[n] ?? null;
      let element = old === null ? null : elements[old]!;
      const setting = settings[n];
      if (leaf.kind === "table") {
        if (element && edited[n] !== null) this.setTable(element, was[old!]!.rows!, leaf.rows!);
        element ??= this.newTable(leaf.rows!, elements.find((_, one) => was[one]!.kind === "table") ?? null);
      } else if (from[n] === null && moved[n] === null) {
        const p = element ?? this.make("p");
        if (setting) {
          const run = !element && setting.like ? this.firstRun(setting.like.element) : null;
          let num: string | null = null;
          if (leaf.kind === "ul" || leaf.kind === "ol") {
            const before = goesOn(n);
            const theirs = before ? this.listOf(before) : null;
            // Bullets may go on in any list of theirs; numbers would count on from it.
            const like = setting.like ? this.listOf(setting.like.element) : null;
            num = theirs?.num ?? (leaf.kind === "ul" && like ? like.num : list?.kind === leaf.kind && before ? list.num : this.newList(leaf.kind === "ol"));
            list = { kind: leaf.kind, num };
          }
          this.setKind(p, leaf, setting.like, num);
          if (run) p.appendChild(run);
        }
        const isHeading = leaf.kind.startsWith("h");
        this.setWords(p, leaf.kind === "code" ? leaf.spans.map((one) => ({ ...one, code: true })) : isHeading && setting && !setting.like && !this.styleNamed(`heading ${leaf.kind[1]}`) ? leaf.spans.map((one) => ({ ...one, bold: true })) : leaf.spans, isHeading && Boolean(!setting || setting.like || this.styleNamed(`heading ${leaf.kind[1]}`)));
        element = p;
      }
      // In its place already, or put after what comes before it.
      if (old === null || moved[n] !== null) {
        const parent = last?.parentNode ?? home;
        parent.insertBefore(element!, last ? last.nextSibling : (elements.find((one, at) => one.parentNode === parent && taken.has(at) && one !== element) ?? this.placed[0]?.element ?? kid(this.body, "sectPr")));
        // Two tables that touch would become one.
        if (named(element!) === "tbl" && last && named(last) === "tbl") parent.insertBefore(this.make("p"), element!);
      }
      made[n] = last = element!;
    });
    this.placed.forEach(({ element }, n) => {
      if (taken.has(n)) return;
      // A section ends with this paragraph: its settings are the page's, not its words'.
      if (at(element, "pPr", "sectPr")) for (const one of kids(element).filter((each) => named(each) !== "pPr")) element.removeChild(one);
      else element.parentNode?.removeChild(element);
    });
  }

  /** An empty run that looks as a paragraph's first words do. */
  private firstRun(p: Element): Element | null {
    const rPr = kid(this.atomsOf(p).find((one) => one.run && one.text.trim() && !one.span.link)?.run, "rPr");
    if (!rPr) return null;
    const run = this.make("r");
    const looks = rPr.cloneNode(true) as Element;
    // Its bold is its first words' own: what the new ones are is said by them.
    for (const one of kids(looks)) if (["b", "bCs", "i", "iCs", "strike", "dstrike"].includes(named(one))) looks.removeChild(one);
    run.appendChild(looks);
    run.appendChild(this.make("t"));
    return run;
  }

  /** A cell's words, a paragraph for each of its lines as it had them. */
  private setCell(cell: Element, was: Span[], now: Span[], ignoresBold: boolean): void {
    const lines: Span[][] = [[]];
    for (const span of now) {
      span.text.split("\n").forEach((text, n) => {
        if (n) lines.push([]);
        if (text) lines.at(-1)!.push({ ...span, text });
      });
    }
    const paragraphs = cellParagraphs(cell);
    // Lines within one paragraph stay within it.
    if (paragraphs.length <= 1 || textOf(was).split("\n").length !== paragraphs.length) {
      const [first, ...rest] = paragraphs;
      const p = first ?? cell.appendChild(this.make("p"));
      this.setWords(p as Element, now, ignoresBold, true);
      for (const one of rest) one.parentNode!.removeChild(one);
      return;
    }
    lines.forEach((line, n) => {
      let p = paragraphs[n];
      if (!p) {
        const last = paragraphs.at(-1)!;
        p = last.cloneNode(true) as Element;
        last.parentNode!.insertBefore(p, last.nextSibling);
        paragraphs.push(p);
      }
      this.setWords(p, line, ignoresBold, true);
    });
    for (const one of paragraphs.slice(lines.length)) one.parentNode!.removeChild(one);
  }

  private setTable(table: Element, was: Span[][][], now: Span[][][]): void {
    const said = (row: Span[][]) => keyOf({ depth: 0, kind: "table", rows: [row], spans: [] });
    const rows = kids(table).filter((one) => named(one) === "tr");
    const isPlain = rows.every((row) => cellsOf(row).every((cell) => widthOf(cell) === 1 && !kid(kid(cell, "tcPr"), "vMerge")));
    const [old, wide] = [was[0]?.length ?? 0, now[0]?.length ?? 0];
    let before = was;
    if (old !== wide) {
      if (!isPlain) {
        const fresh = this.newTable(now, table);
        for (const row of rows) table.removeChild(row);
        for (const one of kids(table)) if (named(one) === "tblGrid") table.removeChild(one);
        for (const one of kids(fresh)) if (["tblGrid", "tr"].includes(named(one))) table.appendChild(one);
        return;
      }
      // Which column is which: by all that is in each.
      const column = (all: Span[][][], n: number) => all.map((row) => textOf(row[n] ?? []));
      const columns = matched(Array.from({ length: old }, (_, n) => JSON.stringify(column(was, n))), Array.from({ length: wide }, (_, n) => JSON.stringify(column(now, n))));
      const heads = matched(Array.from({ length: old }, (_, n) => textOf(was[0]![n]!)), Array.from({ length: wide }, (_, n) => textOf(now[0]![n]!)));
      const map = columns.filter((one) => one !== null).length >= heads.filter((one) => one !== null).length ? columns : heads;
      const arranged = (parent: Element, items: Element[], isWidth = false) => {
        const made = map.map((from, n) => (from !== null ? items[from] : null) ?? (items[Math.min(n, items.length - 1)]?.cloneNode(true) as Element | undefined));
        const next = items.at(-1)?.nextSibling ?? null;
        for (const one of items) parent.removeChild(one);
        const total = isWidth ? items.reduce((sum, one) => sum + Number(val(one, "w") ?? 0), 0) : 0;
        const now = made.reduce((sum, one) => sum + Number(val(one, "w") ?? 0), 0);
        for (const one of made) {
          if (!one) continue;
          if (isWidth && total && now) one.setAttributeNS(W, "w:w", String(Math.round((Number(val(one, "w") ?? 0) * total) / now)));
          parent.insertBefore(one, next);
        }
      };
      for (const row of rows) arranged(row, cellsOf(row));
      const grid = kid(table, "tblGrid");
      if (grid) arranged(grid, kids(grid).filter((one) => named(one) === "gridCol"), true);
      // Each cell's own width no longer adds up to the table's.
      for (const row of rows) for (const cell of cellsOf(row)) for (const one of kids(kid(cell, "tcPr"))) if (named(one) === "tcW") one.parentNode!.removeChild(one);
      before = was.map((row, r) => map.map((from, n) => (from !== null ? row[from]! : this.spansIn(cellsOf(rows[r]!)[n]!))));
    }
    const from = matched(before.map(said), now.map(said));
    const used = new Set(from.filter((one) => one !== null));
    const rowsNow = now.map((row, n) => {
      if (from[n] !== null) return rows[from[n]!]!;
      // The row that stood here, if it is not kept somewhere else; or a new one like its neighbour.
      const back = from.slice(0, n).findLast((one) => one !== null);
      const first = (back ?? -1) + 1;
      const next = from.slice(n).find((one) => one !== null) ?? before.length;
      const free = Array.from({ length: Math.max(0, next - first) }, (_, one) => first + one).filter((one) => !used.has(one));
      const left = now.slice(n).findIndex((_, one) => from[n + one] !== null);
      const toCome = left < 0 ? now.length - n : left;
      const likeness = (one: number) => row.filter((cell, c) => textOf(cell).trim() !== "" && textOf(cell) === textOf(before[one]![c] ?? [])).length;
      const best = free.length >= toCome ? free[0] : free.find((one) => likeness(one) > 0);
      const old = best ?? null;
      if (old !== null) used.add(old);
      const from2 = old ?? Math.min(Math.max(back ?? 1, before.length > 1 ? 1 : 0), before.length - 1);
      const element = old !== null ? rows[old]! : (rows[from2]!.cloneNode(true) as Element);
      const cells = cellsOf(element);
      let c = 0;
      for (const cell of cells) {
        const is = before[from2]![c] ?? [];
        const said = joined(row.slice(c, c + widthOf(cell)).flatMap((one, k) => (k && one.length ? [{ text: " " }, ...one] : one)));
        if (!isCovered(cell) && keyOf({ depth: 0, kind: "p", spans: is }) !== keyOf({ depth: 0, kind: "p", spans: said })) this.setCell(cell, is, said, n === 0);
        c += widthOf(cell);
      }
      return element;
    });
    const next = rows.at(-1)!.nextSibling;
    for (const row of rows) table.removeChild(row);
    for (const row of rowsNow) table.insertBefore(row, next);
  }

  private spansIn(cell: Element): Span[] {
    return cellParagraphs(cell).flatMap((p, n): Span[] => [...(n ? [{ text: "\n" }] : []), ...this.spansOf(this.atomsOf(p))]);
  }

  /** A table that looks like another in the file, or has plain lines when there is none. */
  private newTable(rows: Span[][][], like: Element | null): Element {
    const table = this.make("tbl");
    const theirs = kid(like, "tblPr");
    const tblPr = (theirs?.cloneNode(true) as Element | undefined) ?? this.make("tblPr");
    if (!theirs) {
      tblPr.appendChild(this.make("tblW", { type: "pct", w: "5000" }));
      const borders = this.make("tblBorders");
      for (const side of ["top", "left", "bottom", "right", "insideH", "insideV"]) borders.appendChild(this.make(side, { color: "BFBFBF", space: "0", sz: "4", val: "single" }));
      tblPr.appendChild(borders);
    }
    table.appendChild(tblPr);
    const wide = rows[0]?.length ?? 1;
    const total = kids(kid(like, "tblGrid")).reduce((sum, one) => sum + Number(val(one, "w") ?? 0), 0) || 9000;
    const grid = table.appendChild(this.make("tblGrid"));
    for (let n = 0; n < wide; n += 1) grid.appendChild(this.make("gridCol", { w: String(Math.floor(total / wide)) }));
    const theirRows = kids(like).filter((one) => named(one) === "tr");
    rows.forEach((row, r) => {
      const made = table.appendChild(this.make("tr"));
      const model = cellsOf(theirRows[Math.min(r, theirRows.length - 1)] ?? null)[0];
      for (const spans of row) {
        const cell = made.appendChild(this.make("tc"));
        const tcPr = kid(model, "tcPr")?.cloneNode(true) as Element | undefined;
        for (const one of kids(tcPr)) if (["gridSpan", "tcW", "vMerge"].includes(named(one))) tcPr!.removeChild(one);
        if (tcPr?.firstChild) cell.appendChild(tcPr);
        const p = cell.appendChild(this.make("p"));
        const modelP = model ? cellParagraphs(model)[0] : null;
        const pPr = kid(modelP, "pPr")?.cloneNode(true);
        if (pPr) p.appendChild(pPr);
        this.setWords(p, r ? spans : spans.map((one) => ({ ...one, bold: true })), false);
      }
    });
    return table;
  }

  async save(): Promise<Buffer> {
    const written = (doc: Document) => {
      const xml = new XMLSerializer().serializeToString(doc);
      return xml.startsWith("<?xml") ? xml : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${xml}`;
    };
    const folder = this.path.replace(/[^/]*$/, "");
    const relsPath = `${folder}_rels/${this.path.slice(folder.length)}.rels`;
    const root = this.rels?.documentElement;
    if (this.numbering && Object.keys(this.madeLists).length) {
      const target = kids(root).find((one) => /\/numbering$/.test(one.getAttribute("Type") ?? ""))?.getAttribute("Target") ?? "numbering.xml";
      const path = target.startsWith("/") ? target.slice(1) : `${folder}${target}`;
      this.zip.file(path, written(this.numbering));
      if (this.isListsNew && this.rels && root) {
        const made = this.rels.createElementNS(root.namespaceURI, "Relationship");
        made.setAttribute("Id", "rIdTLists");
        made.setAttribute("Type", `${R}/numbering`);
        made.setAttribute("Target", "numbering.xml");
        root.appendChild(made);
        const types = parsed((await this.zip.file("[Content_Types].xml")!.async("string")).replace(/^\ufeff/, ""));
        const one = types.createElementNS(types.documentElement.namespaceURI, "Override");
        one.setAttribute("PartName", `/${path}`);
        one.setAttribute("ContentType", "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml");
        types.documentElement.appendChild(one);
        this.zip.file("[Content_Types].xml", written(types));
      }
    }
    if (this.madePictures.size) {
      const types = parsed((await this.zip.file("[Content_Types].xml")!.async("string")).replace(/^\ufeff/, ""));
      const root = types.documentElement;
      for (const extension of new Set([...this.madePictures.keys()].map((name) => this.images.get(name)!.type.slice("image/".length)))) {
        if (kids(root).some((one) => named(one) === "Default" && one.getAttribute("Extension")?.toLowerCase() === extension)) continue;
        const one = types.createElementNS(root.namespaceURI, "Default");
        one.setAttribute("Extension", extension);
        one.setAttribute("ContentType", `image/${extension}`);
        root.insertBefore(one, root.firstChild);
      }
      this.zip.file("[Content_Types].xml", written(types));
    }
    if (this.rels) this.zip.file(relsPath, written(this.rels));
    this.zip.file(this.path, written(this.doc));
    return this.zip.generateAsync({ compression: "DEFLATE", type: "nodebuffer" });
  }

  /** The pictures shown on the page, by name: where each is kept in the file, and its size in points. */
  pictures(): Map<string, { path: string; width: number; height: number }> {
    const out = new Map<string, { path: string; width: number; height: number }>();
    for (const [piece, name] of this.names) {
      const found = this.pictureIn(piece, this.rels);
      if (found) out.set(name, found);
    }
    return out;
  }
  nameOf = (piece: Element): string | undefined => this.names.get(piece);

  /** The picture a drawing holds: new Word's, or the kind older ones make. */
  pictureIn(piece: Element, rels: Document | null): { path: string; width: number; height: number } | null {
    const [blip, old] = [all(piece, "a:blip")[0], all(piece, "v:imagedata")[0]];
    const id = blip ? blip.getAttributeNS(R, "embed") || blip.getAttribute("r:embed") : old && (old.getAttributeNS(R, "id") || old.getAttribute("r:id"));
    const target = id && kids(rels?.documentElement).find((one) => one.getAttribute("Id") === id && one.getAttribute("TargetMode") !== "External")?.getAttribute("Target");
    if (!target) return null;
    let width = 0;
    let height = 0;
    if (blip) [width, height] = ["cx", "cy"].map((side) => Number(all(piece, "wp:extent")[0]?.getAttribute(side) ?? 0) / 12_700) as [number, number];
    else {
      const style = (old!.parentNode as Element).getAttribute("style") ?? "";
      [width, height] = ["width", "height"].map((side) => {
        const [, size, unit] = new RegExp(`(?:^|;)\\s*${side}:\\s*([\\d.]+)(pt|in|px|cm|mm)?`).exec(style) ?? [];
        return Number(size ?? 0) * ({ cm: 28.35, in: 72, mm: 2.835, pt: 1, px: 0.75 }[unit ?? "px"] ?? 1);
      }) as [number, number];
    }
    const folder = this.path.replace(/[^/]*$/, "");
    return width > 0 && height > 0 ? { height, path: target.startsWith("/") ? target.slice(1) : `${folder}${target}`.replace(/[^/]+\/\.\.\//g, ""), width } : null;
  }

  /** Another part of the file (a header, a footer), with the links its pictures go by. */
  async part(id: string): Promise<{ root: Element; rels: Document | null; path: string } | null> {
    const target = kids(this.rels?.documentElement).find((one) => one.getAttribute("Id") === id)?.getAttribute("Target");
    const path = target && (target.startsWith("/") ? target.slice(1) : `${this.path.replace(/[^/]*$/, "")}${target}`);
    const xml = path && (await this.zip.file(path)?.async("string"));
    if (!path || !xml) return null;
    const beside = await this.zip.file(path.replace(/([^/]*)$/, "_rels/$1.rels"))?.async("string");
    return { path, rels: beside ? parsed(beside) : null, root: parsed(xml.replace(/^\ufeff/, "")).documentElement };
  }

  /** How the file's page looks: its usual words, its headings, its paper. */
  look(): WordLook {
    const themed = (which: string | null) => {
      if (!which || !this.theme) return undefined;
      const fonts = all(this.theme, /major/i.test(which) ? "a:majorFont" : "a:minorFont")[0];
      return kid(fonts, "latin")?.getAttribute("typeface") || undefined;
    };
    const defaults = kid(this.stylesDoc?.documentElement, "docDefaults");
    const read = (id: string | null) => {
      const chain = this.chain(id).map((one) => one.xml);
      const words = [...chain.map((one) => kid(one, "rPr")), at(defaults, "rPrDefault", "rPr")];
      const lines = [...chain.map((one) => kid(one, "pPr")), at(defaults, "pPrDefault", "pPr")];
      const first = <T>(from: (Element | null)[], get: (one: Element) => T | null | undefined): T | undefined => {
        for (const one of from) {
          const found = one ? get(one) : null;
          if (found !== null && found !== undefined) return found;
        }
        return undefined;
      };
      const number = (value: string | null, by: number) => (value !== null && Number.isFinite(Number(value)) ? Number(value) / by : null);
      const spacing = (name: string) => first(lines, (one) => number(val(kid(one, "spacing"), name), 20));
      const color = first(words, (one) => val(kid(one, "color")));
      const font = first(words, (one) => val(kid(one, "rFonts"), "ascii") ?? themed(val(kid(one, "rFonts"), "asciiTheme")));
      const line = first(lines, (one) => ((val(kid(one, "spacing"), "lineRule") ?? "auto") === "auto" ? number(val(kid(one, "spacing"), "line"), 240) : null));
      const isBold = first(words, (one) => (kid(one, "b") ? isOn(kid(one, "b")) : null));
      const isCenter = first(lines, (one) => (kid(one, "jc") ? val(kid(one, "jc")) === "center" : null));
      const size = first(words, (one) => number(val(kid(one, "sz")), 2));
      return {
        ...(font && /^[\p{L}\p{N} ._-]{1,60}$/u.test(font) ? { font } : {}),
        ...(size && size >= 4 && size <= 96 ? { size } : {}),
        ...(color && /^[0-9a-f]{6}$/i.test(color) ? { color: `#${color.toLowerCase()}` } : {}),
        ...(line && line >= 0.7 && line <= 4 ? { line } : {}),
        after: spacing("after") ?? 0,
        before: spacing("before") ?? 0,
        bold: isBold ?? false,
        center: isCenter ?? false,
      };
    };
    const { after, color, font, line, size: words } = read(this.defaultStyle());
    const headings = Object.fromEntries(
      [1, 2, 3].flatMap((level) => {
        const id = this.styleNamed(`heading ${level}`);
        if (!id) return [];
        return [[`h${level}`, read(id)]];
      }),
    );
    const section = kid(this.body, "sectPr");
    const points = (node: Element | null, name: string, usually: number) => Math.min(2000, Math.max(0, Number(val(node, name) ?? usually) / 20));
    const [size, margins] = [kid(section, "pgSz"), kid(section, "pgMar")];
    const page = { bottom: points(margins, "bottom", 1440), height: points(size, "h", 16838), left: points(margins, "left", 1440), right: points(margins, "right", 1440), top: points(margins, "top", 1440), width: points(size, "w", 11906) };
    const isUsable = page.width - page.left - page.right > 100 && page.height - page.top - page.bottom > 100;
    const pictures = Object.fromEntries([...this.pictures()].map(([name, { width, height }]) => [name, { height: Math.round(height), width: Math.round(width) }]));
    return { after, color, font, headings, line, ...(Object.keys(pictures).length ? { pictures } : {}), size: words, ...(isUsable ? { page } : {}) };
  }
}

export const cellsOf = (row: Element | null): Element[] => kids(row).flatMap((one) => (named(one) === "tc" ? [one] : named(one) === "sdt" ? kids(kid(one, "sdtContent")).filter((cell) => named(cell) === "tc") : []));
export const widthOf = (cell: Element): number => Math.min(64, Math.max(1, Number(val(at(cell, "tcPr", "gridSpan")) ?? 1) || 1));
/** Under a cell that runs down over it. */
export const isCovered = (cell: Element): boolean => {
  const merge = at(cell, "tcPr", "vMerge");
  return merge !== null && val(merge) !== "restart";
};
export const cellParagraphs = (cell: Element): Element[] => kids(cell).filter((one) => named(one) === "p");

function trimmed(spans: Span[]): Span[] {
  const out = joined(spans).map((one) => ({ ...one }));
  while (out.length && !out[0]!.keep) {
    out[0]!.text = out[0]!.text.replace(/^\s+/, "");
    if (out[0]!.text) break;
    out.shift();
  }
  while (out.length && !out.at(-1)!.keep) {
    out.at(-1)!.text = out.at(-1)!.text.replace(/\s+$/, "");
    if (out.at(-1)!.text) break;
    out.pop();
  }
  // Nor beside a line's end within.
  return joined(out.map((one) => (one.keep ? one : { ...one, text: one.text.replace(/[^\S\n]*\n[^\S\n]*/g, "\n") })));
}

/** Which of `was` each of `now` was made from, in order, by how much of its words is still there. */
function paired(was: Leaf[], now: Leaf[]): [number, number][] {
  const words = (leaf: Leaf) => new Set((leaf.rows ? leaf.rows.flat(2) : leaf.spans).flatMap((span) => span.text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []));
  if (was.length * now.length > 250_000) return [];
  const [a, b] = [was.map(words), now.map(words)];
  const like = (r: number, c: number) => {
    if ((was[r]!.kind === "table") !== (now[c]!.kind === "table")) return 0;
    let both = 0;
    for (const word of a[r]!) if (b[c]!.has(word)) both += 1;
    const share = (2 * both) / Math.max(1, a[r]!.size + b[c]!.size);
    const isAlone = was.length === 1 && now.length === 1 && was[r]!.kind === now[c]!.kind;
    return share >= 0.3 || isAlone ? share + 0.1 + (was[r]!.kind === now[c]!.kind ? 0.05 : 0) : 0;
  };
  const score = Array.from({ length: was.length + 1 }, () => new Float64Array(now.length + 1));
  const at = Array.from({ length: was.length }, (_, r) => Float64Array.from({ length: now.length }, (_, c) => like(r, c)));
  for (let r = was.length - 1; r >= 0; r -= 1)
    for (let c = now.length - 1; c >= 0; c -= 1) score[r]![c] = Math.max(score[r + 1]![c]!, score[r]![c + 1]!, at[r]![c]! ? score[r + 1]![c + 1]! + at[r]![c]! : 0);
  const out: [number, number][] = [];
  for (let r = 0, c = 0; r < was.length && c < now.length; ) {
    if (at[r]![c]! && score[r]![c] === score[r + 1]![c + 1]! + at[r]![c]!) out.push([r++, c++]);
    else if (score[r + 1]![c]! >= score[r]![c + 1]!) r += 1;
    else c += 1;
  }
  return out;
}

/** The file's paragraphs as they read once written in Markdown and read back: what a change is told by. */
export function baseline(file: WordFile): { body: string; leaves: Leaf[] } | null {
  for (let tries = 0; tries < 12; tries += 1) {
    const body = markdownOf(file.placed.map((one) => one.leaf));
    const leaves = leavesOf(body);
    if (leaves.length === file.placed.length && leaves.every((leaf, n) => leaf.kind === file.placed[n]!.leaf.kind)) return { body, leaves };
    const said = (leaf: Leaf | undefined) => leaf && `${leaf.kind} ${textOf(leaf.rows ? leaf.rows.flat(2) : leaf.spans).replace(/\s/g, "")}`;
    const off = file.placed.findIndex(({ leaf }, n) => said(leaf) !== said(leaves[n]));
    // One of them does not read back as one paragraph: it, or the one before it, is written more simply.
    const at = [off, off - 1, file.placed.length - 1].find((n) => n >= 0 && !isSimple(file.placed[n]!.leaf));
    if (at === undefined) return null;
    const { leaf } = file.placed[at]!;
    file.placed[at]!.leaf = { depth: 0, kind: "p", spans: [{ text: textOf(leaf.rows ? leaf.rows.flat().flatMap((cell) => [...cell, { text: " " }]) : leaf.spans).replace(/\s+/g, " ").trim() || "…" }] };
  }
  return null;
}
const isSimple = (leaf: Leaf) => leaf.kind === "p" && !leaf.depth && leaf.spans.length === 1 && !/\n|\s$|^\s/.test(leaf.spans[0]!.text) && MARKED.every((mark) => !leaf.spans[0]![mark]);
const MARKED = ["bold", "italic", "strike", "code", "link", "keep"] as const;

/** A Word file as a document: its text, how it looks, and whether changes can go back into it. */
export async function readWord(bytes: Uint8Array): Promise<{ body: string; look: WordLook; isKept: boolean }> {
  const file = await WordFile.open(bytes);
  const read = baseline(file);
  return { body: read?.body ?? markdownOf(file.placed.map((one) => one.leaf)), isKept: read !== null, look: file.look() };
}

/** Their file, with the document as it is now written into it. */
export async function writeWord(bytes: Uint8Array, body: string, images: DocumentImages = new Map()): Promise<Buffer> {
  const file = await WordFile.open(bytes);
  file.images = images;
  const read = baseline(file);
  if (!read) throw new WordError("That Word file cannot be written into.");
  const now = leavesOf(body);
  // Nothing changed: the very file they sent.
  if (now.length === read.leaves.length && now.every((leaf, n) => keyOf(leaf) === keyOf(read.leaves[n]!))) return Buffer.from(bytes);
  file.write(read.leaves, now);
  return file.save();
}

/** Pictures a browser shows as they are, by how each starts. Never SVG, which can hold a page of its own. */
export function pictureType(bytes: Uint8Array): string | null {
  const starts = (...signs: number[]) => signs.every((one, n) => bytes[n] === one);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45) return "image/webp";
  return null;
}

/** The pictures in a Word file, by the name each has in the document's text; `only` for one of them. */
export async function wordPictures(bytes: Uint8Array, only?: string): Promise<Map<string, { bytes: Uint8Array; type: string }>> {
  const file = await WordFile.open(bytes);
  const out = new Map<string, { bytes: Uint8Array; type: string }>();
  for (const [name, { path }] of file.pictures()) {
    if (only !== undefined && name !== only) continue;
    const picture = await file.zip.file(path)?.async("uint8array");
    const type = picture && pictureType(picture);
    if (type) out.set(name, { bytes: picture, type });
  }
  return out;
}

/**
 * How a Word file looks, word by word (lib/tensor-document-word.ts reads and writes its text): for
 * the page on the web, what each paragraph and its words look like beside the usual ones; for the PDF,
 * the whole file as HTML, with its headers and footers. Every value is checked as it is read, so
 * what comes out is only ever a colour, a size or a name of a font.
 */
import type { DocumentImages } from "@/lib/tensor-document-image-names";
import { textOf, type Leaf } from "@/lib/tensor-document-leaves";
import { all, at, baseline, cellParagraphs, cellsOf, isCovered, isOn, kid, kids, named, pictureType, val, widthOf, WordError, WordFile, type Atom } from "@/lib/tensor-document-word";
import { keyOf, leavesOf } from "@/lib/tensor-document-leaves";

/** CSS, property by property. */
type Css = Record<string, string>;
/** What one paragraph looks like. Its words' places are counted without spaces and pictures. */
export type PartLook = {
  /** How many letters it has, spaces left out: by this the page knows it is the same paragraph. */
  size: number;
  css?: string;
  words?: [from: number, to: number, css: string][];
  /** How its list counts. */
  list?: string;
  /** It starts a page. */
  isNew?: true;
  /** A table: its columns' shares of its width, and its cells. */
  columns?: number[];
  /** `wide` and `tall`: over how many columns and rows it is; `isUnder`: under one that is. */
  cells?: (PartLook & { box?: string; wide?: number; tall?: number; isUnder?: true })[][];
};
/** What stands above or under every page: HTML of ours, its pictures by address. */
export type Strip = { html: string; from: number };
export type Strips = { header?: Strip; footer?: Strip; firstHeader?: Strip; firstFooter?: Strip; evenHeader?: Strip; evenFooter?: Strip; isFirstOwn?: boolean; isEvenOwn?: boolean };
export type WordView = { parts: PartLook[]; strips: Strips };

/* Values ------------------------------------------------------------------- */

const twips = (value: string | null | undefined): number | null => (value !== null && value !== undefined && /^-?\d+(\.\d+)?$/.test(value) ? Math.max(-2000, Math.min(2000, Number(value) / 20)) : null);
const pt = (size: number) => `${Math.round(size * 100) / 100}pt`;
const hex = (value: string | null | undefined) => (value && /^[0-9a-f]{6}$/i.test(value) ? `#${value.toLowerCase()}` : null);
const MARKERS: Record<string, string> = { black: "#000000", blue: "#0000ff", cyan: "#00ffff", darkBlue: "#00008b", darkCyan: "#008b8b", darkGray: "#a9a9a9", darkGreen: "#006400", darkMagenta: "#8b008b", darkRed: "#8b0000", darkYellow: "#808000", green: "#00ff00", lightGray: "#d3d3d3", magenta: "#ff00ff", red: "#ff0000", white: "#ffffff", yellow: "#ffff00" };
const LINES: Record<string, string> = { dashed: "dashed", dotted: "dotted", double: "double" };
/** A border as it is said for each side. */
const line = (side: Element | null): string | null => {
  if (!side) return null;
  const kind = val(side) ?? "single";
  if (kind === "nil" || kind === "none") return "none";
  const width = Math.min(12, Math.max(0.25, Number(val(side, "sz") ?? 4) / 8 || 0.5));
  return `${pt(width)} ${LINES[kind] ?? "solid"} ${hex(val(side, "color")) ?? "#000000"}`;
};
const SERIF = /times|georgia|garamond|cambria|palatino|book|serif|roman|century/i;
const fontOf = (name: string | null | undefined) =>
  name && /^[\p{L}\p{N} ._-]{1,60}$/u.test(name)
    ? `'${name}', ${/courier|consolas|mono|menlo/i.test(name) ? "'Liberation Mono', Menlo, monospace" : SERIF.test(name) && !/sans/i.test(name) ? "'Liberation Serif', Georgia, 'DejaVu Serif', serif" : "'Carlito', 'Liberation Sans', Helvetica, Arial, 'DejaVu Sans', sans-serif"}`
    : null;
const written = (css: Css) => Object.entries(css).map(([name, value]) => `${name}:${value}`).join(";");
/** What is in one and not alike in the other. */
const beside = (css: Css, usual: Css): Css => Object.fromEntries(Object.entries(css).filter(([name, value]) => usual[name] !== value));
const escaped = (text: string) => text.replace(/[&<>"]/g, (one) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[one]!);
const lettersOf = (text: string) => text.replace(/\s/g, "").length;

/* Looks -------------------------------------------------------------------- */

/** Where a cell is in its table: the first row and others can have looks of their own. */
type TableStyle = { words: (Element | null)[]; lines: (Element | null)[]; cell: (Element | null)[] };

export class WordLooks {
  private readonly defaults: Element | null;
  private readonly usual: string | null;
  constructor(readonly file: WordFile) {
    this.defaults = kid(file.stylesDoc?.documentElement, "docDefaults");
    this.usual = file.defaultStyle();
  }

  private themed(which: string | null): string | null {
    if (!which || !this.file.theme) return null;
    return kid(all(this.file.theme, /major/i.test(which) ? "a:majorFont" : "a:minorFont")[0], "latin")?.getAttribute("typeface") || null;
  }

  private styleOf(p: Element | null): Element[] {
    return this.file.chain(val(at(p, "pPr", "pStyle")) ?? this.usual).map((one) => one.xml);
  }

  /** What words look like in a paragraph: by the run's own say, its style's, its paragraph's, and the file's. */
  words(run: Element | null, p: Element | null, table?: TableStyle): Css {
    const own = kid(run, "rPr");
    const sets = [own, ...this.file.chain(val(kid(own, "rStyle"))).map((one) => kid(one.xml, "rPr")), ...this.styleOf(p).map((one) => kid(one, "rPr")), ...(table?.words ?? []), at(this.defaults, "rPrDefault", "rPr")];
    const first = (name: string) => sets.map((one) => kid(one, name)).find((one) => one !== null) ?? null;
    const css: Css = {};
    const fonts = sets.map((one) => kid(one, "rFonts")).find((one) => val(one, "ascii") ?? val(one, "asciiTheme"));
    const font = fontOf(this.themed(val(fonts, "asciiTheme")) ?? val(fonts, "ascii"));
    if (font) css["font-family"] = font;
    const size = Number(val(first("sz")) ?? 20) / 2;
    if (size >= 1 && size <= 400) css["font-size"] = pt(size);
    css.color = hex(val(first("color"))) ?? "#000000";
    css["font-weight"] = isOn(first("b")) ? "700" : "400";
    css["font-style"] = isOn(first("i")) ? "italic" : "normal";
    const lines = [isOn(first("u")) ? "underline" : "", isOn(first("strike")) || isOn(first("dstrike")) ? "line-through" : ""].filter(Boolean).join(" ");
    if (lines) css["text-decoration"] = lines;
    if (isOn(first("caps"))) css["text-transform"] = "uppercase";
    else if (isOn(first("smallCaps"))) css["font-variant"] = "small-caps";
    const mark = MARKERS[val(first("highlight")) ?? ""] ?? hex(val(first("shd"), "fill"));
    if (mark) css["background-color"] = mark;
    const raised = val(first("vertAlign"));
    if (raised === "superscript" || raised === "subscript") css["vertical-align"] = raised === "superscript" ? "super" : "sub";
    const apart = twips(val(first("spacing")));
    if (apart) css["letter-spacing"] = pt(apart);
    if (isOn(first("vanish"))) css.display = "none";
    return css;
  }

  /** How a paragraph stands: its sides, its spaces, its lines. */
  lines(p: Element, table?: TableStyle, neighbours: { before?: Element | null; after?: Element | null } = {}): Css {
    const own = kid(p, "pPr");
    const numbered = this.levelOf(p);
    const sets = [own, ...(kid(own, "numPr") ? [kid(numbered, "pPr")] : []), ...this.styleOf(p).map((one) => kid(one, "pPr")), kid(numbered, "pPr"), ...(table?.lines ?? []), at(this.defaults, "pPrDefault", "pPr")];
    const first = (name: string) => sets.map((one) => kid(one, name)).find((one) => one !== null) ?? null;
    const said = (name: string, ...sides: string[]) => {
      for (const set of sets) for (const side of sides) if (val(kid(set, name), side) !== null) return val(kid(set, name), side);
      return null;
    };
    const css: Css = {};
    const style = (one: Element | null | undefined) => val(at(one, "pPr", "pStyle")) ?? this.usual;
    const isClose = (one: Element | null | undefined) => one && isOn(first("contextualSpacing")) && named(one) === "p" && style(one) === style(p);
    const auto = (side: string) => (["1", "true", "on"].includes(said("spacing", `${side}Autospacing`) ?? "") ? 14 : null);
    css["margin-top"] = pt(isClose(neighbours.before) ? 0 : (auto("before") ?? twips(said("spacing", "before")) ?? 0));
    css["margin-bottom"] = pt(isClose(neighbours.after) ? 0 : (auto("after") ?? twips(said("spacing", "after")) ?? 0));
    const height = Number(said("spacing", "line") ?? 240);
    const rule = said("spacing", "lineRule") ?? "auto";
    // Counted in the font's own lines, which are about a fifth taller than its letters.
    // "At least": the letters' own line where that is taller.
    const natural = rule === "atLeast" ? Math.max(height / 20, 1.19 * parseFloat(this.words(this.file.atomsOf(p).find((one) => one.run && one.text.trim())?.run ?? null, p, table)["font-size"] ?? "10")) : height / 20;
    css["line-height"] = rule === "auto" ? String(Math.round(Math.min(5, Math.max(0.5, height / 240)) * 119) / 100) : pt(Math.min(200, Math.max(1, natural)));
    css["text-align"] = { both: "justify", center: "center", distribute: "justify", end: "right", right: "right" }[val(first("jc")) ?? ""] ?? "left";
    css["margin-left"] = pt(twips(said("ind", "left", "start")) ?? 0);
    css["margin-right"] = pt(twips(said("ind", "right", "end")) ?? 0);
    // Whichever of the two is said nearest: a paragraph's own first line goes over its list's hanging one.
    const indents = sets.map((one) => kid(one, "ind")).find((one) => val(one, "hanging") !== null || val(one, "firstLine") !== null);
    const hanging = twips(val(indents, "hanging"));
    css["text-indent"] = pt(hanging !== null ? -hanging : (twips(val(indents, "firstLine")) ?? 0));
    const shade = hex(val(first("shd"), "fill"));
    if (shade) css["background-color"] = shade;
    const borders = first("pBdr");
    for (const side of ["top", "right", "bottom", "left"]) {
      const drawn = line(kid(borders, side));
      if (drawn && drawn !== "none") {
        css[`border-${side}`] = drawn;
        css[`padding-${side}`] = pt(Math.min(31, Number(val(kid(borders, side), "space") ?? 0) || 0));
      }
    }
    return css;
  }

  /** The level of the list a paragraph is an item of. */
  levelOf(p: Element): Element | null {
    const list = this.file.listOf(p);
    if (!list) return null;
    return kids(this.file.lists.get(this.file.nums.get(list.num) ?? "")).find((one) => named(one) === "lvl" && val(one, "ilvl") === String(list.level)) ?? null;
  }

  isNewPage(p: Element): boolean {
    return [kid(p, "pPr"), ...this.styleOf(p).map((one) => kid(one, "pPr"))].some((one) => kid(one, "pageBreakBefore") && isOn(kid(one, "pageBreakBefore")));
  }

  /** What a table's style says of a cell, the nearest first. */
  tableStyle(table: Element, row: number, rows: number, column: number, columns: number): TableStyle {
    const look = at(table, "tblPr", "tblLook");
    const bits = parseInt(val(look) ?? "04A0", 16) || 0;
    const is = (name: string, bit: number) => (val(look, name) !== null ? val(look, name) === "1" : (bits & bit) !== 0);
    const isFirst = row === 0 && is("firstRow", 0x20);
    const band = row - (is("firstRow", 0x20) ? 1 : 0);
    const names = [
      ...(isFirst ? ["firstRow"] : []),
      ...(row === rows - 1 && rows > 1 && is("lastRow", 0x40) ? ["lastRow"] : []),
      ...(column === 0 && is("firstColumn", 0x80) ? ["firstCol"] : []),
      ...(column === columns - 1 && is("lastColumn", 0x100) ? ["lastCol"] : []),
      ...(!isFirst && !is("noHBand", 0x200) ? [band % 2 ? "band2Horz" : "band1Horz"] : []),
    ];
    const chain = this.file.chain(val(at(table, "tblPr", "tblStyle"))).map((one) => one.xml);
    const sets = [...names.flatMap((name) => chain.flatMap((one) => kids(one).filter((each) => named(each) === "tblStylePr" && val(each, "type") === name))), ...chain];
    return { cell: sets.map((one) => kid(one, "tcPr")), lines: sets.map((one) => kid(one, "pPr")), words: sets.map((one) => kid(one, "rPr")) };
  }

  /** A cell's box: its sides, its colour, how much room is within. */
  box(table: Element, cell: Element, style: TableStyle, place: { row: number; rows: number; column: number; columns: number }): Css {
    const own = kid(cell, "tcPr");
    const chain = this.file.chain(val(at(table, "tblPr", "tblStyle"))).map((one) => kid(one.xml, "tblPr"));
    const tables = [kid(table, "tblPr"), ...chain];
    const css: Css = {};
    const edge = { bottom: place.row === place.rows - 1, left: place.column === 0, right: place.column + widthOf(cell) >= place.columns, top: place.row === 0 };
    for (const side of ["top", "right", "bottom", "left"] as const) {
      const old = side === "left" ? "start" : side === "right" ? "end" : side;
      const inside = side === "top" || side === "bottom" ? "insideH" : "insideV";
      const drawn = [own, ...style.cell].map((one) => line(kid(kid(one, "tcBorders"), side) ?? kid(kid(one, "tcBorders"), old))).find((one) => one !== null) ?? tables.map((one) => line(kid(kid(one, "tblBorders"), edge[side] ? side : inside) ?? (edge[side] ? kid(kid(one, "tblBorders"), old) : null))).find((one) => one !== null);
      css[`border-${side}`] = drawn ?? "none";
      const room = [kid(own, "tcMar"), ...tables.map((one) => kid(one, "tblCellMar"))].map((one) => twips(val(kid(one, side) ?? kid(one, old), "w"))).find((one) => one !== null);
      css[`padding-${side}`] = pt(room ?? (side === "left" || side === "right" ? 5.4 : 0));
    }
    const shade = [own, ...style.cell].map((one) => kid(one, "shd")).find((one) => one !== null);
    const fill = hex(val(shade, "fill"));
    css["background-color"] = fill ?? "transparent";
    const stands = val(kid(own, "vAlign"));
    css["vertical-align"] = stands === "center" ? "middle" : stands === "bottom" ? "bottom" : "top";
    return css;
  }

  columns(table: Element): number[] {
    const wide = kids(kid(table, "tblGrid")).filter((one) => named(one) === "gridCol").map((one) => twips(val(one, "w")) ?? 0);
    const sum = wide.reduce((all, one) => all + one, 0);
    return sum > 0 ? wide.map((one) => Math.round((one / sum) * 10_000) / 100) : [];
  }
}

const LIST_KINDS: Record<string, string> = { decimalZero: "decimal-leading-zero", lowerLetter: "lower-alpha", lowerRoman: "lower-roman", upperLetter: "upper-alpha", upperRoman: "upper-roman" };

/* The page on the web ------------------------------------------------------ */

/** What each kind of paragraph looks like on the page before anything is said of it (the web's look.ts draws these from WordLook). */
function usualLooks(looks: WordLooks, file: WordFile): (leaf: Leaf) => { lines: Css; words: Css } {
  const made = new Map<string, { lines: Css; words: Css }>();
  return (leaf) => {
    const id = /^h[1-3]$/.test(leaf.kind) ? file.styleNamed(`heading ${leaf.kind[1]}`) : null;
    const key = id ?? "";
    let found = made.get(key);
    if (!found) {
      const p = file.make("p");
      if (id) {
        const pPr = p.appendChild(file.make("pPr"));
        pPr.appendChild(file.make("pStyle", { val: id }));
      }
      found = { lines: looks.lines(p), words: looks.words(null, p) };
      made.set(key, found);
    }
    return found;
  };
}

function partOf(looks: WordLooks, elements: Element[], usual: { lines: Css; words: Css }, kind: string, table?: TableStyle, neighbours?: { before?: Element | null; after?: Element | null }): PartLook {
  const isItem = kind === "ul" || kind === "ol";
  const runs: { size: number; css: Css }[] = [];
  let size = 0;
  for (const p of elements) {
    for (const atom of looks.file.atomsOf(p)) {
      if (atom.span.keep || !atom.text.trim()) continue;
      size += lettersOf(atom.text);
      const last = runs.at(-1);
      const css = cssOf(looks, atom, p, table);
      if (last && last.css === css) last.size += lettersOf(atom.text);
      else runs.push({ css, size: lettersOf(atom.text) });
    }
  }
  // What most of its words look like is the paragraph's; the others are said one by one.
  const most = new Map<Css, number>();
  for (const one of runs) most.set(one.css, (most.get(one.css) ?? 0) + one.size);
  const main = [...most].sort((a, b) => b[1] - a[1])[0]?.[0] ?? looks.words(null, elements[0] ?? null, table);
  // Bold, slanted and struck through are the text's own: they change as it is edited.
  const said = (css: Css) => Object.fromEntries(Object.entries(css).filter(([name, value]) => !(name === "font-weight" && !kind.startsWith("h")) && name !== "font-style" && !(name === "text-decoration" && value === "line-through")));
  const stands = looks.lines(elements[0]!, table, neighbours);
  const lines = beside(stands, usual.lines);
  // The page's own lists set their items in.
  if (isItem || kind === "quote") for (const name of ["margin-left", "text-indent"]) delete lines[name];
  if (isItem) for (const name of ["margin-top", "margin-bottom"]) lines[name] = stands[name]!;
  if (elements.length > 1) for (const name of ["margin-top", "margin-bottom"]) delete lines[name];
  const { "background-color": _mark, "vertical-align": _raised, "text-decoration": _under, ...whole } = said(main);
  const css = written({ ...beside(whole, usual.words), ...lines });
  const words: [number, number, string][] = [];
  let from = 0;
  for (const run of runs) {
    const own = written(beside(said(run.css), { ...usual.words, ...whole }));
    if (own) {
      const last = words.at(-1);
      if (last && last[1] === from && last[2] === own) last[1] += run.size;
      else words.push([from, from + run.size, own]);
    }
    from += run.size;
  }
  return { size, ...(css ? { css } : {}), ...(words.length ? { words } : {}) };
}

const known = new WeakMap<WordLooks, Map<string, Css>>();
/** Runs alike share one answer: a file has thousands of them, and few kinds. */
function cssOf(looks: WordLooks, atom: Atom, p: Element, table?: TableStyle): Css {
  let kept = known.get(looks);
  if (!kept) known.set(looks, (kept = new Map()));
  let runKey = runKeys.get(atom.run ?? p);
  if (runKey === undefined) {
    const css = looks.words(atom.run, p, table);
    runKey = written(css);
    if (!kept.has(runKey)) kept.set(runKey, css);
    runKeys.set(atom.run ?? p, runKey);
  }
  return kept.get(runKey) ?? looks.words(atom.run, p, table);
}
const runKeys = new WeakMap<Element, string>();

/** How many rows down the cell at this place runs. */
function heightOf(rows: Element[], row: number, column: number): number {
  const cellAt = (r: number) => {
    let from = 0;
    for (const cell of cellsOf(rows[r] ?? null)) {
      if (from === column) return cell;
      from += widthOf(cell);
    }
    return null;
  };
  const own = cellAt(row);
  if (!own || !at(own, "tcPr", "vMerge")) return 1;
  let tall = 1;
  for (let under = cellAt(row + 1); under && isCovered(under); under = cellAt(row + tall)) tall += 1;
  return tall;
}

/** The words of its footnotes and endnotes, all after the text: what is printed has no way to put each at its page's foot. */
async function notesHtml(file: WordFile, from: Html, address: (path: string) => string): Promise<string> {
  let out = "";
  for (const kind of ["footnote", "endnote"] as const) {
    const told = (from.notes ?? []).filter((one) => one.kind === kind);
    const link = told.length ? kids(file.rels?.documentElement).find((one) => (one.getAttribute("Type") ?? "").endsWith(`/${kind}s`)) : null;
    const part = link ? await file.part(link.getAttribute("Id") ?? "") : null;
    for (const { id, number } of told) {
      const note = kids(part?.root).find((one) => val(one, "id") === id);
      if (!note || !part) continue;
      const html: Html = { counts: new Map(), looks: from.looks, note: number, picture: () => "", rels: part.rels };
      html.picture = (piece) => {
        const found = file.pictureIn(piece, part.rels);
        return found && address(found.path) ? imageHtml(address(found.path), found.width, found.height, sideOf(piece)) : "";
      };
      out += blocksHtml(kids(note), html);
    }
  }
  return out && `<div style="border-top:0.5pt solid #000;margin-top:18pt;width:144pt"></div>${out}`;
}

/** What each part of the document looks like on its page, and what is above and under every page. */
async function viewOf(file: WordFile, leaves: Leaf[], address: (name: string) => string): Promise<WordView> {
  const looks = new WordLooks(file);
  const usualOf = usualLooks(looks, file);
  const index = new Map(file.now.map((element, n) => [element, n]));
  const parts: PartLook[] = [];
  let isNew = false;
  let gap = 0;
  /** The blocks in their order, with those the text leaves out. */
  const visit = (nodes: Element[]) => {
    nodes.forEach((element, at_) => {
      const name = named(element);
      const n = index.get(element);
      if (name === "p") {
        const breaks = all(element, "w:br").filter((one) => val(one, "type") === "page");
        if (looks.isNewPage(element)) isNew = true;
        if (n === undefined) {
          const css = looks.lines(element);
          const words = looks.words(null, element);
          gap += parseFloat(css["line-height"]!) * (css["line-height"]!.endsWith("pt") ? 1 : parseFloat(words["font-size"] ?? "10")) + parseFloat(css["margin-top"]!) + parseFloat(css["margin-bottom"]!);
          if (breaks.length) [isNew, gap] = [true, 0];
        } else {
          const leaf = leaves[n]!;
          // A break before its first words starts the page with it; one after them, with the next.
          const letters = file.atomsOf(element);
          const broken = letters.findIndex((one) => one.node !== null && breaks.includes(one.node));
          const isBefore = broken >= 0 && !letters.slice(0, broken).some((one) => one.text.trim());
          const part = partOf(looks, [element], usualOf(leaf), leaf.kind, undefined, { after: nodes[at_ + 1], before: nodes[at_ - 1] });
          const level = leaf.kind === "ol" ? val(kid(looks.levelOf(element), "numFmt")) : null;
          parts[n] = { ...part, ...withGap(part, looks.lines(element), gap, isNew || isBefore), ...(level && LIST_KINDS[level] ? { list: LIST_KINDS[level] } : {}), ...(isNew || isBefore ? { isNew: true as const } : {}) };
          [isNew, gap] = [broken >= 0 && !isBefore, 0];
        }
        const section = val(at(element, "pPr", "sectPr", "type")) ?? "nextPage";
        if (at(element, "pPr", "sectPr") && section !== "continuous") isNew = true;
      } else if (name === "tbl" && n !== undefined) {
        const rows = kids(element).filter((one) => named(one) === "tr");
        const wide = Math.max(1, ...rows.map((row) => cellsOf(row).reduce((sum, cell) => sum + widthOf(cell), 0)));
        parts[n] = {
          cells: rows.map((row, r) => {
            let column = 0;
            return cellsOf(row).flatMap((cell) => {
              const style = looks.tableStyle(element, r, rows.length, column, wide);
              const tall = heightOf(rows, r, column);
              const box = looks.box(element, cell, style, { column, columns: wide, row: r + tall === rows.length ? rows.length - 1 : r, rows: rows.length });
              const ps = isCovered(cell) ? [] : cellParagraphs(cell);
              const part = ps.length ? partOf(looks, ps, { lines: {}, words: {} }, r ? "p" : "h", style) : { size: 0 };
              column += widthOf(cell);
              const under = { isUnder: true as const, size: 0 };
              if (isCovered(cell)) return Array.from({ length: widthOf(cell) }, () => under);
              return [{ ...part, box: written(box), ...(widthOf(cell) > 1 ? { wide: widthOf(cell) } : {}), ...(tall > 1 ? { tall } : {}) }, ...Array.from({ length: widthOf(cell) - 1 }, () => under)];
            });
          }),
          columns: looks.columns(element),
          size: lettersOf(textOf(leaves[n]!.rows!.flat(2).filter((span) => !span.keep))),
          ...(isNew ? { isNew: true as const } : {}),
          ...(gap ? { css: `margin-top:${pt(Math.min(600, gap))}` } : {}),
        };
        [isNew, gap] = [false, 0];
      } else if (name === "sdt") visit(kids(kid(element, "sdtContent")));
      else if (["customXml", "ins", "moveTo"].includes(name)) visit(kids(element));
    });
  };
  visit(kids(file.body));
  for (let n = 0; n < leaves.length; n += 1) parts[n] ??= { size: lettersOf(textOf(leaves[n]!.spans.filter((span) => !span.keep))) };
  return { parts, strips: await stripsOf(file, looks, address) };
}

function withGap(part: PartLook, lines: Css, gap: number, isNew: boolean): Pick<PartLook, "css"> {
  if (!gap && !isNew) return {};
  const space = Math.min(600, parseFloat(lines["margin-top"]!) + gap);
  return { css: [part.css?.replace(/(^|;)margin-top:[^;]*/, ""), `margin-top:${pt(space)}`].filter(Boolean).join(";").replace(/^;/, "") };
}

/* HTML --------------------------------------------------------------------- */

type Html = {
  looks: WordLooks;
  rels: Document | null;
  picture: (piece: Element) => string;
  counts: Map<string, number>;
  /** The notes told of so far, in order, and the number of the one being written out. */
  notes?: { kind: "endnote" | "footnote"; id: string; number: string }[];
  note?: string;
};

/** Whether a field gives the page's number, or how many there are. */
const FIELD = /^\s*(PAGE|NUMPAGES|SECTIONPAGES)\b/i;
const fieldHtml = (code: string, css: string) => `<span class="${/^\s*PAGE\b/i.test(code) ? "pageNumber" : "totalPages"}" style="${escaped(css)}"></span>`;

function paragraphHtml(p: Element, html: Html, table?: TableStyle, neighbours?: { before?: Element | null; after?: Element | null }): string {
  const { looks } = html;
  const atoms = looks.file.atomsOf(p);
  const css = looks.lines(p, table, neighbours);
  /** Its words between one tab and the next. */
  const stretches: string[] = [""];
  let open: { css: string; text: string } | null = null;
  const flush = () => {
    if (open?.text) stretches[stretches.length - 1] += `<span style="${escaped(open.css)}">${escaped(open.text)}</span>`;
    open = null;
  };
  let field: { code: string; shown: string } | null = null;
  let isAfter = false;
  const isBroken = { before: looks.isNewPage(p), after: false };
  const counted = new Set<Element>();
  for (const atom of atoms) {
    const name = atom.node ? named(atom.node) : "";
    const words = () => written(cssOf(looks, atom, p, table));
    const simple = atom.around.find((one) => named(one) === "fldSimple" && FIELD.test(val(one, "instr") ?? ""));
    if (simple) {
      if (!counted.has(simple)) {
        flush();
        stretches[stretches.length - 1] += fieldHtml(val(simple, "instr")!, words());
      }
      counted.add(simple);
      continue;
    }
    if (name === "fldChar") {
      const type = val(atom.node, "fldCharType");
      if (type === "begin") field = { code: "", shown: "" };
      else if (type === "end") {
        if (field && FIELD.test(field.code)) {
          flush();
          stretches[stretches.length - 1] += fieldHtml(field.code, field.shown || words());
        }
        field = null;
      }
      continue;
    }
    if (name === "instrText") {
      if (field) field.code += atom.node!.textContent ?? "";
      continue;
    }
    if (field && FIELD.test(field.code)) {
      field.shown ||= words();
      continue;
    }
    if (name === "br" && val(atom.node, "type") === "page") {
      isBroken[isAfter ? "after" : "before"] = true;
      continue;
    }
    if (name === "footnoteReference" || name === "endnoteReference") {
      flush();
      const kind = name === "endnoteReference" ? "endnote" : "footnote";
      const notes = (html.notes ??= []);
      // Numbered in the order they come, endnotes as Word does: i, ii, iii.
      const number = numeral(notes.filter((one) => one.kind === kind).length + 1, kind === "endnote" ? "lowerRoman" : "decimal");
      notes.push({ id: val(atom.node, "id") ?? "", kind, number });
      stretches[stretches.length - 1] += `<sup>${escaped(number)}</sup>`;
      continue;
    }
    if (html.note && (name === "footnoteRef" || name === "endnoteRef")) {
      flush();
      stretches[stretches.length - 1] += `<sup>${escaped(html.note)}</sup>`;
      continue;
    }
    if (atom.span.keep || (atom.node && ["AlternateContent", "drawing", "object", "pict"].includes(name))) {
      flush();
      stretches[stretches.length - 1] += html.picture(atom.node!);
      isAfter = true;
      continue;
    }
    if (atom.text === "\t") {
      flush();
      stretches.push("");
      continue;
    }
    if (!atom.text) continue;
    if (atom.text.trim()) isAfter = true;
    const look = words();
    if (open && open.css !== look) flush();
    open ??= { css: look, text: "" };
    open.text += atom.text;
  }
  flush();
  // Set apart by tabs: to the middle and the right in a line of three, by even steps in others.
  const stops = [kid(p, "pPr"), ...looks.file.chain(val(at(p, "pPr", "pStyle"))).map((one) => kid(one.xml, "pPr"))].flatMap((one) => kids(kid(one, "tabs"))).filter((one) => val(one) !== "clear");
  const isToSides = stretches.length > 1 && stretches.length <= 3 && stops.some((one) => ["center", "end", "right"].includes(val(one) ?? ""));
  let inside = stretches.join('<span style="display:inline-block;min-width:24pt"></span>');
  if (isToSides) {
    const leader = stops.some((one) => val(one, "leader") === "dot") ? "border-bottom:1pt dotted currentColor;margin:0 3pt 3pt;" : "";
    const [left, middle, right] = stretches.length === 3 ? stretches : [stretches[0], leader ? "" : null, stretches[1]];
    inside = `<span style="display:flex;text-indent:0"><span style="flex:${leader ? "none" : "1 1 0"}">${left}</span>${middle === null ? "" : `<span style="${leader ? `flex:1;${leader}` : "text-align:center"}">${middle}</span>`}<span style="flex:${leader ? "none" : "1 1 0"};text-align:right">${right}</span></span>`;
  }
  const label = labelOf(p, html);
  if (label) inside = `${label}${inside}`;
  if (!inside) inside = "<br>";
  const base = looks.words(null, p, table);
  const { "background-color": _mark, "text-decoration": _line, ...plain } = base;
  const kind = looks.file.kindOf(p);
  const tag = /^h[1-6]$/.test(kind) ? kind : "p";
  return `<${tag} style="${escaped(written({ ...plain, ...css, ...(isBroken.before ? { "break-before": "page" } : {}), ...(isBroken.after ? { "break-after": "page" } : {}), ...(tag !== "p" ? { "break-after": isBroken.after ? "page" : "avoid" } : {}) }))}">${inside}</${tag}>`;
}

const ROMAN: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
function numeral(n: number, kind: string | null): string {
  if (/Roman$/.test(kind ?? "")) {
    let left = Math.min(n, 4000);
    const made = ROMAN.map(([value, letters]) => {
      const times = Math.floor(left / value);
      left -= times * value;
      return letters.repeat(times);
    }).join("");
    return kind === "upperRoman" ? made.toUpperCase() : made;
  }
  if (/Letter$/.test(kind ?? "")) {
    const letter = String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.min(5, Math.floor((n - 1) / 26) + 1));
    return kind === "upperLetter" ? letter.toUpperCase() : letter;
  }
  return kind === "decimalZero" && n < 10 ? `0${n}` : String(n);
}
/** The number or sign before an item, or a numbered heading, as Word counts it. */
function labelOf(p: Element, { looks, counts }: Html): string {
  const list = looks.file.listOf(p);
  const level = list && looks.levelOf(p);
  if (!list || !level) return "";
  const abstract = looks.file.nums.get(list.num) ?? "";
  const levels = kids(looks.file.lists.get(abstract)).filter((one) => named(one) === "lvl");
  const levelAt = (n: number) => levels.find((one) => val(one, "ilvl") === String(n)) ?? null;
  const own = kids(looks.file.numbering?.documentElement).find((one) => named(one) === "num" && val(one, "numId") === list.num);
  const over = kids(own).filter((one) => named(one) === "lvlOverride").find((one) => val(one, "ilvl") === String(list.level));
  // Lists of one kind go on counting together, unless one says it starts again.
  const group = over && kid(over, "startOverride") ? `${abstract}/${list.num}` : abstract;
  const start = (n: number) => Number((n === list.level ? val(kid(over, "startOverride")) : null) ?? val(kid(levelAt(n), "start")) ?? 1) || 0;
  const at_ = (n: number) => `${group}:${n}`;
  counts.set(at_(list.level), counts.has(at_(list.level)) ? counts.get(at_(list.level))! + 1 : start(list.level));
  for (let deeper = list.level + 1; deeper < 9; deeper += 1) counts.delete(at_(deeper));
  const format = val(kid(level, "numFmt"));
  let text = val(kid(level, "lvlText")) ?? "";
  if (format === "bullet") text = /^[\u0020-\u024f\u2010-\u2bff]+$/.test(text) && !(text === "o") ? text : text === "o" ? "◦" : /[\uf0a7\uf06e]/.test(text) ? "▪" : /[\uf0fc]/.test(text) ? "✓" : /[\uf0d8]/.test(text) ? "➢" : "•";
  else text = text.replace(/%(\d)/g, (_, n: string) => numeral(counts.get(at_(Number(n) - 1)) ?? start(Number(n) - 1), Number(n) - 1 === list.level ? format : val(kid(levelAt(Number(n) - 1), "numFmt"))));
  if (!text) return "";
  const lines = looks.lines(p);
  const hanging = -parseFloat(lines["text-indent"] ?? "0");
  const base = looks.words(null, p);
  const bold = kid(kid(level, "rPr"), "b");
  const color = hex(val(kid(kid(level, "rPr"), "color")));
  return `<span style="${escaped(written({ display: "inline-block", "min-width": pt(hanging > 0 ? hanging : 18), "text-indent": "0", ...(bold && isOn(bold) ? { "font-weight": "700" } : {}), color: color ?? base.color! }))}">${escaped(text)}&nbsp;</span>`;
}

function tableHtml(table: Element, html: Html): string {
  const { looks } = html;
  const rows = kids(table).filter((one) => named(one) === "tr");
  const wide = Math.max(1, ...rows.map((row) => cellsOf(row).reduce((sum, cell) => sum + widthOf(cell), 0)));
  const columns = looks.columns(table);
  const width = kid(kid(table, "tblPr"), "tblW");
  const total = kids(kid(table, "tblGrid")).reduce((sum, one) => sum + (twips(val(one, "w")) ?? 0), 0);
  const isFull = val(width, "type") === "pct" && Number.parseFloat(val(width, "w") ?? "0") >= 4900;
  const stands = val(kid(kid(table, "tblPr"), "jc"));
  const css: Css = { "border-collapse": "collapse", "max-width": "100%", "table-layout": columns.length ? "fixed" : "auto", width: isFull || !total ? "100%" : pt(total), ...(stands === "center" ? { margin: "0 auto" } : stands === "right" || stands === "end" ? { "margin-left": "auto" } : { "margin-left": pt(twips(val(kid(kid(table, "tblPr"), "tblInd"), "w")) ?? 0) }) };
  const made = rows.map((row, r) => {
    let column = 0;
    const cells = cellsOf(row).map((cell) => {
      const from = column;
      column += widthOf(cell);
      if (isCovered(cell)) return "";
      const tall = heightOf(rows, r, from);
      const style = looks.tableStyle(table, r, rows.length, from, wide);
      const box = looks.box(table, cell, style, { column: from, columns: wide, row: r + tall - 1 === rows.length - 1 ? rows.length - 1 : r, rows: rows.length });
      return `<td${widthOf(cell) > 1 ? ` colspan="${widthOf(cell)}"` : ""}${tall > 1 ? ` rowspan="${tall}"` : ""} style="${escaped(written(box))}">${blocksHtml(kids(cell), html, style)}</td>`;
    });
    const height = kid(kid(row, "trPr"), "trHeight");
    const isHead = kid(kid(row, "trPr"), "tblHeader") !== null;
    return { html: `<tr style="break-inside:avoid;${height ? `height:${pt(twips(val(height)) ?? 0)}` : ""}">${cells.join("")}</tr>`, isHead };
  });
  const heads = made.findIndex((one) => !one.isHead);
  const top = heads < 0 ? 0 : heads;
  return `<table style="${escaped(written(css))}">${columns.length ? `<colgroup>${columns.map((one) => `<col style="width:${one}%">`).join("")}</colgroup>` : ""}${top ? `<thead>${made.slice(0, top).map((one) => one.html).join("")}</thead>` : ""}<tbody>${made.slice(top).map((one) => one.html).join("")}</tbody></table>`;
}

function blocksHtml(nodes: Element[], html: Html, table?: TableStyle): string {
  return nodes
    .map((element, n): string => {
      const name = named(element);
      if (name === "p") {
        const made = paragraphHtml(element, html, table, { after: nodes[n + 1], before: nodes[n - 1] });
        const section = at(element, "pPr", "sectPr");
        return section && (val(kid(section, "type")) ?? "nextPage") !== "continuous" ? `${made}<div style="break-after:page"></div>` : made;
      }
      if (name === "tbl") return tableHtml(element, html);
      if (name === "sdt") return blocksHtml(kids(kid(element, "sdtContent")), html, table);
      return ["customXml", "ins", "moveTo"].includes(name) ? blocksHtml(kids(element), html, table) : "";
    })
    .join("");
}

const imageHtml = (src: string, width: number, height: number, side: string | null) =>
  !src ? "" : `<img alt="" src="${escaped(src)}" style="width:${pt(width)};max-width:100%;${side === "right" ? "float:right;" : side === "center" ? "display:block;margin:0 auto;" : ""}vertical-align:bottom;aspect-ratio:${Math.round(width)}/${Math.max(1, Math.round(height))}">`;
/** Where a picture beside the words stands: only its side, not its exact place. */
const sideOf = (piece: Element) => (all(piece, "wp:anchor").length ? (all(piece, "wp:positionH")[0]?.getElementsByTagName("wp:align")[0]?.textContent ?? null) : null);
/** Words inside a drawn box. */
const boxHtml = (piece: Element, html: Html) => {
  const box = all(piece, "w:txbxContent")[0];
  return box ? `<span style="display:inline-block;max-width:100%">${blocksHtml(kids(box), html).replace(/<(\/?)(p|h[1-6])\b/g, "<$1span").replace(/<span style="/g, '<span style="').replace(/<\/span><span/g, "</span><br><span")}</span>` : "";
};

/** Pictures in headers and footers go by names of their own, after all those in the text. */
const STRIP_PICTURES = 90_000;
const SHOWN = /\.(png|jpe?g|gif|webp)$/i;
type Placed = { path: string; width: number; height: number };

async function stripsOf(file: WordFile, looks: WordLooks, address: (name: string, picture: Placed) => string): Promise<Strips> {
  const sections = all(file.body, "w:sectPr");
  const first = sections[0];
  if (!first) return {};
  const strips: Strips = {};
  let made = STRIP_PICTURES;
  const from = (name: string) => Math.max(0, Math.min(700, twips(val(kid(first, "pgMar"), name)) ?? 36));
  for (const [kind, name] of [["header", "headerReference"], ["footer", "footerReference"]] as const) {
    for (const type of ["default", "first", "even"] as const) {
      // One section says it, and those after it go on with it.
      const id = sections.map((section) => kids(section).find((one) => named(one) === name && (val(one, "type") ?? "default") === type)).find(Boolean);
      const part = id ? await file.part(id.getAttribute("r:id") ?? "") : null;
      if (!part) continue;
      const html: Html = { counts: new Map(), looks, picture: () => "", rels: part.rels };
      html.picture = (piece) => {
        const found = file.pictureIn(piece, part.rels);
        if (!found) return boxHtml(piece, html);
        made += 1;
        // Kinds a browser does not show are left out.
        return imageHtml(SHOWN.test(found.path) ? address(`word:${made}`, found) : "", found.width, found.height, sideOf(piece));
      };
      const drawn = blocksHtml(kids(part.root), html);
      const key = type === "default" ? kind : (`${type}${kind === "header" ? "Header" : "Footer"}` as const);
      if (/<img|class="|<span[^>]*>[^<]*\S/.test(drawn)) strips[key] = { from: from(kind), html: drawn };
    }
  }
  if (isOn(kid(first, "titlePg"))) strips.isFirstOwn = true;
  const settings = await file.zip.file(file.path.replace(/[^/]*$/, "settings.xml"))?.async("string");
  if (settings && /<w:evenAndOddHeaders(?!\s+w:val="(?:0|false)")[^>]*>/.test(settings)) strips.isEvenOwn = true;
  return strips;
}

/* What is asked for --------------------------------------------------------- */

/** Their file with the document as it is now in it, and what each of its parts is. */
async function opened(bytes: Uint8Array, body: string, images: DocumentImages = new Map()): Promise<{ file: WordFile; leaves: Leaf[] }> {
  const file = await WordFile.open(bytes);
  file.images = images;
  const read = baseline(file);
  if (!read) throw new WordError("That Word file cannot be written into.");
  const leaves = leavesOf(body);
  const isSame = leaves.length === read.leaves.length && leaves.every((leaf, n) => keyOf(leaf) === keyOf(read.leaves[n]!));
  if (isSame) file.now = file.placed.map((one) => one.element);
  else file.write(read.leaves, leaves);
  return { file, leaves };
}

/** How the document looks on its page. `address` is where a picture is shown from, by its name. */
export async function wordView(bytes: Uint8Array, body: string, address: (name: string) => string): Promise<WordView> {
  const { file, leaves } = await opened(bytes, body);
  return viewOf(file, leaves, address);
}

/** The pictures of a header or footer, by the names wordView gave them. */
export async function stripPicture(bytes: Uint8Array, name: string): Promise<{ bytes: Uint8Array; type: string } | null> {
  const file = await WordFile.open(bytes);
  let path: string | null = null;
  await stripsOf(file, new WordLooks(file), (one, picture) => {
    if (one === name) path = picture.path;
    return "";
  });
  const picture = path && (await file.zip.file(path)?.async("uint8array"));
  const type = picture && pictureType(picture);
  return picture && type ? { bytes: picture, type } : null;
}

/** The whole file as HTML to print, with what goes above and under its pages. Its pictures are in it. */
export async function wordHtml(bytes: Uint8Array, body: string, images?: DocumentImages): Promise<{ html: string; strips: Strips }> {
  const { file } = await opened(bytes, body, images);
  const looks = new WordLooks(file);
  const files = new Map<string, string>();
  for (const [path, entry] of Object.entries(file.zip.files)) {
    if (entry.dir || !/\/media\//.test(path)) continue;
    const picture = await entry.async("uint8array");
    const type = pictureType(picture);
    if (type) files.set(path, `data:${type};base64,${Buffer.from(picture).toString("base64")}`);
  }
  const html: Html = { counts: new Map(), looks, picture: () => "", rels: file.rels };
  html.picture = (piece) => {
    const found = file.pictureIn(piece, file.rels);
    const src = found && files.get(found.path);
    return src ? imageHtml(src, found.width, found.height, sideOf(piece)) : boxHtml(piece, html);
  };
  const words = blocksHtml(kids(file.body), html);
  return { html: `${words}${await notesHtml(file, html, (path) => files.get(path) ?? "")}`, strips: await stripsOf(file, looks, (_, picture) => files.get(picture.path) ?? "") };
}

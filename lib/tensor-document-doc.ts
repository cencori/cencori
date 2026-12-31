/**
 * An old Word file (.doc, Word 97 to 2003) made into a .docx, so that it is opened, changed and given
 * back as any other (lib/tensor-document-word.ts). Read here by Microsoft's published description of
 * the format ([MS-DOC], [MS-CFB], [MS-ODRAW]): its words, looks, styles, lists, tables, pictures,
 * footnotes, headers and footers. The numbers below are that description's names for things.
 */
import { inflateSync } from "node:zlib";

import JSZip from "jszip";

import { WordError } from "@/lib/tensor-document-word";

/** Whether these are an old Office file's first bytes. */
export const isOldWord = (bytes: Uint8Array): boolean => [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((one, n) => bytes[n] === one);
const DAMAGED = "That Word file could not be opened. It may be damaged.";
/** More than any real one has: a broken file can say it has millions. */
const MOST = 200_000;

/* The file within the file -------------------------------------------------- */

/** The document's own streams in a compound file, by name in small letters: not those of files put inside it. */
function streamsOf(bytes: Uint8Array): Map<string, Buffer> {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sector = 1 << file.readUInt16LE(30);
  const small = 1 << file.readUInt16LE(32);
  const cutoff = file.readUInt32LE(56);
  if (![512, 4096].includes(sector) || small !== 64) throw new WordError(DAMAGED);
  const at = (n: number) => (n + 1) * sector;
  const count = Math.ceil(file.length / sector);
  const fats: number[] = [];
  for (let n = 0; n < 109; n += 1) fats.push(file.readUInt32LE(76 + 4 * n));
  for (let next = file.readUInt32LE(68), left = count; next < 0xfffffffa && left > 0 && at(next) + sector <= file.length; left -= 1) {
    for (let n = 0; n < sector / 4 - 1; n += 1) fats.push(file.readUInt32LE(at(next) + 4 * n));
    next = file.readUInt32LE(at(next) + sector - 4);
  }
  const fat: number[] = [];
  for (const one of fats) if (one < 0xfffffffa && at(one) + sector <= file.length) for (let n = 0; n < sector / 4; n += 1) fat.push(file.readUInt32LE(at(one) + 4 * n));
  const chain = (first: number, table: number[]) => {
    const out: number[] = [];
    for (let next = first; next < 0xfffffffa && out.length <= table.length; next = table[next] ?? 0xffffffff) out.push(next);
    return out;
  };
  const read = (first: number) => Buffer.concat(chain(first, fat).map((one) => file.subarray(at(one), at(one) + sector)));
  const folder = read(file.readUInt32LE(48));
  const fatSmall = read(file.readUInt32LE(60));
  const smalls = Array.from({ length: fatSmall.length >> 2 }, (_, n) => fatSmall.readUInt32LE(4 * n));
  const root = folder.length >= 128 ? read(folder.readUInt32LE(116)) : Buffer.alloc(0);
  const out = new Map<string, Buffer>();
  // Each entry names the one before it, the one after it, and the first inside it. Only the root's own are wanted.
  const left = folder.length >= 128 ? [folder.readUInt32LE(76)] : [];
  const seen = new Set<number>();
  while (left.length) {
    const entry = left.pop()!;
    const from = entry * 128;
    if (seen.has(entry) || from + 128 > folder.length) continue;
    seen.add(entry);
    left.push(folder.readUInt32LE(from + 68), folder.readUInt32LE(from + 72));
    if (folder[from + 66] !== 2) continue;
    const name = folder.toString("utf16le", from, from + Math.max(0, Math.min(64, folder.readUInt16LE(from + 64)) - 2)).toLowerCase();
    const size = folder.readUInt32LE(from + 120);
    const first = folder.readUInt32LE(from + 116);
    const all = size < cutoff ? Buffer.concat(chain(first, smalls).map((one) => root.subarray(one * small, (one + 1) * small))) : read(first);
    out.set(name, all.subarray(0, size));
  }
  return out;
}

/* Changes of look ("sprm") --------------------------------------------------- */

/** A list of settings, each a number that says which, and what it is set to. */
type Settings = Map<number, Buffer>;
const SIZES = [1, 1, 2, 4, 2, 2, 0, 3];
function settingsOf(list: Buffer, into: Settings = new Map()): Settings {
  for (let at = 0; at + 2 < list.length + 1 && at + 2 <= list.length; ) {
    const which = list.readUInt16LE(at);
    at += 2;
    let size = SIZES[which >> 13]!;
    if (!size) {
      if (which === 0xd608) {
        if (at + 2 > list.length) break;
        size = list.readUInt16LE(at) + 1;
      } else size = (list[at] ?? 0) + 1;
    }
    if (at + size > list.length) break;
    into.set(which, list.subarray(at, at + size));
    at += size;
  }
  return into;
}
const byte = (settings: Settings, which: number) => settings.get(which)?.[0];
const word = (settings: Settings, ...which: number[]) => {
  for (const one of which) if (settings.has(one)) return settings.get(one)!.readInt16LE(0);
  return undefined;
};

/* Making XML ----------------------------------------------------------------- */

const escaped = (text: string) => text.replace(/[&<>"]/g, (one) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[one]!).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");
const tag = (name: string, value: string | number) => `<w:${name} w:val="${escaped(String(value))}"/>`;
const ICO = ["", "000000", "0000FF", "00FFFF", "00FF00", "FF00FF", "FF0000", "FFFF00", "FFFFFF", "000080", "008080", "008000", "800080", "800000", "808000", "808080", "C0C0C0"];
const HIGHLIGHTS = ["", "black", "blue", "cyan", "green", "magenta", "red", "yellow", "white", "darkBlue", "darkCyan", "darkGreen", "darkMagenta", "darkRed", "darkYellow", "darkGray", "lightGray"];
const UNDERLINES: Record<number, string> = { 1: "single", 2: "words", 3: "double", 4: "dotted", 6: "thick", 7: "dash", 9: "dotDash", 10: "dotDotDash", 11: "wave" };
const LINE_KINDS: Record<number, string> = { 1: "single", 2: "thick", 3: "double", 5: "single", 6: "dotted", 7: "dashed", 8: "dotDash", 9: "dotDotDash", 10: "triple", 22: "dashSmallGap" };
/** Red, green, blue, and whether it is said at all. */
const colorOf = (four: Buffer | undefined) => (four && four.length >= 4 && four[3] !== 0xff ? four.subarray(0, 3).toString("hex").toUpperCase() : null);

/** A border, in the older way of four bytes or the newer of eight. */
function borderXml(side: string, brc: Buffer | undefined): string {
  if (!brc || brc.length < 4) return "";
  const isNew = brc.length >= 8;
  const [width, kind] = isNew ? [brc[4]!, brc[5]!] : [brc[0]!, brc[1]!];
  if (kind === 0xff || width === 0xff) return "";
  if (!kind) return `<w:${side} w:val="nil"/>`;
  const color = isNew ? colorOf(brc) : ICO[brc[2]!];
  return `<w:${side} w:val="${LINE_KINDS[kind] ?? "single"}" w:sz="${Math.max(2, width)}" w:space="${(isNew ? brc[6]! : brc[3]!) & 0x1f}" w:color="${color || "auto"}"/>`;
}
/** A shade: the newer way says its colours, the older gives their numbers. */
function shadeOf(shd: Buffer | undefined, isOld: boolean): string | null {
  if (!shd) return null;
  if (isOld) {
    const said = shd.readUInt16LE(0);
    if (said === 0xffff) return null;
    const [front, back, pattern] = [said & 31, (said >> 5) & 31, said >> 10];
    // A solid pattern is all front; the dotted ones a grey of it.
    if (pattern === 1) return ICO[front] || "000000";
    const share = [0, 1, 0.05, 0.1, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 0.75, 0.8, 0.9][pattern] ?? 0;
    if (share && !front && !back) return Math.round(255 * (1 - share)).toString(16).padStart(2, "0").toUpperCase().repeat(3);
    return ICO[back] || null;
  }
  const pattern = shd.length >= 10 ? shd.readUInt16LE(8) : 0;
  const front = colorOf(shd.subarray(0, 4));
  return pattern === 1 ? (front ?? "000000") : colorOf(shd.subarray(4, 8));
}
const shadeXml = (fill: string | null) => (fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : "");

type Style = { istd: number; kind: number; name: string; base: number; para: Settings; char: Settings };

class OldWord {
  private readonly doc: Buffer;
  private readonly table: Buffer;
  private readonly data: Buffer;
  private readonly fonts: string[] = [];
  private readonly styles = new Map<number, Style>();
  /** The whole text, every story of it one after the other, and where each letter is in the file. */
  private text = "";
  private readonly pieces: Piece[] = [];
  private readonly chars: { from: number; to: number; list: Buffer }[] = [];
  private readonly paras: { from: number; to: number; istd: number; list: Buffer }[] = [];
  private readonly lengths: { main: number; notes: number; heads: number; comments: number; ends: number; boxes: number; headBoxes: number };
  readonly zip = new JSZip();
  private rels: { id: string; type: string; target: string }[] = [];
  private readonly types = new Set<string>();
  private made = 0;
  private readonly notes: { name: "endnote" | "footnote"; ids: Map<number, number>; bodies: string[] }[] = [];

  constructor(streams: Map<string, Buffer>) {
    const doc = streams.get("worddocument");
    if (!doc || doc.length < 12) throw new WordError("That is not a Word file Tensor can open.");
    if (doc.readUInt16LE(0) === 0xa5dc || (doc.readUInt16LE(0) === 0xa5ec && doc.readUInt16LE(2) < 0xc1)) throw new WordError("That file was saved by a Word from before 1997. Open it in Word, save it as .docx, and send that.");
    const flags = doc.readUInt16LE(10);
    if (flags & 0x100) throw new WordError("That Word file has a password. Save it again without one and send it.");
    if (doc.readUInt16LE(0) !== 0xa5ec || doc.length < 0x1aa) throw new WordError(DAMAGED);
    this.doc = doc;
    this.table = streams.get(flags & 0x200 ? "1table" : "0table") ?? Buffer.alloc(0);
    this.data = streams.get("data") ?? Buffer.alloc(0);
    const long = (at: number) => Math.max(0, doc.readInt32LE(at));
    this.lengths = { boxes: long(0x64), comments: long(0x5c), ends: long(0x60), headBoxes: long(0x68), heads: long(0x54), main: long(0x4c), notes: long(0x50) };
    this.readText();
    this.readFonts();
    this.readStyles();
    this.readLooks(12, this.chars);
    this.readLooks(13, this.paras);
  }

  /** One of the parts the file's head points to. */
  private part(index: number): Buffer {
    const at = 0x9a + 8 * index;
    if (at + 8 > this.doc.length) return Buffer.alloc(0);
    const [from, size] = [this.doc.readUInt32LE(at), this.doc.readUInt32LE(at + 4)];
    return from + size <= this.table.length ? this.table.subarray(from, from + size) : Buffer.alloc(0);
  }
  /** Places in the text, and what is said of each. */
  private places(index: number, size: number): { at: number[]; data: Buffer[] } {
    const part = this.part(index);
    const count = Math.max(0, Math.floor((part.length - 4) / (4 + size)));
    return { at: Array.from({ length: part.length >= 4 ? count + 1 : 0 }, (_, n) => part.readUInt32LE(4 * n)), data: Array.from({ length: count }, (_, n) => part.subarray(4 * (count + 1) + size * n, 4 * (count + 1) + size * (n + 1))) };
  }

  private readText(): void {
    const clx = this.part(33);
    const more: Buffer[] = [];
    let at = 0;
    while (clx[at] === 1 && at + 3 <= clx.length) {
      const size = clx.readUInt16LE(at + 1);
      more.push(clx.subarray(at + 3, at + 3 + size));
      at += 3 + size;
    }
    if (clx[at] !== 2) throw new WordError(DAMAGED);
    const list = clx.subarray(at + 5, at + 5 + clx.readUInt32LE(at + 1));
    const count = Math.floor((list.length - 4) / 12);
    const old = new TextDecoder("windows-1252");
    const out: string[] = [];
    let length = 0;
    for (let n = 0; n < Math.min(count, MOST); n += 1) {
      const [from, to] = [list.readUInt32LE(4 * n), list.readUInt32LE(4 * n + 4)];
      const said = 4 * (count + 1) + 8 * n;
      const place = list.readUInt32LE(said + 2);
      const isByte = (place & 0x40000000) !== 0;
      const start = isByte ? (place & 0x3fffffff) >>> 1 : place & 0x3fffffff;
      const end = start + (to - from) * (isByte ? 1 : 2);
      if (to < from || from !== length || end > this.doc.length) throw new WordError(DAMAGED);
      const letters = this.doc.subarray(start, end);
      out.push(isByte ? old.decode(letters) : letters.toString("utf16le"));
      length = to;
      const prm = list.readUInt16LE(said + 6);
      this.pieces.push({ at: start, from, isByte, more: prm & 1 ? (more[prm >> 1] ?? null) : null, to });
    }
    this.text = out.join("");
  }

  private readFonts(): void {
    const part = this.part(15);
    if (part.length < 4) return;
    for (let at = 4, n = 0; n < part.readUInt16LE(0) && at + 40 < part.length; n += 1) {
      const size = part[at]! + 1;
      this.fonts.push(part.toString("utf16le", at + 40, at + size).split("\0")[0]!);
      at += size;
    }
  }

  private readStyles(): void {
    const part = this.part(1);
    if (part.length < 22) return;
    const [head, count, base] = [part.readUInt16LE(0), part.readUInt16LE(2), part.readUInt16LE(4)];
    for (let at = 2 + head, istd = 0; istd < count && at + 2 <= part.length; istd += 1) {
      const size = part.readUInt16LE(at);
      const std = part.subarray(at + 2, at + 2 + size);
      at += 2 + size;
      if (size < base + 4 || std.length < base + 4) continue;
      const sti = std.readUInt16LE(0) & 0xfff;
      const [kind, from] = [std.readUInt16LE(2) & 15, std.readUInt16LE(2) >> 4];
      const letters = std.readUInt16LE(base);
      const given = std.toString("utf16le", base + 2, base + 2 + 2 * letters).split(",")[0]!;
      const style: Style = { base: from, char: new Map(), istd, kind, name: sti === 0 ? "Normal" : sti >= 1 && sti <= 9 ? `heading ${sti}` : sti === 62 ? "Title" : given || `Style ${istd}`, para: new Map() };
      let next = base + 2 + 2 * letters + 2;
      const settings = () => {
        next += next % 2;
        if (next + 2 > std.length) return Buffer.alloc(0);
        const long = std.readUInt16LE(next);
        const found = std.subarray(next + 2, next + 2 + long);
        next += 2 + long;
        return found;
      };
      if (kind === 1) settingsOf(settings().subarray(2), style.para);
      if (kind === 1 || kind === 2) settingsOf(settings(), style.char);
      this.styles.set(istd, style);
    }
  }

  /** The looks of letters or paragraphs: pages of 512 bytes, each with a stretch of the file. */
  private readLooks(index: 12 | 13, into: { from: number; to: number; istd?: number; list: Buffer }[]): void {
    const { data } = this.places(index, 4);
    for (const one of data) {
      const start = (one.readUInt32LE(0) & 0x3fffff) * 512;
      const page = this.doc.subarray(start, start + 512);
      if (page.length < 512) continue;
      const count = page[511]!;
      const wide = index === 12 ? 1 : 13;
      if (4 * (count + 1) + wide * count > 511) continue;
      for (let n = 0; n < count; n += 1) {
        const [from, to] = [page.readUInt32LE(4 * n), page.readUInt32LE(4 * n + 4)];
        const at = 2 * page[4 * (count + 1) + wide * n]!;
        if (index === 12) into.push({ from, list: at ? page.subarray(at + 1, at + 1 + page[at]!) : Buffer.alloc(0), to });
        else {
          const size = page[at]!;
          const said = size ? page.subarray(at + 1, at + 2 * size) : page.subarray(at + 2, at + 2 + 2 * page[at + 1]!);
          into.push({ from, istd: said.length >= 2 && at ? said.readUInt16LE(0) : 0, list: at ? said.subarray(2) : Buffer.alloc(0), to });
        }
      }
    }
    into.sort((a, b) => a.from - b.from);
  }
  private found<T extends { from: number; to: number }>(all: T[], at: number): T | null {
    let [low, high] = [0, all.length - 1];
    while (low <= high) {
      const middle = (low + high) >> 1;
      const one = all[middle]!;
      if (at < one.from) high = middle - 1;
      else if (at >= one.to) low = middle + 1;
      else return one;
    }
    return null;
  }
  /** Where a letter of the text is in the file. */
  private placeOf(cp: number): { at: number; piece: Piece } | null {
    const piece = this.found(this.pieces, cp);
    return piece ? { at: piece.at + (cp - piece.from) * (piece.isByte ? 1 : 2), piece } : null;
  }

  /* Looks ------------------------------------------------------------------- */

  private styleSettings(istd: number, which: "char" | "para"): Settings {
    const out: Settings = new Map();
    const chain: Style[] = [];
    for (let style = this.styles.get(istd); style && !chain.includes(style); style = this.styles.get(style.base)) chain.unshift(style);
    for (const one of chain) for (const [key, value] of one[which]) out.set(key, value);
    return out;
  }

  private runXml(settings: Settings, paragraph: number, isStyle = false): string {
    const styled = isStyle ? null : this.styleSettings(paragraph, "char");
    const toggle = (which: number, ...names: string[]) => {
      const said = byte(settings, which);
      if (said === undefined) return "";
      const isOn = said === 0x81 ? !(styled && byte(styled, which) === 1) : said === 0x80 ? styled && byte(styled, which) === 1 : said === 1;
      return names.map((name) => (isOn ? `<w:${name}/>` : `<w:${name} w:val="0"/>`)).join("");
    };
    const style = word(settings, 0x4a30);
    const font = this.fonts[word(settings, 0x4a4f) ?? -1];
    const wide = this.fonts[word(settings, 0x4a51) ?? -1];
    const size = word(settings, 0x4a43);
    const color = settings.has(0x6870) ? (colorOf(settings.get(0x6870)) ?? "auto") : settings.has(0x2a42) ? ICO[byte(settings, 0x2a42)!] || "auto" : null;
    const under = byte(settings, 0x2a3e);
    const raised = byte(settings, 0x2a48);
    const apart = word(settings, 0x8840);
    return [
      !isStyle && style !== undefined && style !== 10 && this.styles.get(style)?.kind === 2 ? tag("rStyle", `s${style}`) : "",
      font || wide ? `<w:rFonts${font ? ` w:ascii="${escaped(font)}"` : ""}${wide ? ` w:hAnsi="${escaped(wide)}" w:cs="${escaped(wide)}"` : ""}/>` : "",
      toggle(0x0835, "b", "bCs"),
      toggle(0x0836, "i", "iCs"),
      toggle(0x083b, "caps"),
      toggle(0x083a, "smallCaps"),
      toggle(0x0837, "strike"),
      toggle(0x2a53, "dstrike"),
      toggle(0x083c, "vanish"),
      color ? tag("color", color) : "",
      apart ? tag("spacing", apart) : "",
      size && size > 1 ? `${tag("sz", size)}${tag("szCs", size)}` : "",
      HIGHLIGHTS[byte(settings, 0x2a0c) ?? 0] ? tag("highlight", HIGHLIGHTS[byte(settings, 0x2a0c)!]!) : "",
      under !== undefined ? tag("u", under ? (UNDERLINES[under] ?? "single") : "none") : "",
      shadeXml(settings.has(0xca71) ? shadeOf(settings.get(0xca71)!.subarray(1), false) : shadeOf(settings.get(0x4866), true)),
      raised === 1 ? tag("vertAlign", "superscript") : raised === 2 ? tag("vertAlign", "subscript") : "",
    ].join("");
  }

  private lineXml(settings: Settings, istd: number | null, section = ""): string {
    const flag = (which: number, name: string) => (byte(settings, which) === undefined ? "" : byte(settings, which) ? `<w:${name}/>` : `<w:${name} w:val="0"/>`);
    const list = word(settings, 0x460b);
    const level = byte(settings, 0x260a) ?? 0;
    const numbers = list === undefined ? "" : list > 0 && list < 2047 && level < 9 ? `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${list}"/></w:numPr>` : list === 0 ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr>' : "";
    const sides = [["top", 0xc64e, 0x6424], ["left", 0xc64f, 0x6425], ["bottom", 0xc650, 0x6426], ["right", 0xc651, 0x6427]] as const;
    const borders = sides.map(([side, now, old]) => borderXml(side, settings.has(now) ? settings.get(now)!.subarray(1) : settings.get(old))).join("");
    const [before, after, line] = [word(settings, 0xa413), word(settings, 0xa414), settings.get(0x6412)];
    const height = line?.readInt16LE(0);
    const spacing = [
      before !== undefined ? ` w:before="${before & 0xffff}"` : "",
      after !== undefined ? ` w:after="${after & 0xffff}"` : "",
      height ? ` w:line="${Math.abs(height)}" w:lineRule="${line!.readInt16LE(2) ? "auto" : height < 0 ? "exact" : "atLeast"}"` : "",
    ].join("");
    const [left, right, first] = [word(settings, 0x845e, 0x840f), word(settings, 0x845d, 0x840e), word(settings, 0x8460, 0x8411)];
    const indent = [left !== undefined ? ` w:left="${left}"` : "", right !== undefined ? ` w:right="${right}"` : "", first !== undefined ? (first < 0 ? ` w:hanging="${-first}"` : ` w:firstLine="${first}"`) : ""].join("");
    const stands = byte(settings, 0x2461) ?? byte(settings, 0x2403);
    const outline = byte(settings, 0x2640);
    return [
      istd ? tag("pStyle", `s${istd}`) : "",
      flag(0x2406, "keepNext"),
      flag(0x2405, "keepLines"),
      flag(0x2407, "pageBreakBefore"),
      numbers,
      borders ? `<w:pBdr>${borders}</w:pBdr>` : "",
      shadeXml(settings.has(0xc64d) ? shadeOf(settings.get(0xc64d)!.subarray(1), false) : shadeOf(settings.get(0x442d), true)),
      this.tabsXml(settings.get(0xc60d) ?? settings.get(0xc615)),
      spacing ? `<w:spacing${spacing}/>` : "",
      indent ? `<w:ind${indent}/>` : "",
      flag(0x246d, "contextualSpacing"),
      stands !== undefined ? tag("jc", ["left", "center", "right", "both", "distribute"][stands] ?? "left") : "",
      outline !== undefined && outline < 9 ? tag("outlineLvl", outline) : "",
      section,
    ].join("");
  }

  private tabsXml(said: Buffer | undefined): string {
    if (!said || said.length < 3 || said[0] === 255) return "";
    const gone = said[1]!;
    // The older list has only the places to clear; both then have those to add.
    const at = [2 + 2 * gone, 2 + 4 * gone].find((one) => said[one] !== undefined && one + 1 + 3 * said[one]! === said.length);
    if (at === undefined) return "";
    const count = said[at]!;
    const tabs = Array.from({ length: count }, (_, n) => {
      const kind = said[at + 1 + 2 * count + n]!;
      return `<w:tab w:val="${["left", "center", "right", "decimal", "bar"][kind & 7] ?? "left"}"${(kind >> 3) & 7 ? ` w:leader="${["", "dot", "hyphen", "underscore", "heavy", "middleDot"][(kind >> 3) & 7] ?? "dot"}"` : ""} w:pos="${said.readInt16LE(at + 1 + 2 * n)}"/>`;
    });
    return tabs.length ? `<w:tabs>${tabs.join("")}</w:tabs>` : "";
  }

  /* Pictures ------------------------------------------------------------------ */

  /** The picture among these drawing records: PNG or JPEG as it is, the older kinds unpacked. */
  private blipOf(records: Buffer, deep = 0): { bytes: Buffer; extension: string } | null {
    for (let at = 0; at + 8 <= records.length; ) {
      const [ver, kind, size] = [records.readUInt16LE(at), records.readUInt16LE(at + 2), records.readUInt32LE(at + 4)];
      const inside = records.subarray(at + 8, Math.min(records.length, at + 8 + size));
      let found: { bytes: Buffer; extension: string } | null = null;
      if (deep > 6) return null;
      if ((ver & 15) === 15) found = this.blipOf(inside, deep + 1);
      else if (kind === 0xf007) {
        const place = inside.length >= 36 ? inside.readUInt32LE(28) : 0;
        found = this.blipOf(inside.subarray(36 + (inside[33] ?? 0)), deep + 1) ?? (place && place < this.doc.length ? this.blipOf(this.doc.subarray(place, place + 8 + (this.doc.length >= place + 8 ? this.doc.readUInt32LE(place + 4) : 0)), deep + 1) : null);
      } else if (kind === 0xf01e || kind === 0xf01d || kind === 0xf02a) {
        const sign = kind === 0xf01e ? Buffer.from([0x89, 0x50, 0x4e, 0x47]) : Buffer.from([0xff, 0xd8, 0xff]);
        const start = inside.subarray(0, 64).indexOf(sign);
        if (start >= 0) found = { bytes: inside.subarray(start), extension: kind === 0xf01e ? "png" : "jpeg" };
      } else if (kind === 0xf01a || kind === 0xf01b) {
        const head = (ver >> 4) & 1 ? 32 : 16;
        try {
          const packed = inside.subarray(head + 34);
          found = { bytes: inside[head + 32] === 0 ? inflateSync(packed, { maxOutputLength: 40_000_000 }) : packed, extension: kind === 0xf01a ? "emf" : "wmf" };
        } catch {
          found = null;
        }
      }
      if (found) return found;
      at += 8 + size;
      if (!size && !kind) break;
    }
    return null;
  }

  private pictureXml(blip: { bytes: Buffer; extension: string }, width: number, height: number): string {
    if (!(width > 0) || !(height > 0)) return "";
    this.made += 1;
    const [id, name] = [`rIdP${this.made}`, `picture${this.made}.${blip.extension}`];
    this.zip.file(`word/media/${name}`, blip.bytes);
    this.types.add(blip.extension);
    this.rels.push({ id, target: `media/${name}`, type: "image" });
    const size = `cx="${Math.round(width * 635)}" cy="${Math.round(height * 635)}"`;
    return `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent ${size}/><wp:docPr id="${this.made}" name="Picture ${this.made}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${this.made}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
  }

  /** A picture among the words: what is said of it is in the file's own store of data. */
  private inlineXml(at: number): string {
    const data = this.data;
    if (at < 0 || at + 68 > data.length) return "";
    const size = data.readInt32LE(at);
    const head = data.readUInt16LE(at + 4);
    if (size <= head || at + size > data.length || head < 44) return "";
    const [width, height] = [data.readInt16LE(at + 28) * (data.readUInt16LE(at + 32) / 1000 || 1), data.readInt16LE(at + 30) * (data.readUInt16LE(at + 34) / 1000 || 1)];
    let start = at + head;
    if (data.readInt16LE(at + 6) === 0x66) start += 1 + (data[start] ?? 0);
    const blip = this.blipOf(data.subarray(start, at + size));
    return blip ? this.pictureXml(blip, width, height) : "";
  }

  private drawn: Drawn | null = null;
  /** The shapes that stand beside the words: which picture each holds, and which box of words. */
  private shapes(): Drawn {
    if (this.drawn) return this.drawn;
    const out: Drawn = { shapes: new Map(), store: [] };
    const walk = (records: Buffer, deep: number, shape: { id: number; picture: number; box: number } | null) => {
      for (let at = 0; at + 8 <= records.length; ) {
        const [ver, kind, size] = [records.readUInt16LE(at), records.readUInt16LE(at + 2), records.readUInt32LE(at + 4)];
        const inside = records.subarray(at + 8, Math.min(records.length, at + 8 + size));
        if (kind === 0xf004) {
          const one = { box: 0, id: 0, picture: 0 };
          walk(inside, deep + 1, one);
          if (one.id) out.shapes.set(one.id, one);
        } else if (kind === 0xf007) out.store.push(records.subarray(at, Math.min(records.length, at + 8 + size)));
        else if (kind === 0xf00a && shape && inside.length >= 4) shape.id = inside.readUInt32LE(0);
        else if (kind === 0xf00b && shape)
          for (let n = 0; n < ver >> 4 && 6 * n + 6 <= inside.length; n += 1) {
            const [which, value] = [inside.readUInt16LE(6 * n) & 0x3fff, inside.readUInt32LE(6 * n + 2)];
            if (which === 0x104) shape.picture = value;
            if (which === 0x80) shape.box = value >>> 16;
          }
        else if ((ver & 15) === 15 && deep < 8) walk(inside, deep + 1, shape);
        at += 8 + size;
      }
    };
    const part = this.part(50);
    if (part.length > 8) {
      const first = 8 + part.readUInt32LE(4);
      walk(part.subarray(0, first), 0, null);
      // Each drawing after it is told by a byte: the text's, or the headers'.
      for (let at = first; at + 9 <= part.length; ) {
        const size = 9 + part.readUInt32LE(at + 5);
        walk(part.subarray(at + 1, at + size), 0, null);
        at += size;
      }
    }
    return (this.drawn = out);
  }

  /** What stands at a mark for a shape: its picture, and the words of its box for after the paragraph. */
  private shapeXml(cp: number, story: Story): { run: string; after: string } {
    const none = { after: "", run: "" };
    const isHead = story.name === "heads";
    const { at, data } = this.places(isHead ? 41 : 40, 26);
    const spa = data[at.indexOf(cp - story.from)];
    if (!spa) return none;
    const { shapes, store } = this.shapes();
    const shape = shapes.get(spa.readUInt32LE(0));
    if (!shape) return none;
    const [left, top, right, bottom] = [4, 8, 12, 16].map((one) => spa.readInt32LE(one)) as [number, number, number, number];
    const record = store[shape.picture - 1];
    const blip = record ? this.blipOf(record) : null;
    let after = "";
    if (shape.box) {
      const boxes = this.places(isHead ? 59 : 56, 22).at;
      const { boxes: main, comments, ends, heads, main: body, notes } = this.lengths;
      const start = body + notes + heads + comments + ends + (isHead ? main : 0);
      const [from, to] = [boxes[shape.box - 1], boxes[shape.box]];
      if (from !== undefined && to !== undefined && to > from) after = this.storyXml({ from: start + from, name: "box", to: start + to });
    }
    return { after, run: blip ? this.pictureXml(blip, right - left, bottom - top) : "" };
  }

  /* Text ---------------------------------------------------------------------- */

  private runs(from: number, to: number, istd: number, story: Story): { xml: string; after: string } {
    let xml = "";
    let after = "";
    let field: ("code" | "shown")[] = [];
    for (let cp = from; cp < to; ) {
      const place = this.placeOf(cp);
      if (!place) break;
      const look = this.found(this.chars, place.at);
      const wide = place.piece.isByte ? 1 : 2;
      // As far as this look, this piece of the text and this paragraph all go.
      const end = Math.min(to, place.piece.to, look ? cp + Math.max(1, Math.ceil((look.to - place.at) / wide)) : cp + 1);
      const settings = settingsOf(look?.list ?? Buffer.alloc(0));
      if (place.piece.more) settingsOf(place.piece.more, settings);
      const letters = this.text.slice(cp, end);
      const isSpecial = byte(settings, 0x0855) === 1;
      const start = cp;
      cp = end;
      if (byte(settings, 0x0800) === 1) continue; // Taken out, and still marked so.
      const rPr = this.runXml(settings, istd);
      const symbol = settings.get(0x6a09);
      let inside = "";
      let plain = "";
      const flush = () => {
        if (plain) inside += field.at(-1) === "code" ? `<w:instrText xml:space="preserve">${escaped(plain)}</w:instrText>` : `<w:t xml:space="preserve">${escaped(plain)}</w:t>`;
        plain = "";
      };
      for (let n = 0; n < letters.length; n += 1) {
        const letter = letters[n]!;
        const code = letters.charCodeAt(n);
        if (code >= 0x20 && !(isSpecial && letter === "(" && symbol)) {
          plain += letter;
          continue;
        }
        flush();
        if (letter === "(" && symbol) inside += `<w:sym w:font="${escaped(this.fonts[symbol.readUInt16LE(0)] ?? "Symbol")}" w:char="${symbol.readUInt16LE(2).toString(16).padStart(4, "0")}"/>`;
        else if (code === 0x13) [inside, field] = [`${inside}<w:fldChar w:fldCharType="begin"/>`, [...field, "code"]];
        else if (code === 0x14 && field.length) [inside, field] = [`${inside}<w:fldChar w:fldCharType="separate"/>`, [...field.slice(0, -1), "shown"]];
        else if (code === 0x15 && field.length) [inside, field] = [`${inside}<w:fldChar w:fldCharType="end"/>`, field.slice(0, -1)];
        else if (code === 9) inside += "<w:tab/>";
        else if (code === 0x0b) inside += "<w:br/>";
        else if (code === 0x0c) inside += '<w:br w:type="page"/>';
        else if (code === 0x0e) inside += '<w:br w:type="column"/>';
        else if (code === 0x1e) inside += "<w:noBreakHyphen/>";
        else if (code === 1 && isSpecial && settings.has(0x6a03) && field.at(-1) !== "code" && byte(settings, 0x0806) !== 1) inside += this.inlineXml(settings.get(0x6a03)!.readInt32LE(0));
        else if (code === 8 && isSpecial) {
          const shape = this.shapeXml(start + n, story);
          inside += shape.run;
          after += shape.after;
        } else if (code === 2 && isSpecial) {
          if (story.note) inside += `<w:${story.note}Ref/>`;
          else for (const kind of this.notes) if (kind.ids.has(start + n)) inside += `<w:${kind.name}Reference w:id="${kind.ids.get(start + n)}"/>`;
        }
      }
      flush();
      if (inside) xml += `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}${inside}</w:r>`;
    }
    // What was opened in this paragraph and goes on past it is closed: half a field makes a file Word will not open.
    xml += '<w:r><w:fldChar w:fldCharType="end"/></w:r>'.repeat(field.length);
    return { after, xml };
  }

  /** The paragraphs of one of the file's texts. */
  private paragraphs(story: Story): Paragraph[] {
    const out: Paragraph[] = [];
    for (let from = story.from; from < story.to; ) {
      let end = from;
      while (end < story.to && !(this.text[end] === "\r" || this.text[end] === "\x07" || (this.text[end] === "\f" && story.sections?.has(end + 1)))) end += 1;
      const mark = this.text[end] ?? "\r";
      const place = this.placeOf(Math.min(end, story.to - 1));
      const look = place && this.found(this.paras, place.at);
      const settings = settingsOf(look?.list ?? Buffer.alloc(0));
      if (place?.piece.more) settingsOf(place.piece.more, settings);
      const istd = word(settings, 0x4600) ?? look?.istd ?? 0;
      const depth = byte(settings, 0x2416) ? Math.max(1, Math.min(8, settings.get(0x6649)?.readInt32LE(0) ?? 1)) : 0;
      out.push({ depth, from, isCellEnd: mark === "\x07" || byte(settings, 0x244b) === 1, isRowEnd: byte(settings, 0x2417) === 1 || byte(settings, 0x244c) === 1, istd, section: story.sections?.get(end + 1) ?? "", settings, to: end });
      from = end + 1;
    }
    return out;
  }

  private paragraphXml(one: Paragraph, story: Story): string {
    const { after, xml } = this.runs(one.from, one.to, one.istd, story);
    const pPr = this.lineXml(one.settings, one.istd, one.section);
    return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${xml}</w:p>${after}`;
  }

  private blocksXml(all: Paragraph[], depth: number, story: Story): string {
    let out = "";
    for (let n = 0; n < all.length; ) {
      if (all[n]!.depth <= depth) {
        out += this.paragraphXml(all[n]!, story);
        n += 1;
        continue;
      }
      let end = n;
      while (end < all.length && all[end]!.depth > depth) end += 1;
      out += this.tableXml(all.slice(n, end), depth + 1, story);
      n = end;
    }
    return out;
  }

  private tableXml(all: Paragraph[], depth: number, story: Story): string {
    type Row = { cells: Paragraph[][]; settings: Settings };
    const rows: Row[] = [];
    let cells: Paragraph[][] = [];
    let cell: Paragraph[] = [];
    for (const one of all) {
      if (one.depth === depth && one.isRowEnd) {
        rows.push({ cells, settings: one.settings });
        [cells, cell] = [[], []];
      } else {
        cell.push(one);
        if (one.depth === depth && one.isCellEnd) [cells, cell] = [[...cells, cell], []];
      }
    }
    // Words of a row that never ended are kept as paragraphs.
    const rest = [...cells.flat(), ...cell].map((one) => this.paragraphXml(one, story)).join("");
    const laid = rows.flatMap((row) => {
      const said = row.settings.get(0xd608);
      const count = said?.[2] ?? 0;
      const edges = said && said.length >= 3 + 2 * (count + 1) ? Array.from({ length: count + 1 }, (_, n) => said.readInt16LE(3 + 2 * n)) : Array.from({ length: row.cells.length + 1 }, (_, n) => n * 1500);
      const box = (n: number) => {
        const from = 3 + 2 * (count + 1) + 20 * n;
        return said && said.length >= from + 20 ? said.subarray(from, from + 20) : null;
      };
      return row.cells.length ? [{ ...row, box, edges }] : [];
    });
    if (!laid.length) return rest;
    const grid = [...new Set(laid.flatMap((row) => row.edges.slice(0, row.cells.length + 1)))].sort((a, b) => a - b);
    const columnAt = (edge: number) => grid.indexOf(edge);
    const xml = laid.map((row) => {
      const shades = [0xd612, 0xd616, 0xd60c].flatMap((which, part) => {
        const list = row.settings.get(which);
        return list ? Array.from({ length: Math.floor((list.length - 1) / 10) }, (_, n) => [part * 22 + n, shadeOf(list.subarray(1 + 10 * n, 11 + 10 * n), false)] as const) : [];
      });
      const old = row.settings.get(0xd609);
      const shade = new Map<number, string | null>([...(old ? Array.from({ length: (old.length - 1) >> 1 }, (_, n) => [n, shadeOf(old.subarray(1 + 2 * n, 3 + 2 * n), true)] as const) : []), ...shades]);
      const all_ = row.settings.get(0xd613)?.subarray(1);
      const oldAll = row.settings.get(0xd605)?.subarray(1);
      const whole = (n: number) => (all_ && all_.length >= 48 ? all_.subarray(8 * n, 8 * n + 8) : oldAll && oldAll.length >= 24 ? oldAll.subarray(4 * n, 4 * n + 4) : undefined);
      let made = "";
      row.cells.forEach((words, n) => {
        const box = row.box(n);
        const flags = box?.readUInt16LE(0) ?? 0;
        // Joined to the one before it: its room is that one's.
        if ((flags & 3) === 1 && n) return;
        let last = n;
        while (last + 1 < row.cells.length && ((row.box(last + 1)?.readUInt16LE(0) ?? 0) & 3) === 1) last += 1;
        const [from, to] = [row.edges[n] ?? 0, row.edges[last + 1] ?? (row.edges[n] ?? 0) + 1500];
        const span = Math.max(1, columnAt(to) - columnAt(from));
        const [isFirst, isLast] = [n === 0, last === row.cells.length - 1];
        const sides = ([["top", 4, 0], ["left", 8, isFirst ? 1 : 5], ["bottom", 12, 2], ["right", 16, isLast ? 3 : 5]] as const).map(([side, place, general]) => borderXml(side, box?.subarray(place, place + 4)) || borderXml(side, whole(general))).join("");
        const up = (flags >> 5) & 3;
        const stands = (flags >> 7) & 3;
        const inside = this.blocksXml(words, depth, story);
        made += `<w:tc><w:tcPr><w:tcW w:w="${Math.max(0, to - from)}" w:type="dxa"/>${span > 1 ? tag("gridSpan", span) : ""}${up === 1 ? "<w:vMerge/>" : up === 3 ? tag("vMerge", "restart") : ""}${sides ? `<w:tcBorders>${sides}</w:tcBorders>` : ""}${shadeXml(shade.get(n) ?? null)}${stands ? tag("vAlign", stands === 1 ? "center" : "bottom") : ""}</w:tcPr>${/<\/w:p>$/.test(inside) ? inside : `${inside}<w:p/>`}</w:tc>`;
      });
      const height = word(row.settings, 0x9407);
      const [skip, short] = [columnAt(row.edges[0]!), grid.length - 1 - columnAt(row.edges[row.cells.length] ?? grid.at(-1)!)];
      const trPr = `${skip > 0 ? tag("gridBefore", skip) : ""}${short > 0 ? tag("gridAfter", short) : ""}${height ? `<w:trHeight w:val="${Math.abs(height)}"${height < 0 ? ' w:hRule="exact"' : ""}/>` : ""}${byte(row.settings, 0x3404) ? "<w:tblHeader/>" : ""}`;
      return `<w:tr>${trPr ? `<w:trPr>${trPr}</w:trPr>` : ""}${made}</w:tr>`;
    });
    const first = laid[0]!;
    const stands = word(first.settings, 0x548a, 0x5400);
    const wide = grid.at(-1)! - grid[0]!;
    return `<w:tbl><w:tblPr><w:tblW w:w="${wide}" w:type="dxa"/>${stands ? tag("jc", stands === 1 ? "center" : "right") : ""}${stands ? "" : `<w:tblInd w:w="${grid[0]! + 108}" w:type="dxa"/>`}<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${grid.slice(1).map((edge, n) => `<w:gridCol w:w="${edge - grid[n]!}"/>`).join("")}</w:tblGrid>${xml.join("")}</w:tbl>${rest}`;
  }

  /** How deep in boxes within boxes this is: a broken file can have one inside itself. */
  private deep = 0;
  private storyXml({ from, to, ...rest }: Story): string {
    if (this.deep > 3 || from < 0 || from >= this.text.length) return "";
    this.deep += 1;
    const story = { ...rest, from, to: Math.min(to, this.text.length) };
    const xml = this.blocksXml(this.paragraphs(story), 0, story);
    this.deep -= 1;
    return xml;
  }

  /* Parts of the file --------------------------------------------------------- */

  private listsXml(): string | null {
    const part = this.part(73);
    if (part.length < 2) return null;
    const count = part.readUInt16LE(0);
    // The levels stand after the lists themselves, past where that part ends.
    const start = this.doc.readUInt32LE(0x9a + 8 * 73);
    const table = this.table;
    let at = start + part.length;
    const level = (n: number) => {
      if (at + 28 > table.length) return "";
      const [begins, format, stands, forText, forLines] = [table.readInt32LE(at), table[at + 4]!, table[at + 5]! & 3, table[at + 24]!, table[at + 25]!];
      at += 28;
      const lines = settingsOf(table.subarray(at, at + forLines));
      const words = settingsOf(table.subarray(at + forLines, at + forLines + forText));
      at += forLines + forText;
      if (at + 2 > table.length) return "";
      const letters = table.readUInt16LE(at);
      const text = table.toString("utf16le", at + 2, at + 2 + 2 * letters);
      at += 2 + 2 * letters;
      const kind = { 0: "decimal", 1: "upperRoman", 2: "lowerRoman", 3: "upperLetter", 4: "lowerLetter", 5: "ordinal", 22: "decimalZero", 23: "bullet", 255: "none" }[format] ?? "decimal";
      const said = format === 23 ? text : [...text].map((one) => (one.charCodeAt(0) < 9 ? `%${one.charCodeAt(0) + 1}` : one)).join("");
      const [pPr, rPr] = [this.lineXml(lines, null), this.runXml(words, 0, true)];
      return `<w:lvl w:ilvl="${n}">${tag("start", Math.max(0, begins))}${tag("numFmt", kind)}${tag("lvlText", said)}${tag("lvlJc", ["left", "center", "right"][stands] ?? "left")}${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}</w:lvl>`;
    };
    const ids = new Map<number, number>();
    let lists = "";
    for (let n = 0; n < count && 2 + 28 * (n + 1) <= part.length; n += 1) {
      const one = part.subarray(2 + 28 * n, 30 + 28 * n);
      ids.set(one.readInt32LE(0), n);
      const isSimple = (one[26]! & 1) === 1;
      lists += `<w:abstractNum w:abstractNumId="${n}">${tag("multiLevelType", isSimple ? "singleLevel" : "multilevel")}${Array.from({ length: isSimple ? 1 : 9 }, (_, k) => level(k)).join("")}</w:abstractNum>`;
    }
    const uses = this.part(74);
    const used = uses.length >= 4 ? uses.readUInt32LE(0) : 0;
    let nums = "";
    let next = 4 + 16 * used;
    for (let n = 0; n < used && 4 + 16 * (n + 1) <= uses.length; n += 1) {
      const one = uses.subarray(4 + 16 * n, 20 + 16 * n);
      let over = "";
      next += 4;
      for (let k = 0; k < one[12]! && next + 8 <= uses.length; k += 1) {
        const [begins, flags] = [uses.readInt32LE(next), uses.readUInt32LE(next + 4)];
        next += 8;
        // One written out again in full is left as its list has it: how long it is, is told only by reading it.
        if (flags & 32) {
          if (next + 28 > uses.length) break;
          next += 28 + uses[next + 24]! + uses[next + 25]!;
          if (next + 2 > uses.length) break;
          next += 2 + 2 * uses.readUInt16LE(next);
        }
        if (flags & 16) over += `<w:lvlOverride w:ilvl="${flags & 15}">${tag("startOverride", Math.max(0, begins))}</w:lvlOverride>`;
      }
      if (ids.has(one.readInt32LE(0))) nums += `<w:num w:numId="${n + 1}">${tag("abstractNumId", ids.get(one.readInt32LE(0))!)}${over}</w:num>`;
    }
    return `${lists}${nums}`;
  }

  private stylesXml(): string {
    const all = [...this.styles.values()].filter((one) => one.kind === 1 || one.kind === 2);
    const made = all.map((one) => {
      const [pPr, rPr] = [one.kind === 1 ? this.lineXml(one.para, null) : "", this.runXml(one.char, one.base, true)];
      return `<w:style w:type="${one.kind === 1 ? "paragraph" : "character"}"${one.istd === 0 || one.istd === 10 ? ' w:default="1"' : ""} w:styleId="s${one.istd}">${tag("name", one.name)}${this.styles.get(one.base)?.kind === one.kind && one.base !== one.istd ? tag("basedOn", `s${one.base}`) : ""}${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}</w:style>`;
    });
    return `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>${tag("sz", 20)}</w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>${made.join("")}`;
  }

  /** Footnotes and endnotes: where each is told of, and its words. */
  private readNotes(): void {
    const { comments, heads, main, notes } = this.lengths;
    for (const [name, refs, texts, size, start] of [["footnote", 2, 3, 2, main], ["endnote", 46, 47, 2, main + notes + heads + comments]] as const) {
      const at = this.places(refs, size).at.slice(0, -1);
      const kind = { bodies: [] as string[], ids: new Map(at.map((cp, n) => [cp, n + 1])), name };
      this.notes.push(kind);
      const places = this.part(texts);
      at.forEach((_, n) => {
        if (4 * n + 8 > places.length) return kind.bodies.push("<w:p/>");
        const [from, to] = [places.readUInt32LE(4 * n), places.readUInt32LE(4 * n + 4)];
        return kind.bodies.push(this.storyXml({ from: start + from, name: "notes", note: name, to: start + to }) || "<w:p/>");
      });
    }
  }

  /** What another part of the file (a header, the notes) is, with the pictures only it has. */
  private put(path: string, root: string, inside: string, was: { id: string; type: string; target: string }[]): void {
    this.zip.file(`word/${path}`, xmlOf(root, inside));
    if (this.rels.length) this.zip.file(`word/_rels/${path}.rels`, relsOf(this.rels));
    this.rels = was;
  }

  async docx(): Promise<Buffer> {
    const { main, notes } = this.lengths;
    if (main > this.text.length || !main) throw new WordError(main ? DAMAGED : "That Word file has no words in it.");
    this.readNotes();
    const own = this.rels;
    const parts: { path: string; kind: string }[] = [];
    // Headers and footers: six for each section, after those of the notes; an empty one is the last section's.
    const heads = this.part(11);
    const headAt = (n: number): [number, number] | null => (4 * n + 8 <= heads.length && heads.readUInt32LE(4 * n + 4) > heads.readUInt32LE(4 * n) + 1 ? [heads.readUInt32LE(4 * n), heads.readUInt32LE(4 * n + 4)] : null);
    const sections = this.places(6, 12);
    const settingsAt = sections.data.map((sed) => {
      const at = sed.readInt32LE(2);
      return at > 0 && at + 2 <= this.doc.length ? settingsOf(this.doc.subarray(at + 2, at + 2 + this.doc.readUInt16LE(at))) : (new Map() as Settings);
    });
    const made: string[] = [];
    settingsAt.slice(0, 500).forEach((settings, n) => {
      let refs = "";
      (["even:header", "default:header", "even:footer", "default:footer", "first:header", "first:footer"] as const).forEach((one, k) => {
        const place = headAt(6 + 6 * n + k);
        if (!place) return;
        const [type, kind] = one.split(":") as [string, "footer" | "header"];
        this.rels = [];
        const inside = this.storyXml({ from: main + notes + place[0], name: "heads", to: main + notes + place[1] - 1 });
        const path = `${kind}${parts.length + 1}.xml`;
        this.put(path, kind === "header" ? "hdr" : "ftr", inside || "<w:p/>", own);
        parts.push({ kind, path });
        own.push({ id: `rIdH${parts.length}`, target: path, type: kind });
        refs += `<w:${kind}Reference w:type="${type}" r:id="rIdH${parts.length}"/>`;
      });
      const size = (which: number, usual: number) => (word(settings, which) ?? usual) & 0xffff;
      const margin = (which: number, usual: number) => Math.abs(word(settings, which) ?? usual);
      const breaks = byte(settings, 0x3009);
      made.push(
        `<w:sectPr>${refs}${breaks !== undefined && breaks !== 2 ? tag("type", ["continuous", "nextColumn", "nextPage", "evenPage", "oddPage"][breaks] ?? "nextPage") : ""}<w:pgSz w:w="${size(0xb01f, 12240)}" w:h="${size(0xb020, 15840)}"${byte(settings, 0x301d) === 2 ? ' w:orient="landscape"' : ""}/><w:pgMar w:top="${margin(0x9023, 1440)}" w:right="${margin(0xb022, 1800)}" w:bottom="${margin(0x9024, 1440)}" w:left="${margin(0xb021, 1800)}" w:header="${size(0xb017, 720)}" w:footer="${size(0xb018, 720)}" w:gutter="0"/>${byte(settings, 0x300a) ? "<w:titlePg/>" : ""}</w:sectPr>`,
      );
    });
    // The last one is the whole document's; the others end with a paragraph.
    const ends = new Map(sections.at.slice(1, -1).map((cp, n) => [cp, made[n] ?? ""]));
    const body = this.storyXml({ from: 0, name: "main", sections: ends, to: main });
    this.zip.file("word/document.xml", xmlOf("document", `<w:body>${/<\/w:tbl>$/.test(body) ? `${body}<w:p/>` : body}${made.at(-1) ?? ""}</w:body>`));
    const lists = this.listsXml();
    if (lists) {
      this.zip.file("word/numbering.xml", xmlOf("numbering", lists));
      own.push({ id: "rIdL", target: "numbering.xml", type: "numbering" });
      parts.push({ kind: "numbering", path: "numbering.xml" });
    }
    this.zip.file("word/styles.xml", xmlOf("styles", this.stylesXml()));
    own.push({ id: "rIdS", target: "styles.xml", type: "styles" });
    parts.push({ kind: "styles", path: "styles.xml" });
    for (const { bodies, name } of this.notes) {
      if (!bodies.length) continue;
      const line = (kind: string, id: number) => `<w:${name} w:type="${kind}" w:id="${id}"><w:p><w:r><w:${kind}/></w:r></w:p></w:${name}>`;
      this.zip.file(`word/${name}s.xml`, xmlOf(`${name}s`, `${line("separator", -1)}${line("continuationSeparator", 0)}${bodies.map((one, n) => `<w:${name} w:id="${n + 1}">${one}</w:${name}>`).join("")}`));
      own.push({ id: `rIdN${name}`, target: `${name}s.xml`, type: `${name}s` });
      parts.push({ kind: `${name}s`, path: `${name}s.xml` });
    }
    const facing = this.part(31);
    if (facing.length && facing[0]! & 1) {
      this.zip.file("word/settings.xml", xmlOf("settings", "<w:evenAndOddHeaders/>"));
      own.push({ id: "rIdO", target: "settings.xml", type: "settings" });
      parts.push({ kind: "settings", path: "settings.xml" });
    }
    this.zip.file("word/_rels/document.xml.rels", relsOf(own));
    this.zip.file("_rels/.rels", relsOf([{ id: "rId1", target: "word/document.xml", type: "officeDocument" }]));
    const type = "application/vnd.openxmlformats-officedocument.wordprocessingml";
    const kinds: Record<string, string> = { emf: "image/x-emf", jpeg: "image/jpeg", png: "image/png", wmf: "image/x-wmf" };
    this.zip.file(
      "[Content_Types].xml",
      `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[...this.types].map((one) => `<Default Extension="${one}" ContentType="${kinds[one]}"/>`).join("")}<Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/>${parts.map((one) => `<Override PartName="/word/${one.path}" ContentType="${type}.${one.kind}+xml"/>`).join("")}</Types>`,
    );
    return this.zip.generateAsync({ compression: "DEFLATE", type: "nodebuffer" });
  }
}

type Piece = { from: number; to: number; at: number; isByte: boolean; more: Buffer | null };
type Drawn = { store: Buffer[]; shapes: Map<number, { picture: number; box: number }> };
type Story = { name: "box" | "heads" | "main" | "notes"; from: number; to: number; sections?: Map<number, string>; note?: "endnote" | "footnote" };
type Paragraph = { from: number; to: number; istd: number; settings: Settings; depth: number; isCellEnd: boolean; isRowEnd: boolean; section: string };

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const xmlOf = (root: string, inside: string) =>
  `${HEAD}<w:${root} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">${inside}</w:${root}>`;
const relsOf = (all: { id: string; type: string; target: string }[]) =>
  `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${all.map((one) => `<Relationship Id="${one.id}" Type="${REL}/${one.type}" Target="${escaped(one.target)}"/>`).join("")}</Relationships>`;

/** An old .doc as a .docx. */
export async function docxOfDoc(bytes: Uint8Array): Promise<Buffer> {
  try {
    return await new OldWord(streamsOf(bytes)).docx();
  } catch (problem) {
    if (problem instanceof WordError) throw problem;
    // Reading past the end of what is there: a broken file.
    if (problem instanceof RangeError) throw new WordError(DAMAGED);
    throw problem;
  }
}

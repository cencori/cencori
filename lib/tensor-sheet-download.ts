/**
 * A spreadsheet started from their own Excel file, downloaded as that same file: only the cells
 * that changed are written into it and Tensor's sheets added, inside the file itself, so all else
 * in it (colours, borders, widths, charts, pictures, dropdowns, print settings, macros) is byte for
 * byte what they sent. Building a new workbook from the figures lost all of that.
 *
 * An .xlsx is a zip of XML. Its parts are changed as text, in place: reading them into objects and
 * writing them out again is where other tools drop what they do not know.
 */
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

import JSZip from "jszip";

import { columnName, computeSheets, isFormula, type Computed, type Sheet } from "@/lib/tensor-sheet-calc";
import { readExcel } from "@/lib/tensor-sheet-import";
import { currencyOf, datesCanBeReal, fileValue, sheetLook, type CellLook } from "@/lib/tensor-sheet-look";
import { cleanSheets, excelFormula, movedFormula } from "@/lib/tensor-sheets";

/** Their file is laid out in a way not handled here: the download is made new instead. */
class NotHandled extends Error {}

const escaped = (text: string) =>
  text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const plain = (text: string) =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, code, name) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : code ? String.fromCodePoint(Number(code)) : ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[name as string] ?? all),
  );
const attribute = (tag: string, name: string): string | null => {
  const found = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return found ? plain(found[1]!) : null;
};
const withAttribute = (tag: string, name: string, value: string): string =>
  new RegExp(`\\s${name}="`).test(tag) ? tag.replace(new RegExp(`(\\s${name}=")[^"]*"`), (_, start: string) => `${start}${escaped(value)}"`) : tag.replace(/\s*(\/?>)$/, ` ${name}="${escaped(value)}"$1`);

function placeOf(name: string): { row: number; col: number } {
  const [, letters = "A", row = "1"] = /^\$?([A-Z]+)\$?(\d+)$/i.exec(name) ?? [];
  let col = 0;
  for (const letter of letters.toUpperCase()) col = col * 26 + letter.charCodeAt(0) - 64;
  return { row: Number(row) - 1, col: col - 1 };
}

/** The file's own styles, with the few Tensor needs added after them: theirs keep their numbers. */
class Styles {
  private readonly made = new Map<string, number>();
  private readonly formats = new Map<number, string>();
  readonly formatsOf: string[];

  constructor(private xml: string) {
    if (!/<cellXfs\b/.test(xml) || !/<fonts\b/.test(xml) || !/<fills\b/.test(xml) || !/<borders\b/.test(xml)) throw new NotHandled("styles");
    for (const [tag] of xml.matchAll(/<numFmt\b[^>]*>/g)) this.formats.set(Number(attribute(tag, "numFmtId")), attribute(tag, "formatCode") ?? "");
    this.formatsOf = this.items("cellXfs", "xf");
  }

  get text(): string {
    return this.xml;
  }

  private items(list: string, item: string): string[] {
    const inside = new RegExp(`<${list}\\b[^>]*>([\\s\\S]*?)</${list}>`).exec(this.xml)?.[1] ?? "";
    return [...inside.matchAll(new RegExp(`<${item}\\b[^>]*?(?:/>|>[\\s\\S]*?</${item}>)`, "g"))].map(([all]) => all);
  }

  private add(list: string, item: string): number {
    const known = this.made.get(`${list}${item}`);
    if (known !== undefined) return known;
    let at = 0;
    this.xml = this.xml.replace(new RegExp(`(<${list}\\b[^>]*>)([\\s\\S]*?)(</${list}>)`), (_, open: string, inside: string, close: string) => {
      at = this.items(list, list === "cellXfs" ? "xf" : list.slice(0, -1)).length;
      return `${withAttribute(open, "count", String(at + 1))}${inside}${item}${close}`;
    });
    this.made.set(`${list}${item}`, at);
    if (list === "cellXfs") this.formatsOf.push(item);
    return at;
  }

  private formatId(code: string): number {
    const known = { "0%": 9, "0.00%": 10, "#,##0": 3, "#,##0.00": 4, General: 0 }[code] ?? [...this.formats].find(([, has]) => has === code)?.[0];
    if (known !== undefined) return known;
    const id = Math.max(163, ...this.formats.keys()) + 1;
    this.formats.set(id, code);
    const item = `<numFmt numFmtId="${id}" formatCode="${escaped(code)}"/>`;
    if (/<numFmts\b[^>]*[^/]>/.test(this.xml)) this.xml = this.xml.replace(/(<numFmts\b[^>]*>)/, (open) => `${withAttribute(open, "count", String(this.formats.size))}${item}`);
    else this.xml = this.xml.replace(/<numFmts\b[^>]*\/>/, "").replace(/(<styleSheet\b[^>]*>)/, (open) => `${open}<numFmts count="1">${item}</numFmts>`);
    return id;
  }

  /** What a style shows a number as: a date, a percentage, or neither. */
  kind(style: number): "date" | "percent" | null {
    const id = Number(attribute(this.formatsOf[style] ?? "", "numFmtId") ?? 0);
    const code = (this.formats.get(id) ?? "").replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "");
    if (id === 9 || id === 10 || code.includes("%")) return "percent";
    return (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 58) || /[dmyhs]/i.test(code.replace(/general/i, "")) ? "date" : null;
  }

  /** A style of theirs, the same but for how it shows a number. */
  showing(style: number, code: string): number {
    const from = this.formatsOf[style] ?? this.formatsOf[0] ?? '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>';
    const open = /^<xf\b[^>]*>/.exec(from)![0];
    return this.add("cellXfs", withAttribute(withAttribute(open, "numFmtId", String(this.formatId(code))), "applyNumberFormat", "1") + from.slice(open.length));
  }

  /** The style of a cell in a sheet Tensor made, in the file's own font. No borders: a phone's preview draws the sides left out in black. */
  look({ role, format, right }: CellLook): number {
    if (!role && !format) return 0;
    const base = this.items("fonts", "font")[0] ?? '<font><sz val="11"/><name val="Calibri"/></font>';
    const inside = base.endsWith("/>") ? "" : base.replace(/^<font\b[^>]*>|<\/font>$/g, "").replace(/<b(?:\s[^>]*)?\/>/g, "");
    const font = role ? this.add("fonts", `<font><b/>${role === "title" ? inside.replace(/<sz\b[^>]*\/>/, '<sz val="14"/>') : inside}</font>`) : 0;
    const fill = role === "heading" ? this.add("fills", '<fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill>') : 0;
    const id = format ? this.formatId(format) : 0;
    const open = `<xf numFmtId="${id}" fontId="${font}" fillId="${fill}" borderId="0" xfId="0"${id ? ' applyNumberFormat="1"' : ""}${font ? ' applyFont="1"' : ""}${fill ? ' applyFill="1"' : ""}`;
    return this.add("cellXfs", right ? `${open} applyAlignment="1"><alignment horizontal="right"/></xf>` : `${open}/>`);
  }
}

/** A cell as the file keeps it. `text` keeps a table's heading words, as Excel needs them. */
function cellXml(name: string, raw: string, done: Computed | undefined, style: number, days: number, text = false, realDates = true): string {
  const open = `<c r="${name}"${style ? ` s="${style}"` : ""}`;
  if (raw === "") return style ? `${open}/>` : "";
  if (isFormula(raw)) {
    const formula = `<f>${escaped(excelFormula(raw))}</f>`;
    return `${open}${resultXml(done, formula)}</c>`;
  }
  const { value, format } = fileValue(raw, realDates);
  if (text || typeof value === "string") return `${open} t="inlineStr"><is><t xml:space="preserve">${escaped(text ? raw.replace(/^'/, "") : String(value))}</t></is></c>`;
  if (typeof value === "boolean") return `${open} t="b"><v>${value ? 1 : 0}</v></c>`;
  return value === null ? `${open}/>` : `${open}><v>${format?.includes("yyyy") ? value - days : value}</v></c>`;
}

const FILE_ERRORS = new Set(["#N/A", "#REF!", "#NAME?", "#DIV/0!", "#NULL!", "#VALUE!", "#NUM!"]);

/** The rest of a formula's cell: its kind, the formula, and what it came to. */
function resultXml(done: Computed | undefined, formula: string): string {
  if (!done || ("error" in done && !FILE_ERRORS.has(done.error))) return `>${formula}`;
  if ("error" in done) return ` t="e">${formula}<v>${done.error}</v>`;
  if (typeof done.value === "string") return ` t="str">${formula}<v>${escaped(done.value)}</v>`;
  if (typeof done.value === "boolean") return ` t="b">${formula}<v>${done.value ? 1 : 0}</v>`;
  return `>${formula}<v>${done.value ?? 0}</v>`;
}

type FileCell = { name: string; xml: string; style: number };
type FileRow = { open: string; cells: Map<number, FileCell> };

/** A sheet's rows as the file has them, each cell its own text. */
function rowsOf(data: string): Map<number, FileRow> {
  const rows = new Map<number, FileRow>();
  let last = -1;
  for (const [, given = "", inside = ""] of data.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const at = attribute(given, "r") ? Number(attribute(given, "r")) - 1 : last + 1;
    last = at;
    const cells = new Map<number, FileCell>();
    let before = -1;
    for (const [xml] of inside.matchAll(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)) {
      const open = /^<c\b[^>]*>/.exec(xml)![0];
      const name = attribute(open, "r");
      const col = name ? placeOf(name).col : before + 1;
      before = col;
      cells.set(col, { name: `${columnName(col)}${at + 1}`, xml: name ? xml : xml.replace(/^<c\b/, `<c r="${columnName(col)}${at + 1}"`), style: Number(attribute(open, "s") ?? 0) });
    }
    rows.set(at, { open: given, cells });
  }
  return rows;
}

type Tables = { path: string; top: number; left: number; right: number }[];

/** One of their sheets, with the cells that changed written in. */
function changedSheet(xml: string, before: Sheet, after: Sheet, was: Computed[][], now: Computed[][], styles: Styles, days: number, tables: Tables): { xml: string; headings: { path: string; at: number; words: string }[] } {
  const found = /<sheetData\b[^>]*?(?:\/>|>([\s\S]*?)<\/sheetData>)/.exec(xml);
  if (!found) throw new NotHandled("sheet data");
  const rows = rowsOf(found[1] ?? "");
  const headings: { path: string; at: number; words: string }[] = [];
  const touched = new Set<number>();
  const tall = Math.max(before.rows.length, after.rows.length);
  const wide = (r: number) => Math.max(before.rows[r]?.length ?? 0, after.rows[r]?.length ?? 0);
  const changed = (r: number, c: number) => (before.rows[r]?.[c] ?? "") !== (after.rows[r]?.[c] ?? "");
  const theirs = (r: number, c: number) => (before.rows[r]?.[c] ?? "") !== "";
  const headRow = before.rows.findIndex((row) => row.some((raw) => raw !== ""));

  // A formula kept once for many cells: when its first cell changes, each of the others has its own.
  for (let r = 0; r < tall; r += 1) {
    for (let c = 0; c < wide(r); c += 1) {
      const xmlHere = changed(r, c) ? rows.get(r)?.cells.get(c)?.xml : undefined;
      const master = xmlHere ? /<f\b[^>]*t="shared"[^>]*>([\s\S]+?)<\/f>/.exec(xmlHere) : null;
      const group = master ? attribute(/<f\b[^>]*>/.exec(master[0])![0], "si") : null;
      if (!master || group === null) continue;
      for (const [row, { cells }] of rows) {
        for (const [col, cell] of cells) {
          const tag = /<f\b[^>]*?(?:\/>|><\/f>)/.exec(cell.xml)?.[0];
          if (!tag || attribute(tag, "t") !== "shared" || attribute(tag, "si") !== group) continue;
          cell.xml = cell.xml.replace(tag, () => `<f>${escaped(movedFormula(`=${plain(master[1]!)}`, row - r, col - c).slice(1))}</f>`);
          touched.add(row);
        }
      }
    }
  }

  for (let r = 0; r < tall; r += 1) {
    for (let c = 0; c < wide(r); c += 1) {
      const raw = after.rows[r]?.[c] ?? "";
      const there = rows.get(r)?.cells.get(c);
      if (!changed(r, c)) {
        // Untouched, but what it comes to moved: so a phone's preview shows the new figure too.
        const [old, fresh] = [was[r]?.[c], now[r]?.[c]];
        if (!there || !isFormula(raw) || !fresh || JSON.stringify(old) === JSON.stringify(fresh)) continue;
        const formula = /<f\b[^>]*?(?:\/>|>[\s\S]*?<\/f>)/.exec(there.xml)?.[0];
        if (!formula) continue;
        there.xml = `<c r="${there.name}"${there.style ? ` s="${there.style}"` : ""}${resultXml(fresh, formula)}</c>`;
        touched.add(r);
        continue;
      }
      // Its own style; a new cell is dressed as the one above it in its column, or beside it in its row.
      const styleAt = (row: number, col: number) => rows.get(row)?.cells.get(col)?.style ?? 0;
      let style = there?.style ?? 0;
      if (!there && raw !== "") {
        if (theirs(r - 1, c) && r - 1 !== headRow) style = styleAt(r - 1, c);
        else if (theirs(r, c - 1)) style = styleAt(r, c - 1);
        else style = r - 1 > headRow && styleAt(r - 1, c) ? styleAt(r - 1, c) : styleAt(r, c - 1);
      }
      const given = isFormula(raw) ? null : fileValue(raw);
      const shows = styles.kind(style);
      const value = given ? given.value : now[r]?.[c] && "value" in now[r]![c]! ? (now[r]![c] as { value: unknown }).value : null;
      if (given?.format) {
        if (shows !== (given.format.includes("%") ? "percent" : "date")) style = styles.showing(style, given.format);
      } else if (typeof value === "number" && shows && (given || !there) && !(shows === "date" && !given && value > 20_000 && value < 80_000) && !(shows === "percent" && !given && Math.abs(value) <= 1.5)) {
        style = styles.showing(style, "General");
      }
      const table = tables.find((one) => one.top === r && c >= one.left && c <= one.right);
      const words = table && !raw ? `Column${c - table.left + 1}` : raw;
      if (table) headings.push({ path: table.path, at: c - table.left, words: words.replace(/^'/, "") });
      let row = rows.get(r);
      if (!row) rows.set(r, (row = { open: ` r="${r + 1}"`, cells: new Map() }));
      const name = `${columnName(c)}${r + 1}`;
      const cell = cellXml(name, words, now[r]?.[c], style, days, Boolean(table));
      if (cell) row.cells.set(c, { name, xml: cell, style });
      else row.cells.delete(c);
      touched.add(r);
    }
  }
  if (!touched.size) return { xml, headings };
  const data = [...rows]
    .sort(([a], [b]) => a - b)
    .map(([, row]) => `<row${row.open.replace(/\sspans="[^"]*"/, "")}>${[...row.cells].sort(([a], [b]) => a - b).map(([, cell]) => cell.xml).join("")}</row>`)
    .join("");
  let out = xml.slice(0, found.index) + `<sheetData>${data}</sheetData>` + xml.slice(found.index + found[0].length);
  // How far the sheet reaches is worked out again by Excel when it is not said.
  out = out.replace(/<dimension\b[^>]*?(?:\/>|><\/dimension>)/, "");
  return { xml: widened(out, before, after, now), headings };
}

/** Columns Tensor added, made wide enough: Excel shows ##### for a figure that does not fit. */
function widened(xml: string, before: Sheet, after: Sheet, now: Computed[][]): string {
  const reach = (sheet: Sheet) => sheet.rows.reduce((most, row) => Math.max(most, row.length), 0);
  const [from, to] = [reach(before), reach(after)];
  if (to <= from) return xml;
  const has = /<cols\b[^>]*>([\s\S]*?)<\/cols>/.exec(xml);
  const theirs = [...(has?.[1] ?? "").matchAll(/<col\b[^>]*?(?:\/>|><\/col>)/g)].map(([tag]) => ({ tag, min: Number(attribute(tag, "min")), max: Number(attribute(tag, "max")) }));
  const widths = sheetLook(after, now, null).widths;
  const more = [];
  for (let c = from; c < to; c += 1) {
    if (!theirs.some((one) => c + 1 >= one.min && c + 1 <= one.max)) more.push({ tag: `<col min="${c + 1}" max="${c + 1}" width="${(widths[c] ?? 10) + 2}" customWidth="1"/>`, min: c + 1, max: c + 1 });
  }
  if (!more.length) return xml;
  const cols = `<cols>${[...theirs, ...more].sort((a, b) => a.min - b.min).map((one) => one.tag).join("")}</cols>`;
  return has ? xml.replace(has[0], () => cols) : xml.replace(/<sheetData\b/, () => `${cols}<sheetData`);
}

/** Takes a sheet's mark of being the chosen one off, in its bytes: a long one is slow to read as text. */
async function unchosen(zip: JSZip, path: string): Promise<void> {
  const bytes = await zip.file(path)?.async("uint8array");
  if (!bytes) return;
  // Before its cells, so near the top.
  const top = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 16_384)).toString("latin1");
  const mark = /(<(?:\w+:)?sheetView\b[^>]*\stabSelected=["'])(?:1|true)(?=["'])/.exec(top);
  if (!mark) return;
  const from = mark.index + mark[1]!.length;
  const to = mark.index + mark[0].length;
  zip.file(path, Buffer.concat([bytes.subarray(0, from), Buffer.from("0"), bytes.subarray(to)]));
}

/** A sheet Tensor added, whole. */
function newSheet(sheet: Sheet, now: Computed[][], styles: Styles, days: number, currency: string | null, realDates: boolean): string {
  const look = sheetLook(sheet, now, currency, realDates);
  const rows = sheet.rows
    .map((row, r) => {
      const cells = row.map((raw, c) => cellXml(`${columnName(c)}${r + 1}`, raw, now[r]?.[c], styles.look(look.cells.get(`${r}:${c}`) ?? {}), days, false, realDates)).join("");
      return cells ? `<row r="${r + 1}">${cells}</row>` : "";
    })
    .join("");
  const frozen = look.frozen ? `<pane ySplit="${look.frozen}" topLeftCell="A${look.frozen + 1}" activePane="bottomLeft" state="frozen"/>` : "";
  const cols = look.widths.map((width, c) => `<col min="${c + 1}" max="${c + 1}" width="${width}" customWidth="1"/>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0">${frozen}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>${cols ? `<cols>${cols}</cols>` : ""}<sheetData>${rows}</sheetData></worksheet>`;
}

/** Which of the file's sheets each sheet now is: by its name, else (renamed) by mostly the same cells in the same place. */
function pairs(before: Sheet[], after: Sheet[]): (number | null)[] {
  const taken = new Set<number>();
  const out = after.map((sheet) => {
    const at = before.findIndex((one) => one.name.toLowerCase() === sheet.name.toLowerCase());
    if (at >= 0) taken.add(at);
    return at >= 0 ? at : null;
  });
  return out.map((known, index) => {
    if (known !== null || taken.has(index) || !before[index]) return known;
    const old = before[index].rows.flatMap((row, r) => row.map((raw, c) => raw !== "" && raw === after[index]!.rows[r]?.[c]));
    const filled = before[index].rows.flat().filter((raw) => raw !== "").length;
    if (!filled || old.filter(Boolean).length / filled < 0.5) return null;
    taken.add(index);
    return index;
  });
}

/**
 * Their file with the spreadsheet's changes in it, or null when it cannot be done to this file.
 * `read`: what the file holds, packed, where it was kept when the file was (lib/tensor-chat-files.ts).
 */
export async function intoTheirFile(bytes: Uint8Array, title: string, sheets: Sheet[], read?: Uint8Array): Promise<Buffer | null> {
  try {
    return await written(bytes, title, sheets, read);
  } catch (error) {
    console.error("[Tensor Sheets] Their own file could not be written into; the download is made new", error instanceof Error ? error.message : error);
    return null;
  }
}

const unzipped = promisify(gunzip);
/** What can come to something else though none of the cells it names did. */
const MOVES_ALONE = /\b(?:INDIRECT|OFFSET|TODAY|NOW|RAND|RANDBETWEEN)\s*\(/i;

/** The sheets whose cells changed, or whose formulas lead to one that did. The rest of the file is left as it is. */
function touchedBy(before: Sheet[], after: Sheet[], paired: (number | null)[]): Set<number> {
  const inFormula = (name: string) => name.replace(/'/g, "''").toLowerCase();
  const touched = new Set<number>();
  const names = new Set<string>();
  before.forEach((sheet, index) => {
    const now = paired.indexOf(index);
    if (now < 0 || after[now]!.name !== sheet.name) names.add(inFormula(sheet.name));
  });
  const touch = (index: number) => {
    touched.add(index);
    names.add(inFormula(after[index]!.name));
  };
  after.forEach((sheet, index) => {
    const from = paired[index];
    const was = from === null || from === undefined ? null : before[from]!;
    const isSame =
      was?.name === sheet.name &&
      Array.from({ length: Math.max(was.rows.length, sheet.rows.length) }).every((_, r) => {
        const [old, fresh] = [was.rows[r] ?? [], sheet.rows[r] ?? []];
        for (let c = 0; c < Math.max(old.length, fresh.length); c += 1) if ((old[c] ?? "") !== (fresh[c] ?? "")) return false;
        return true;
      });
    if (!isSame) touch(index);
  });
  const leads = after.map((sheet, index) => (touched.has(index) ? [] : sheet.rows.flat().filter((raw) => isFormula(raw) && (raw.includes("!") || MOVES_ALONE.test(raw))).map((raw) => raw.toLowerCase())));
  leads.forEach((formulas, index) => {
    if (formulas.some((raw) => MOVES_ALONE.test(raw))) touch(index);
  });
  for (let more = true; more; ) {
    more = false;
    leads.forEach((formulas, index) => {
      if (touched.has(index) || !formulas.some((raw) => [...names].some((name) => raw.includes(name)))) return;
      touch(index);
      more = true;
    });
  }
  return touched;
}

async function written(bytes: Uint8Array, title: string, sheets: Sheet[], known?: Uint8Array): Promise<Buffer> {
  const zip = await JSZip.loadAsync(bytes);
  const part = async (path: string) => {
    const text = await zip.file(path)?.async("string");
    if (text === undefined) throw new NotHandled(path);
    return text;
  };
  const relations = (text: string) => [...text.matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => ({ tag, id: attribute(tag, "Id")!, type: attribute(tag, "Type") ?? "", target: attribute(tag, "Target") ?? "" }));
  const pathFrom = (folder: string, target: string) => (target.startsWith("/") ? target.slice(1) : new URL(target, `http://x/${folder}/`).pathname.slice(1));

  let [book, bookLinks, types] = await Promise.all([part("xl/workbook.xml"), part("xl/_rels/workbook.xml.rels"), part("[Content_Types].xml")]);
  const list = /<sheets\b[^>]*>([\s\S]*?)<\/sheets>/.exec(book);
  if (!list) throw new NotHandled("workbook");
  const links = relations(bookLinks);
  const stylesPath = links.find((one) => one.type.endsWith("/styles"));
  if (!stylesPath) throw new NotHandled("styles");
  const styles = new Styles(await part(pathFrom("xl", stylesPath.target)));
  const days = /<workbookPr\b[^>]*\bdate1904="(?:1|true)"/.test(book) ? 1462 : 0;
  const entries = [...list[1]!.matchAll(/<sheet\b[^>]*?(?:\/>|><\/sheet>)/g)].map(([tag]) => {
    const link = /\s([\w.-]+:id)="([^"]*)"/.exec(tag);
    const target = links.find((one) => one.id === link?.[2])?.target;
    return { tag, name: attribute(tag, "name") ?? "", idName: link?.[1] ?? "r:id", link: link?.[2] ?? "", path: target ? pathFrom("xl", target) : "" };
  });

  // As it was opened from: the same cells, tidied the same way.
  const entriesOf = (read: { sheets: Sheet[] }) => read.sheets.map((sheet) => entries.findIndex((one) => one.name === sheet.name));
  let read = known ? await unzipped(known).then((text) => JSON.parse(text.toString("utf8")) as { sheets: Sheet[] }, () => null) : null;
  if (!read || entriesOf(read).includes(-1)) read = await readExcel(bytes);
  const before = cleanSheets(read.sheets);
  const entryOf = entriesOf(read);
  if (entryOf.includes(-1)) throw new NotHandled("sheet names");
  const paired = pairs(before, sheets);
  const touched = touchedBy(before, sheets, paired);
  const [was, now] = [computeSheets(before, undefined, new Set([...touched].flatMap((index) => paired[index] ?? []))), computeSheets(sheets, undefined, touched)];
  const currency = currencyOf(title, sheets);
  const realDates = datesCanBeReal(sheets);

  const place = new Map<number, number>();
  const renamed: [string, string][] = [];
  const listed: string[] = [];
  let sheetId = Math.max(0, ...entries.map((one) => Number(attribute(one.tag, "sheetId")) || 0));
  const usedLinks = new Set(links.map((one) => one.id));
  /** The first sheet Tensor added: what the file opens on, as it is what they asked for. */
  let front: { at: number; path: string } | null = null;
  for (const [index, sheet] of sheets.entries()) {
    const from = paired[index];
    if (from === null || from === undefined) {
      // Named as Excel names its own: some readers (exceljs among them) pass over a sheet called anything else.
      let n = 1;
      while (zip.file(`xl/worksheets/sheet${n}.xml`)) n += 1;
      let link = `rIdTensor${n}`;
      while (usedLinks.has(link)) link += "x";
      usedLinks.add(link);
      zip.file(`xl/worksheets/sheet${n}.xml`, newSheet(sheet, now[index]!, styles, days, currency, realDates));
      types = types.replace("</Types>", `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`);
      bookLinks = bookLinks.replace("</Relationships>", `<Relationship Id="${link}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${n}.xml"/></Relationships>`);
      sheetId += 1;
      front ??= { at: listed.length, path: `xl/worksheets/sheet${n}.xml` };
      listed.push(`<sheet name="${escaped(sheet.name)}" sheetId="${sheetId}" ${entries[0]!.idName}="${link}"/>`);
      continue;
    }
    const entry = entries[entryOf[from]!]!;
    place.set(entryOf[from]!, listed.length);
    if (before[from]!.name !== sheet.name) renamed.push([entry.name, sheet.name]);
    listed.push(before[from]!.name === sheet.name ? entry.tag : withAttribute(entry.tag, "name", sheet.name));
    if (!touched.has(index)) continue;
    const folder = entry.path.replace(/\/[^/]*$/, "");
    const own = zip.file(`${folder}/_rels/${entry.path.split("/").pop()}.rels`);
    const tables: Tables = [];
    for (const one of own ? relations(await own.async("string")) : []) {
      if (!one.type.endsWith("/table")) continue;
      const path = pathFrom(folder, one.target);
      const tag = /<table\b[^>]*>/.exec(await part(path))![0];
      if (attribute(tag, "headerRowCount") === "0") continue;
      const [start, end] = (attribute(tag, "ref") ?? "A1").split(":");
      tables.push({ path, top: placeOf(start!).row, left: placeOf(start!).col, right: placeOf(end ?? start!).col });
    }
    const done = changedSheet(await part(entry.path), before[from]!, sheet, was[from]!, now[index]!, styles, days, tables);
    zip.file(entry.path, done.xml);
    // A table's columns are named by its heading cells: when they differ, Excel says the file is damaged.
    for (const { path, at, words } of done.headings) {
      let column = -1;
      zip.file(path, (await part(path)).replace(/<tableColumn\b[^>]*>/g, (tag) => ((column += 1) === at ? withAttribute(tag, "name", words) : tag)));
    }
  }
  // Sheets they took out in Tensor; one that is only a chart was never here, and stays.
  entries.forEach((entry, at) => {
    if (place.has(at)) return;
    if (!entryOf.includes(at)) {
      place.set(at, listed.length);
      listed.push(entry.tag);
      return;
    }
    zip.remove(entry.path);
    zip.remove(`${entry.path.replace(/\/[^/]*$/, "")}/_rels/${entry.path.split("/").pop()}.rels`);
    types = types.replace(new RegExp(`<Override\\b[^>]*PartName="/${entry.path.replace(/[.]/g, "\\.")}"[^>]*>`), "");
    bookLinks = bookLinks.replace(links.find((one) => one.id === entry.link)?.tag ?? "", "");
  });

  book = book.replace(list[0], () => `<sheets>${listed.join("")}</sheets>`);
  book = book.replace(/<definedName\b[^>]*?>[\s\S]*?<\/definedName>/g, (all) => {
    const local = attribute(/^<definedName\b[^>]*>/.exec(all)![0], "localSheetId");
    if (local === null) return all;
    const to = place.get(Number(local));
    return to === undefined ? "" : all.replace(/\slocalSheetId="\d+"/, ` localSheetId="${to}"`);
  });
  book = book.replace(/<definedNames\b[^>]*>\s*<\/definedNames>/, "");
  book = book.replace(/\sactiveTab="(\d+)"/, (_, at: string) => ` activeTab="${place.get(Number(at)) ?? 0}"`).replace(/\sfirstSheet="\d+"/, "");
  if (front) {
    const { at, path } = front;
    book = /<workbookView\b/.test(book)
      ? book.replace(/<workbookView\b[^>]*>/, (tag) => withAttribute(tag, "activeTab", String(at)))
      : book.replace(/<sheets\b/, `<bookViews><workbookView activeTab="${at}"/></bookViews><sheets`);
    // Only one may be marked chosen: Excel takes two as a group, and types into both.
    for (const entry of entries) await unchosen(zip, entry.path);
    zip.file(path, (await part(path)).replace("<sheetView ", '<sheetView tabSelected="1" '));
  }
  // Worked out afresh as it opens; the order Excel last did it in may name cells that are gone.
  if (/<calcPr\b/.test(book)) book = book.replace(/<calcPr\b[^>]*>/, (tag) => withAttribute(tag, "fullCalcOnLoad", "1"));
  else {
    const after = ["definedNames", "externalReferences", "functionGroups", "sheets"].map((name) => new RegExp(`<${name}\\b[^>]*>[\\s\\S]*?</${name}>`).exec(book)).find(Boolean)!;
    const end = after.index + after[0].length;
    book = `${book.slice(0, end)}<calcPr calcId="0" fullCalcOnLoad="1"/>${book.slice(end)}`;
  }
  const chain = links.find((one) => one.type.endsWith("/calcChain"));
  if (chain) {
    zip.remove(pathFrom("xl", chain.target));
    bookLinks = bookLinks.replace(chain.tag, "");
    types = types.replace(/<Override\b[^>]*calcChain[^>]*>/, "");
  }
  if (renamed.length) {
    // Charts, names and pivots that point at a sheet by its old name.
    const naming = (name: string) => (/^[A-Za-z_][\w.]*$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`);
    const follow = (text: string) => renamed.reduce((now, [old, fresh]) => now.split(`${escaped(naming(old))}!`).join(`${escaped(naming(fresh))}!`).split(`${naming(old)}!`).join(`${naming(fresh)}!`), text);
    book = follow(book);
    for (const path of Object.keys(zip.files).filter((one) => /^xl\/charts\/chart[^/]*\.xml$/.test(one))) zip.file(path, follow(await part(path)));
  }
  zip.file("xl/workbook.xml", book);
  zip.file("xl/_rels/workbook.xml.rels", bookLinks);
  zip.file("[Content_Types].xml", types);
  zip.file(pathFrom("xl", stylesPath.target), styles.text);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", ...(bytes.byteLength > 500_000 ? { compressionOptions: { level: 1 } } : {}) });
}


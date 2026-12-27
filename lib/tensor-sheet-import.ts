/**
 * An Excel or CSV file they send, as a Tensor spreadsheet (lib/tensor-sheets.ts): every sheet, its
 * formulas kept as formulas, so Tensor works on their own file and never copies its figures out by
 * hand. And the same file as words, for the conversation (lib/tensor-chat-files.ts).
 */
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import { SHEETS_READ, type ChatFile } from "@/lib/tensor-chat-files";
import { columnName, computeSheets, isFormula, literal, MAX_COLUMNS, MAX_ROWS, MAX_SHEETS, shownValue, type Computed, type Sheet } from "@/lib/tensor-sheet-calc";
import { dayOf } from "@/lib/tensor-workbook/functions";
import { SheetError } from "@/lib/tensor-sheets";
import type { SheetCell, Workbook } from "@/lib/tensor-workbook/workbook";

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const isExcel = (name: string, type: string): boolean => type === XLSX_TYPE || /\.xls[xm]$/i.test(name);
export const isCsv = (name: string, type: string): boolean => /^text\/(csv|tab-separated-values)/i.test(type) || /\.(csv|tsv)$/i.test(name);

/** What a file may come to unpacked: a small zip can hold far more than the server should open. */
const MAX_UNPACKED = 80 * 1024 * 1024;

/** How large a zip says it is unpacked, from its own list of what is in it. */
function unpackedSize(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let at = view.byteLength - 22; at >= Math.max(0, view.byteLength - 65_557); at -= 1) {
    if (view.getUint32(at, true) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new SheetError("That is not an Excel file Tensor can open. If it is an old .xls or has a password, save it again as .xlsx without one.");
  let at = view.getUint32(end + 16, true);
  let total = 0;
  for (let n = view.getUint16(end + 10, true); n > 0 && at + 46 <= view.byteLength; n -= 1) {
    if (view.getUint32(at, true) !== 0x02014b50) break;
    total += view.getUint32(at + 24, true);
    at += 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return total;
}

/** Words as they are typed so they stay words: 007 and =note would otherwise become a number and a formula. */
function typedWords(text: string): string {
  return text !== "" && (text.startsWith("=") || text.startsWith("'") || typeof literal(text) !== "string") ? `'${text}` : text;
}

const two = (value: number) => String(value).padStart(2, "0");
/** A day of Excel's (45000.5) as it is typed: its date, its time of day, or both. */
function typedDate(day: number, date1904: boolean): string {
  // Excel's own count has a 29 February 1900 in it, which there never was.
  const date = new Date(Math.round(((date1904 ? day + 1462 : day) - 25_569) * 86_400) * 1000);
  if (Number.isNaN(date.getTime())) return "";
  const time = date.getUTCHours() || date.getUTCMinutes() ? `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}` : "";
  // A time of day alone is kept by Excel on its day nought.
  if (time && date.getUTCFullYear() < 1901) return time;
  const written = `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())}`;
  return time ? `${written} ${time}` : written;
}

const isDated = (format: string): boolean => /[ymdhs]/i.test(format.replace(/\[[^\]]*\]/g, "").replace(/"[^"]*"/g, "").replace(/\\./g, ""));

/** What a cell of the file holds as it would be typed here. */
function typed(cell: SheetCell, format: string, date1904: boolean): string {
  const { value } = cell;
  if (value === null) return "";
  if (cell.error) return String(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "string") return typedWords(value);
  if (format && format !== "General" && isDated(format)) return typedDate(value, date1904);
  return format.includes("%") ? `${Number((value * 100).toPrecision(12))}%` : String(Number(value.toPrecision(15)));
}

/** A file as read: all of it, however long, and the formulas that had to be kept as their figures. */
export type ReadWorkbook = { sheets: Sheet[]; fixed: number };

export async function readExcel(bytes: Uint8Array): Promise<ReadWorkbook> {
  if (unpackedSize(bytes) > MAX_UNPACKED) throw new SheetError("That Excel file is too large to open here.");
  const { formatOf, readWorkbook: openWorkbook } = await import("@/lib/tensor-workbook/workbook");
  let book: Workbook;
  try {
    book = openWorkbook(bytes);
  } catch {
    throw new SheetError("That Excel file could not be opened. It may be damaged or have a password.");
  }
  return sheetsOfBook(book, formatOf);
}

/** An open workbook's cells, as they are kept here. */
export function sheetsOfBook(book: Workbook, formatOf: (book: Workbook, style: number) => string): ReadWorkbook {
  const formats = new Map<number, string>();
  const formatFor = (style: number) => {
    let format = formats.get(style);
    if (format === undefined) formats.set(style, (format = formatOf(book, style)));
    return format;
  };
  /** What Excel itself last worked each formula out to. */
  const was = new Map<string, string>();
  const sheets = book.all.map((page, s): Sheet => {
    // A merged cell's words are its first cell's alone.
    const covered = new Set(page.merges.flatMap(({ bottom, left, right, top }) => (bottom - top > 5_000 ? [] : Array.from({ length: bottom - top + 1 }, (_, r) => Array.from({ length: right - left + 1 }, (_, c) => `${top + r}:${left + c}`)).flat().slice(1))));
    const rows: string[][] = [];
    for (const [r, line] of page.cells) {
      const cells: string[] = [];
      for (const [c, cell] of line) {
        if ((cell.value === null && !cell.formula) || (covered.size && covered.has(`${r}:${c}`))) continue;
        while (cells.length < c) cells.push("");
        const holds = typed(cell, formatFor(cell.style), book.date1904);
        if (cell.formula) was.set(`${s}:${r}:${c}`, cell.unknown ? "" : holds);
        cells[c] = cell.formula ?? holds;
      }
      if (!cells.length) continue;
      while (rows.length < r) rows.push([]);
      rows[r] = cells;
    }
    return { name: page.name, rows };
  });
  return keepExcelsFigures(sheets, was);
}

/** Two results that a person would call the same. */
function agree(ours: Computed | undefined, theirs: string): boolean {
  if (!ours) return theirs === "";
  if ("error" in ours) return ours.error === theirs;
  const wanted = dayOf(theirs) ?? literal(theirs);
  if (typeof wanted === "number") return Math.abs(Number(ours.value ?? 0) - wanted) <= Math.max(1e-6, Math.abs(wanted) * 1e-6);
  return shownValue(ours).trim() === String(wanted ?? "").trim() || shownValue(ours) === shownValue({ value: wanted });
}

/**
 * Their figures never change by being opened here: a formula that comes to something else than it
 * did in Excel (one Tensor does not know, or a link to another file) is kept as Excel's figure.
 * Each is tried on its own, from Excel's figures, so what uses such a cell stays a formula.
 */
function keepExcelsFigures(sheets: Sheet[], was: Map<string, string>): ReadWorkbook {
  if (!was.size) return { sheets, fixed: 0 };
  const placed = (s: number, r: number, c: number, raw: string) => (isFormula(raw) ? (was.get(`${s}:${r}:${c}`) ?? "") : raw);
  const figures = sheets.map((sheet, s) => ({ name: sheet.name, rows: sheet.rows.map((row, r) => row.map((raw, c) => placed(s, r, c, raw))) }));
  const computed = computeSheets(sheets, figures);
  let fixed = 0;
  for (const [key, theirs] of was) {
    const [s, r, c] = key.split(":").map(Number) as [number, number, number];
    // Never worked out in the file, or meant to change by the day.
    if (theirs === "" || /\b(?:TODAY|NOW|RAND|RANDBETWEEN)\s*\(/i.test(sheets[s]!.rows[r]![c]!)) continue;
    if (agree(computed[s]?.[r]?.[c], theirs)) continue;
    sheets[s]!.rows[r]![c] = theirs;
    fixed += 1;
  }
  return { sheets, fixed };
}

/** A CSV (or tab-separated) file as one sheet: every cell a value, never a formula. */
export function readCsv(text: string, name: string): ReadWorkbook {
  const words = text.replace(/^\uFEFF/, "");
  const start = words.slice(0, 2_000).split("\n")[0] ?? "";
  const between = ["\t", ";", ","].reduce((best, sign) => (start.split(sign).length > start.split(best).length ? sign : best), ",");
  const rows: string[][] = [[]];
  let cell = "";
  let quoted = false;
  const put = () => {
    const kept = /^[-+]?[\d.,]+%?$/.test(cell.trim()) ? (/^[-+]?0\d/.test(cell.trim()) ? `'${cell.trim()}` : cell.trim()) : cell.startsWith("=") || cell.startsWith("'") ? `'${cell}` : cell;
    rows[rows.length - 1]!.push(kept);
    cell = "";
  };
  for (let i = 0; i < words.length; i += 1) {
    const sign = words[i]!;
    if (quoted) {
      if (sign !== '"') cell += sign;
      else if (words[i + 1] === '"') cell += words[(i += 1)];
      else quoted = false;
    } else if (sign === '"' && cell === "") quoted = true;
    else if (sign === between) put();
    else if (sign === "\n" || sign === "\r") {
      if (sign === "\r" && words[i + 1] === "\n") i += 1;
      put();
      rows.push([]);
    } else cell += sign;
  }
  put();
  while (rows.length && rows[rows.length - 1]!.every((one) => one === "")) rows.pop();
  return { sheets: [{ name: name.replace(/\.[^.]+$/, "") || "Sheet1", rows }], fixed: 0 };
}

const TOP_ROWS = 60;
const LAST_ROWS = 8;

/**
 * A workbook as words: each sheet's rows under their real numbers, figures as they show. A long one
 * is its top and its end, with every column of figures added up over all its rows, so what it comes
 * to is known even where its rows are not all here.
 */
export function workbookWords(sheets: Sheet[], limit: number): string {
  const computed = computeSheets(sheets);
  const each = Math.floor((limit - 200) / Math.max(1, sheets.length));
  return sheets
    .map((sheet, s) => {
      const values = computed[s]!;
      const line = (r: number) => `${r + 1}: ${values[r]!.map((cell) => shownValue(cell).slice(0, 200)).join(" | ")}`;
      const wide = sheet.rows.reduce((most, row) => Math.max(most, row.length), 0);
      const formulas = sheet.rows.reduce((count, row) => count + row.filter(isFormula).length, 0);
      const head = `Sheet "${sheet.name}": ${sheet.rows.length} rows, ${wide} columns (A to ${columnName(Math.max(0, wide - 1))})${formulas ? `, ${formulas} formulas` : ""}`;
      const whole = [head, ...sheet.rows.map((_, r) => line(r))].join("\n");
      if (whole.length <= each) return whole;
      const totals = Array.from({ length: wide }, (_, c) => {
        const figures = values.flatMap((row) => {
          const cell = row[c];
          return cell && "value" in cell && typeof cell.value === "number" ? [cell.value] : [];
        });
        if (figures.length < 5) return null;
        const added = figures.reduce((total, value) => total + value, 0);
        const plain = (value: number) => String(Number(value.toPrecision(12)));
        return `${columnName(c)} (${shownValue(values[0]?.[c]).slice(0, 60)}): ${figures.length} figures, sum ${plain(added)}, average ${plain(added / figures.length)}, lowest ${plain(figures.reduce((a, b) => Math.min(a, b)))}, highest ${plain(figures.reduce((a, b) => Math.max(a, b)))}`;
      }).filter(Boolean);
      const end = [`... (rows left out here; the figures below are over all ${sheet.rows.length} rows)`, ...Array.from({ length: Math.min(LAST_ROWS, sheet.rows.length) }, (_, n) => line(sheet.rows.length - Math.min(LAST_ROWS, sheet.rows.length) + n)), ...totals].join("\n").slice(0, Math.floor(each / 2));
      let top = head;
      for (let r = 0; r < Math.min(TOP_ROWS, sheet.rows.length); r += 1) {
        const next = `${top}\n${line(r)}`;
        if (next.length + end.length + 1 > each) break;
        top = next;
      }
      return `${top}\n${end}`;
    })
    .join("\n\n");
}

/** The sheets of a file, if it is one of figures. */
export async function readWorkbook(name: string, type: string, bytes: Uint8Array): Promise<ReadWorkbook | null> {
  if (isExcel(name, type)) return readExcel(bytes);
  if (isCsv(name, type)) return readCsv(new TextDecoder("utf-8", { fatal: false }).decode(bytes), name);
  return null;
}

type Admin = ReturnType<typeof createAdminClient>;
const unzipped = promisify(gunzip);

/** A file they sent in this conversation, by its name, opened as sheets a spreadsheet can start from. */
export async function sheetsOfFile(admin: Admin, chatId: string, asked: string): Promise<ReadWorkbook & { name: string; key: string }> {
  const { data, error } = await admin.from("tensor_chat_messages").select("files").eq("chat_id", chatId).eq("role", "user").not("files", "is", null).order("created_at", { ascending: false }).limit(50);
  if (error) throw error;
  const files = ((data ?? []) as { files: ChatFile[] | null }[]).flatMap((row) => row.files ?? []).filter((file) => isExcel(file.name, file.type) || isCsv(file.name, file.type));
  const wanted = asked.trim().toLowerCase();
  const file = files.find((one) => one.name.toLowerCase() === wanted) ?? files.find((one) => one.name.toLowerCase().includes(wanted));
  if (!file) throw new SheetError(files.length ? `There is no such file here. They sent: ${[...new Set(files.map((one) => one.name))].slice(0, 10).join(", ")}.` : "They have sent no Excel or CSV file in this conversation.");
  const { getFile } = await import("@/lib/storage/files");
  // Read once already, when it came.
  const before = await getFile("tensor-files", `${file.key}${SHEETS_READ}`).catch(() => null);
  let read: ReadWorkbook | null = null;
  if (before?.ok) read = await unzipped(Buffer.from(await before.arrayBuffer())).then((text) => JSON.parse(text.toString("utf8")) as ReadWorkbook, () => null);
  else await before?.body?.cancel().catch(() => undefined);
  if (!read) {
    const kept = await getFile("tensor-files", file.key);
    if (!kept?.ok) throw new SheetError(`${file.name} could not be opened just now. Try again.`);
    const { sheetJob } = await import("@/lib/tensor-sheet-jobs");
    read = await sheetJob("read", file.name, file.type, new Uint8Array(await kept.arrayBuffer()));
  }
  if (!read?.sheets.length) throw new SheetError(`${file.name} has nothing in it to open.`);
  if (read.sheets.length > MAX_SHEETS) throw new SheetError(`${file.name} has ${read.sheets.length} sheets; a spreadsheet here holds ${MAX_SHEETS}.`);
  // Never cut short in silence: totals of part of it would look like totals of all of it.
  for (const sheet of read.sheets) {
    if (sheet.rows.length > MAX_ROWS) throw new SheetError(`The sheet ${sheet.name} in ${file.name} has ${sheet.rows.length.toLocaleString("en")} rows; a spreadsheet here holds ${MAX_ROWS.toLocaleString("en")}. Work on the file on your computer instead, or tell them plainly.`);
    if (sheet.rows.some((row) => row.length > MAX_COLUMNS)) throw new SheetError(`The sheet ${sheet.name} in ${file.name} is wider than ${MAX_COLUMNS} columns, more than a spreadsheet here holds.`);
  }
  return { ...read, name: file.name, key: file.key };
}

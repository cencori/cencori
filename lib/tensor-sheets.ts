/**
 * Spreadsheets a bot makes for its person (database/brimble/8930_tensor_sheets.sql), as documents
 * are (lib/tensor-documents.ts): written with write_sheet in a conversation, opened from a card
 * there into the panel, edited by the person, and downloaded as Excel or CSV. Each cell is kept as
 * typed, formulas included; lib/tensor-sheet-calc.ts works them out.
 */
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import {
  cellName,
  columnName,
  computeSheets,
  isFormula,
  MAX_CELL_CHARS,
  MAX_COLUMNS,
  MAX_ROWS,
  MAX_SHEET_NAME_CHARS,
  MAX_SHEETS,
  parseCell,
  shownValue,
  type Computed,
  type Sheet,
} from "@/lib/tensor-sheet-calc";
import { figuresSaid, linkTyped, typedInFormulas } from "@/lib/tensor-sheet-typed";

type Admin = ReturnType<typeof createAdminClient>;

export const SHEETS_TABLE = "tensor_sheets";
const TABLE = SHEETS_TABLE;
const COLUMNS = "id, user_id, bot_id, chat_id, title, sheets, source, created_at, updated_at";

export const MAX_TITLE_CHARS = 200;
/** The most a spreadsheet's cells may come to, as stored. */
export const MAX_SHEETS_CHARS = 5_000_000;
/** The most cells one write_sheet may change at once. */
export const MAX_CHANGES = 500;
/** The rows of each sheet a bot is given back when it reads one. */
const ROWS_READ = 300;
/** Longer than this, the cells are kept packed: every save writes all of them. */
const PACKED_FROM_CHARS = 200_000;
/** The most the packed cells may come to: the table takes no more (database/brimble/9110). */
const MAX_PACKED_CHARS = 3_900_000;

/** `at` is the updated_at the file was kept with: while the two are the same, the file holds every cell as it is. */
export type SheetSource = { key: string; name: string; at?: string };

export type TensorSpreadsheet = {
  id: string;
  user_id: string;
  bot_id: string | null;
  chat_id: string | null;
  title: string;
  sheets: Sheet[];
  /** The Excel file it was started from: its download is that same file, with the changes in it. */
  source?: SheetSource | null;
  created_at: string;
  updated_at: string;
};

export class SheetError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A title as kept: one line, trimmed, never empty. */
export function cleanTitle(value: unknown, fallback = "Untitled spreadsheet"): string {
  const title = typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS) : "";
  return title || fallback;
}

/** A sheet's name as Excel allows it: none of []:*?/\, at most 31 characters, never empty. */
export function cleanSheetName(value: unknown, fallback: string): string {
  const name = typeof value === "string" ? value.replace(/[[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_SHEET_NAME_CHARS).trim() : "";
  return name || fallback;
}

/** A cell as kept: its text as typed. Numbers and TRUE/FALSE are written as they would be typed. */
function cleanCell(value: unknown, where: string): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value !== "string") throw new SheetError(`Cell ${where} is not text, a number or TRUE/FALSE.`);
  const text = value.replace(/\r\n?/g, "\n");
  if (text.length > MAX_CELL_CHARS) throw new SheetError(`Cell ${where} is longer than ${MAX_CELL_CHARS.toLocaleString("en")} characters.`);
  return text;
}

/** Rows without the empty cells at their ends, and without empty rows at the bottom. */
function trimmed(rows: string[][]): string[][] {
  const out = rows.map((row) => {
    let end = row.length;
    while (end > 0 && row[end - 1] === "") end -= 1;
    return row.slice(0, end);
  });
  while (out.length && out[out.length - 1]!.length === 0) out.pop();
  return out;
}

/** Names each unique (Excel will not open two sheets of one name), in order. */
function uniqueNames(sheets: Sheet[]): Sheet[] {
  const taken = new Set<string>();
  return sheets.map((sheet) => {
    let name = sheet.name;
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) {
      const suffix = ` (${n})`;
      name = `${sheet.name.slice(0, MAX_SHEET_NAME_CHARS - suffix.length).trim()}${suffix}`;
    }
    taken.add(name.toLowerCase());
    return name === sheet.name ? sheet : { ...sheet, name };
  });
}

/** Formulas with the names of sheets that need quotes in them: =Loan terms!B3 cannot be read, ='Loan terms'!B3 can. */
function quotedNames(sheets: Sheet[]): Sheet[] {
  const need = sheets.map((sheet) => sheet.name).filter((name) => /[^\w.]|^\d/.test(name)).sort((a, b) => b.length - a.length);
  if (!need.length) return sheets;
  const bare = new RegExp(`(?<![\\w'.])(${need.map((name) => name.replace(/[.+^${}()|[\]\\]/g, "\\$&")).join("|")})(?=!\\$?[A-Za-z])`, "gi");
  const quoted = (raw: string) =>
    raw
      .split(/("(?:[^"]|"")*"|'(?:[^']|'')*'(?=!))/)
      .map((part, at) => (at % 2 ? part : part.replace(bare, (name) => `'${name.replace(/'/g, "''")}'`)))
      .join("");
  return sheets.map((sheet) => ({ ...sheet, rows: sheet.rows.map((row) => row.map((raw) => (isFormula(raw) && raw.includes("!") ? quoted(raw) : raw))) }));
}

/** Sheets gone over already, and not changed since: a long one is not gone over three times on its way in. */
const cleaned = new WeakSet<object>();

/** A spreadsheet's sheets as kept, from what a bot or the panel sent; within every limit, or a SheetError saying which. */
export function cleanSheets(value: unknown): Sheet[] {
  if (Array.isArray(value) && cleaned.has(value)) return value as Sheet[];
  if (!Array.isArray(value) || value.length === 0) throw new SheetError("Give the spreadsheet at least one sheet, each with its name and rows.");
  if (value.length > MAX_SHEETS) throw new SheetError(`A spreadsheet can have at most ${MAX_SHEETS} sheets.`);
  const sheets = value.map((given, index): Sheet => {
    const sheet = given && typeof given === "object" ? (given as { name?: unknown; rows?: unknown }) : {};
    const name = cleanSheetName(sheet.name, `Sheet${index + 1}`);
    const rows = sheet.rows ?? [];
    if (!Array.isArray(rows)) throw new SheetError(`The rows of ${name} should be a list of rows, each a list of cells.`);
    if (rows.length > MAX_ROWS) throw new SheetError(`A sheet can have at most ${MAX_ROWS.toLocaleString("en")} rows; ${name} has ${rows.length.toLocaleString("en")}.`);
    const cells = rows.map((row, r) => {
      if (row === null || row === undefined) return [];
      if (!Array.isArray(row)) throw new SheetError(`Row ${r + 1} of ${name} should be a list of cells.`);
      if (row.length > MAX_COLUMNS) throw new SheetError(`A sheet can have at most ${MAX_COLUMNS} columns (A to AZ); row ${r + 1} of ${name} has ${row.length}.`);
      return row.map((cell, c) => cleanCell(cell, `${name}!${cellName(r, c)}`));
    });
    return { name, rows: trimmed(cells) };
  });
  const kept = quotedNames(uniqueNames(sheets));
  if (JSON.stringify(kept).length > MAX_SHEETS_CHARS) throw new SheetError("That spreadsheet is too large to keep. Split it into smaller ones.");
  cleaned.add(kept);
  return kept;
}

export type CellChange = { sheet?: unknown; cell?: unknown; value?: unknown };

/**
 * The sheets with some cells changed: each change names its cell ("B3") and, when not the first
 * sheet, its sheet. A sheet named that is not there yet is added.
 */
export function applyChanges(sheets: Sheet[], changes: unknown): Sheet[] {
  if (!Array.isArray(changes) || changes.length === 0) throw new SheetError("Say which cells to change, each with its cell (like B3) and value.");
  if (changes.length > MAX_CHANGES) throw new SheetError(`Change at most ${MAX_CHANGES} cells at once, or write the spreadsheet whole.`);
  // Left to the first sheet, changes meant for a summary went over the rows of the file they had sent.
  if (sheets.length > 1 && changes.some((change) => typeof (change as CellChange | null)?.sheet !== "string" || !(change as { sheet: string }).sheet.trim())) {
    throw new SheetError(`Nothing was changed: this spreadsheet has ${sheets.length} sheets (${sheets.map((sheet) => sheet.name).join(", ")}), so every change must name its sheet.`);
  }
  const next = sheets.map((sheet) => ({ name: sheet.name, rows: sheet.rows.map((row) => [...row]) }));
  for (const given of changes as CellChange[]) {
    const place = typeof given?.cell === "string" ? parseCell(given.cell) : null;
    if (!place) throw new SheetError(`${JSON.stringify(given?.cell ?? "")} is not a cell. Name cells like B3.`);
    if (place.row >= MAX_ROWS || place.col >= MAX_COLUMNS) throw new SheetError(`${String(given.cell)} is beyond a sheet's ${MAX_ROWS.toLocaleString("en")} rows and columns A to AZ.`);
    const wanted = typeof given.sheet === "string" && given.sheet.trim() ? cleanSheetName(given.sheet, "") : "";
    let sheet = wanted ? next.find((one) => one.name.toLowerCase() === wanted.toLowerCase()) : next[0];
    if (!sheet) {
      if (next.length >= MAX_SHEETS) throw new SheetError(`There is no sheet called ${wanted}, and a spreadsheet can have at most ${MAX_SHEETS} sheets.`);
      sheet = { name: wanted, rows: [] };
      next.push(sheet);
    }
    while (sheet.rows.length <= place.row) sheet.rows.push([]);
    const row = sheet.rows[place.row]!;
    while (row.length <= place.col) row.push("");
    row[place.col] = cleanCell(given.value, `${sheet.name}!${String(given.cell).toUpperCase()}`);
  }
  return cleanSheets(next);
}

/** A formula as it reads once copied some rows down and columns across: its cells move with it, except where $ holds them. */
export function movedFormula(raw: string, down: number, across: number): string {
  const column = (held: string, name: string) => {
    if (held) return `$${name}`;
    const at = parseCell(`${name}1`)!.col + across;
    return at < 0 || at >= MAX_COLUMNS ? null : columnName(at);
  };
  return raw
    .split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/)
    .map((part, at) =>
      at % 2
        ? part
        : part.replace(/(?<![\w.$])(?:(\$?)([A-Za-z]{1,2})(\$?)([1-9]\d*)(?![\w(!.])|(\$?)([A-Za-z]{1,2}):(\$?)([A-Za-z]{1,2})(?![\w(!.$]))/g, (_, heldCol, col, heldRow, row, heldFrom, from, heldTo, to) => {
            if (from) {
              const ends = [column(heldFrom, from), column(heldTo, to)];
              return ends.includes(null) ? "#REF!" : ends.join(":");
            }
            const name = column(heldCol, col);
            const line = heldRow ? Number(row) : Number(row) + down;
            return name === null || line < 1 ? "#REF!" : `${name}${heldRow}${line}`;
          }),
    )
    .join("");
}

/**
 * The sheets with cells copied across or down, as dragging a cell's corner does: `from` ("B3:B9")
 * into `to` ("C3:M9"). So a year of months is written once, not twelve times. A figure or words
 * already in the way are never written over. On a sheet the bot is writing now (`fresh`), a total put
 * right under the first row moves to under the list instead: its formulas already say where the
 * list ends.
 */
export function filled(sheets: Sheet[], fill: unknown, fresh: (name: string) => boolean = () => false): Sheet[] {
  if (!Array.isArray(fill) || fill.length === 0) throw new SheetError("Say what to fill: each with from (like B3:B9) and to (like C3:M9).");
  if (fill.length > MAX_CHANGES) throw new SheetError(`Fill at most ${MAX_CHANGES} ranges at once.`);
  const next = sheets.map((sheet) => ({ name: sheet.name, rows: sheet.rows.map((row) => [...row]) }));
  const range = (value: unknown) => {
    const ends = typeof value === "string" ? value.replace(/\$/g, "").split(":") : [];
    const [first, last] = [parseCell(ends[0] ?? ""), parseCell(ends[1] ?? ends[0] ?? "")];
    if (!first || !last || ends.length > 2) throw new SheetError(`${JSON.stringify(value ?? "")} is not a range. Name ranges like C3:M9.`);
    const box = { top: Math.min(first.row, last.row), left: Math.min(first.col, last.col), bottom: Math.max(first.row, last.row), right: Math.max(first.col, last.col) };
    if (box.bottom >= MAX_ROWS || box.right >= MAX_COLUMNS) throw new SheetError(`${String(value)} is beyond a sheet's ${MAX_ROWS.toLocaleString("en")} rows and columns A to AZ.`);
    return box;
  };
  for (const given of fill as { sheet?: unknown; from?: unknown; to?: unknown }[]) {
    const wanted = typeof given?.sheet === "string" ? cleanSheetName(given.sheet, "") : "";
    if (!wanted && next.length > 1) throw new SheetError(`Nothing was written: there are ${next.length} sheets (${next.map((sheet) => sheet.name).join(", ")}), so every fill must name its sheet.`);
    const sheet = wanted ? next.find((one) => one.name.toLowerCase() === wanted.toLowerCase()) : next[0];
    if (!sheet) throw new SheetError(`There is no sheet called ${wanted}.`);
    const from = range(given.from);
    const to = range(given.to);
    const source = Array.from({ length: from.bottom - from.top + 1 }, (_, r) => Array.from({ length: from.right - from.left + 1 }, (_, c) => sheet.rows[from.top + r]?.[from.left + c] ?? ""));
    if (source.flat().every((cell) => cell === "")) throw new SheetError(`${sheet.name}!${String(given.from)} is empty, so there is nothing to fill from.`);
    const under = Math.max(from.bottom + 1, to.top);
    if (fresh(sheet.name) && to.bottom >= under && to.left === from.left && to.right === from.right) {
      const blocked = (row: number) => sheet.rows[row]?.slice(to.left, to.right + 1).some((cell) => cell !== "" && !isFormula(cell)) ?? false;
      let first = under;
      while (first <= to.bottom && !blocked(first)) first += 1;
      // Not when a table beside the list would be cut in two.
      const alone = sheet.rows.slice(first).every((row) => row.slice(to.right + 2).every((cell) => cell === ""));
      if (first <= to.bottom && alone) sheet.rows.splice(first, 0, ...Array.from({ length: to.bottom + 1 - first }, (): string[] => []));
    }
    const round = (value: number, size: number) => ((value % size) + size) % size;
    for (let row = to.top; row <= to.bottom; row += 1) {
      for (let col = to.left; col <= to.right; col += 1) {
        if (row >= from.top && row <= from.bottom && col >= from.left && col <= from.right) continue;
        const [r, c] = [round(row - from.top, source.length), round(col - from.left, source[0]!.length)];
        const raw = source[r]![c]!;
        if (raw === "") continue;
        const value = isFormula(raw) ? movedFormula(raw, row - from.top - r, col - from.left - c) : raw;
        const there = sheet.rows[row]?.[col] ?? "";
        if (there !== "" && !isFormula(there) && there !== value) {
          throw new SheetError(`Nothing was written: ${sheet.name}!${cellName(row, col)} already holds ${JSON.stringify(there.slice(0, 40))}, and filling ${String(given.to)} would write over it. Fill only empty cells, or clear it with changes first.`);
        }
        while (sheet.rows.length <= row) sheet.rows.push([]);
        const line = sheet.rows[row]!;
        while (line.length <= col) line.push("");
        line[col] = value;
      }
    }
  }
  return cleanSheets(next);
}

/** The most cells named to the page as just written: beyond it, the spreadsheet simply shows as it is. */
const CELLS_TOLD = 4_000;

/** The cells that differ after a write, by sheet and place ("0:4:2" is the first sheet's C5), for the page to show them landing. */
export function cellsWritten(before: Sheet[], after: Sheet[]): string {
  const cells: string[] = [];
  after.forEach((sheet, s) => {
    const was = before.find((one) => one.name === sheet.name)?.rows ?? [];
    sheet.rows.forEach((row, r) => row.forEach((raw, c) => raw !== (was[r]?.[c] ?? "") && cells.push(`${s}:${r}:${c}`)));
  });
  return cells.length > CELLS_TOLD ? "none" : cells.join(",") || "none";
}

/** A file's sheets with what the bot adds: whole new sheets after its own, then changes to cells. */
export function startedFrom(file: Sheet[], added: unknown, changes: unknown): Sheet[] {
  const more = added === undefined ? [] : cleanSheets(added);
  // One given under a name the file has takes its place only when the file's is empty: theirs is never written over.
  const taken = more.find((sheet) => file.some((one) => one.name.toLowerCase() === sheet.name.toLowerCase() && one.rows.length));
  if (taken) throw new SheetError(`The file already has a sheet called ${taken.name}, and it is opened as it is. Give only new sheets, under names of their own, and use changes for cells in its sheets.`);
  const all = cleanSheets([...file.filter((one) => !more.some((sheet) => sheet.name.toLowerCase() === one.name.toLowerCase())), ...more]);
  return changes === undefined ? all : applyChanges(all, changes);
}

/** Cells as the table keeps them: a long spreadsheet's packed, in a list of one, as the table asks for a list. */
export async function packed(sheets: Sheet[]): Promise<unknown[]> {
  const text = JSON.stringify(sheets);
  if (text.length <= PACKED_FROM_CHARS) return sheets;
  const small = (await promisify(gzip)(text)).toString("base64");
  if (small.length > MAX_PACKED_CHARS) throw new SheetError("That spreadsheet is too large to keep. Split it into smaller ones.");
  return [{ packed: small }];
}

/** Cells as they are worked with, from how the table keeps them. */
export async function unpacked(kept: unknown): Promise<Sheet[]> {
  const small = Array.isArray(kept) ? (kept[0] as { packed?: unknown } | undefined)?.packed : undefined;
  if (typeof small !== "string") return (kept ?? []) as Sheet[];
  return JSON.parse((await promisify(gunzip)(Buffer.from(small, "base64"))).toString("utf8")) as Sheet[];
}

const opened = async (row: unknown): Promise<TensorSpreadsheet> => ({ ...(row as TensorSpreadsheet), sheets: await unpacked((row as TensorSpreadsheet).sheets) });

export async function createSpreadsheet(
  admin: Admin,
  input: { userId: string; botId: string | null; chatId: string | null; title: unknown; sheets: unknown; source?: SheetSource | null },
): Promise<TensorSpreadsheet> {
  const sheets = cleanSheets(input.sheets);
  const { data, error } = await admin
    .from(TABLE)
    .insert({ user_id: input.userId, bot_id: input.botId, chat_id: input.chatId, title: cleanTitle(input.title), sheets: await packed(sheets), ...(input.source ? { source: input.source } : {}) })
    .select(COLUMNS)
    .single();
  if (error) throw error;
  return opened(data);
}

export async function readSpreadsheet(admin: Admin, userId: string, id: string): Promise<TensorSpreadsheet | null> {
  if (!UUID.test(id)) return null;
  const { data, error } = await admin.from(TABLE).select(COLUMNS).eq("id", id).eq("user_id", userId).is("archived_at", null).maybeSingle();
  if (error) throw error;
  return data ? opened(data) : null;
}

/** Their spreadsheets, newest first: of one conversation, or all of theirs (without their cells). */
export async function listSpreadsheets(admin: Admin, userId: string, options: { chatId?: string; limit?: number } = {}): Promise<TensorSpreadsheet[]> {
  let query = admin.from(TABLE).select("id, user_id, bot_id, chat_id, title, created_at, updated_at").eq("user_id", userId).is("archived_at", null);
  if (options.chatId) query = query.eq("chat_id", options.chatId);
  const { data, error } = await query.order("updated_at", { ascending: false }).limit(Math.min(Math.max(options.limit ?? 20, 1), 100));
  if (error) throw error;
  return ((data ?? []) as Omit<TensorSpreadsheet, "sheets">[]).map((row) => ({ ...row, sheets: [] }));
}

/** The spreadsheet a bot means: by its id, or by its title among the conversation's (then theirs). */
export async function findSpreadsheet(admin: Admin, userId: string, chatId: string | null, asked: string): Promise<TensorSpreadsheet | null> {
  const wanted = asked.trim();
  if (!wanted) return null;
  if (UUID.test(wanted)) return readSpreadsheet(admin, userId, wanted);
  const named = (all: TensorSpreadsheet[]) => all.find((one) => one.title.toLowerCase() === wanted.toLowerCase()) ?? null;
  const found = (chatId ? named(await listSpreadsheets(admin, userId, { chatId, limit: 50 })) : null) ?? named(await listSpreadsheets(admin, userId, { limit: 100 }));
  return found ? readSpreadsheet(admin, userId, found.id) : null;
}

/** Someone else changed it first: read it again, and make the change to what it is now. */
export class SheetMoved extends SheetError {
  constructor() {
    super("The spreadsheet has just changed. Look again, then make your change.", 409);
  }
}

/**
 * Keeps a change to a spreadsheet: its title, its sheets, the file they are in, or all of these.
 * With `was` (its updated_at as it was read), only if nobody has changed it since.
 */
export async function updateSpreadsheet(
  admin: Admin,
  userId: string,
  id: string,
  change: { title?: unknown; sheets?: unknown; source?: SheetSource },
  was?: string,
): Promise<TensorSpreadsheet> {
  // A new name alone is no change to the cells: what is being typed in it still goes over this revision.
  const patch: Record<string, unknown> = change.sheets !== undefined || change.source !== undefined ? { updated_at: new Date().toISOString() } : {};
  if (change.title !== undefined) patch.title = cleanTitle(change.title);
  if (change.sheets !== undefined) patch.sheets = await packed(cleanSheets(change.sheets));
  if (change.source !== undefined) patch.source = change.sheets !== undefined ? { ...change.source, at: patch.updated_at } : change.source;
  let query = admin.from(TABLE).update(patch).eq("id", id).eq("user_id", userId).is("archived_at", null);
  if (was !== undefined) query = query.eq("updated_at", was);
  const { data, error } = await query.select(COLUMNS).maybeSingle();
  if (error) throw error;
  if (!data) {
    if (was !== undefined && (await readSpreadsheet(admin, userId, id))) throw new SheetMoved();
    throw new SheetError("That spreadsheet does not exist.", 404);
  }
  return opened(data);
}

/** Puts a spreadsheet away; it no longer opens or shows. */
export async function archiveSpreadsheet(admin: Admin, userId: string, id: string): Promise<boolean> {
  const { data, error } = await admin.from(TABLE).update({ archived_at: new Date().toISOString() }).eq("id", id).eq("user_id", userId).is("archived_at", null).select("id");
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
}

/** A spreadsheet for its panel or page: its cells as typed and, with them, each cell as shown. */
export function spreadsheetJson(sheet: TensorSpreadsheet, withSheets = true) {
  return {
    id: sheet.id,
    title: sheet.title,
    ...(withSheets
      ? {
          sheets: sheet.sheets,
          values: computeSheets(sheet.sheets).map((rows) => rows.map((row) => row.map(shownValue))),
        }
      : {}),
    botId: sheet.bot_id,
    chatId: sheet.chat_id,
    createdAt: sheet.created_at,
    updatedAt: sheet.updated_at,
  };
}

/** Formulas that came to an error, for the bot that wrote them: "Sales!D4 =B4/C4 is #DIV/0!". */
export function formulaProblems(sheets: Sheet[], computed: Computed[][][] = computeSheets(sheets), most = 10): string[] {
  const found: string[] = [];
  sheets.forEach((sheet, s) =>
    sheet.rows.forEach((row, r) =>
      row.forEach((raw, c) => {
        const cell = computed[s]?.[r]?.[c];
        if (found.length < most && isFormula(raw) && cell && "error" in cell) found.push(`${sheet.name}!${cellName(r, c)} ${raw} is ${cell.error}`);
      }),
    ),
  );
  return found;
}

/** Cells a formula names one by one (B10, 'My Costs'!C4), not as part of a range or inside words. */
function cellsNamed(raw: string): { sheet: string | null; cell: string }[] {
  const plain = raw.replace(/"(?:[^"]|"")*"/g, '""');
  const found: { sheet: string | null; cell: string }[] = [];
  for (const match of plain.matchAll(/(?:('(?:[^']|'')+'|[A-Za-z_][\w.]*)!)?(\$?[A-Za-z]{1,2}\$?\d+)(:\$?[A-Za-z]{1,2}\$?\d+)?(?![\w(!])/g)) {
    if (match[3] || /[\w$!:.]/.test(plain[match.index - 1] ?? "")) continue;
    found.push({ sheet: match[1] ? match[1].replace(/^'|'$/g, "").replace(/''/g, "'") : null, cell: match[2]!.replace(/\$/g, "").toUpperCase() });
  }
  return found;
}

/**
 * Formulas that name an empty cell, for the bot that wrote them: "Plan!F3 =1/(1+B10) uses B10,
 * which is empty". Counting rows wrong is its commonest slip, and the sheet then works out to
 * figures that look right.
 */
export function emptyCellsUsed(sheets: Sheet[], most = 10, all: Sheet[] = sheets): string[] {
  const byName = new Map(all.map((sheet) => [sheet.name.toLowerCase(), sheet]));
  const found: string[] = [];
  for (const sheet of sheets) {
    sheet.rows.forEach((row, r) =>
      row.forEach((raw, c) => {
        if (found.length >= most || !isFormula(raw)) return;
        for (const named of cellsNamed(raw)) {
          const from = byName.get((named.sheet ?? sheet.name).toLowerCase());
          const at = parseCell(named.cell);
          if (!from || !at || (from.rows[at.row]?.[at.col] ?? "") !== "") continue;
          found.push(`${sheet.name}!${cellName(r, c)} ${raw} uses ${named.sheet ? `${from.name}!` : ""}${named.cell}, which is empty`);
          break;
        }
      }),
    );
  }
  return found;
}

const CHECK_CHARS = 7_000;
const CHECK_ROWS = 45;

/** What the sheet came to, row by row under its real row numbers, for the bot to read over before it says it is done. */
export function workedOut(sheets: Sheet[], computed: Computed[][][] = computeSheets(sheets)): string {
  const each = Math.floor(CHECK_CHARS / Math.max(1, sheets.length));
  return sheets
    .map((sheet, s) => {
      const lines = sheet.rows.map((row, r) => `${r + 1}: ${row.map((_, c) => shownValue(computed[s]?.[r]?.[c]).slice(0, 40)).join(" | ")}`);
      // A long sheet by its top and its end, where the totals are.
      const some = lines.length > CHECK_ROWS ? [...lines.slice(0, CHECK_ROWS - 15), "...", ...lines.slice(-15)] : lines;
      let text = some.join("\n");
      if (text.length > each) text = `${text.slice(0, Math.floor(each * 0.7))}\n...\n${text.slice(-Math.floor(each * 0.3))}`;
      return `[${sheet.name}] columns from A\n${text}`;
    })
    .join("\n");
}

/** The cells written since `before`, the rest left empty, and the sheets that have any: what was there already is not the bot's to answer for. */
function writtenSince(sheets: Sheet[], before: Sheet[]): { cells: Sheet[]; places: number[] } {
  const places: number[] = [];
  const cells = sheets.map((sheet, s) => {
    const was = before.find((one) => one.name === sheet.name)?.rows ?? [];
    let any = false;
    const rows = sheet.rows.map((row, r) =>
      row.map((raw, c) => {
        if (raw === (was[r]?.[c] ?? "")) return "";
        any = true;
        return raw;
      }),
    );
    if (any) places.push(s);
    return { name: sheet.name, rows };
  });
  return { cells, places };
}

/** More rows than this, and only the sheets written are worked out. */
const FEW_ROWS = 5_000;
const isFew = (sheets: Sheet[]) => sheets.reduce((sum, sheet) => sum + sheet.rows.length, 0) <= FEW_ROWS;

/** The spreadsheet with the figures typed by hand now linked to where it already has them (lib/tensor-sheet-typed.ts). `said`: what they wrote, whose figures stay as they gave them. */
export function withLinks(sheets: Sheet[], before: Sheet[] = [], said = ""): { sheets: Sheet[]; linked: number } {
  const { cells, places } = writtenSince(sheets, before);
  const only = isFew(sheets) ? undefined : new Set(places);
  return linkTyped(cells, sheets, new Set(before.map((sheet) => sheet.name)), (now) => computeSheets(now, undefined, only), figuresSaid(said));
}

/**
 * What a bot is told once its spreadsheet is written: formulas that broke, ones that use empty
 * cells, and what it all came to. `before`: what was there already, which it is not told of again.
 */
export function afterWriting(sheets: Sheet[], before: Sheet[] = []): Record<string, unknown> {
  if (!sheets.some((sheet) => sheet.rows.some((row) => row.some(isFormula)))) return {};
  const { cells, places } = writtenSince(sheets, before);
  // Of a long file with a sheet added, only the new sheet and what it needs.
  const all = computeSheets(sheets, undefined, !isFew(sheets) && places.length ? new Set(places) : undefined);
  const typed = typedInFormulas(cells, sheets, all, new Set(before.map((one) => one.name)));
  const by_hand = typed.length ? { typed_in_formulas: typed, link: "Put the cell named in place of the figure, with changes, so these follow when it changes." } : {};
  const problems = formulaProblems(cells, all);
  const empty = emptyCellsUsed(cells, 10, sheets);
  const told = places.length ? places : sheets.map((_, s) => s);
  const [shown, computed] = [told.map((s) => sheets[s]!), told.map((s) => all[s]!)];
  return {
    ...(problems.length ? { formula_errors: problems, fix: "These formulas came to errors: fix them with changes before you tell them it is done." } : {}),
    ...by_hand,
    ...(empty.length ? { empty_cells_used: empty, look: "These formulas use an empty cell. Unless it is left for them to fill in, it is the wrong row or column: fix it with changes." } : {}),
    came_to: workedOut(shown, computed),
    check: "Read came_to before you answer: each figure should be what its row and column say it is, and sensible for what they asked. A figure that is wrong, or is another row's, means its formula points at the wrong cell: fix it with changes, by the row numbers here. Before you say which is the most, least, first or last, compare every figure in that column here and name the right one the first time.",
  };
}

/** Which part of a spreadsheet a bot asks to read: a sheet, its rows from one to another, or the rows with some words in them. */
export type Part = { sheet?: string; from?: number; to?: number; find?: string };

/**
 * A spreadsheet as a bot reads it: each sheet's cells as typed, and what each formula came to. A
 * long sheet is given a part at a time, the part it asks for, each row under its real number.
 */
export function spreadsheetForBot(sheet: TensorSpreadsheet, part: Part = {}) {
  const wanted = part.sheet?.trim().toLowerCase();
  if (wanted && !sheet.sheets.some((one) => one.name.toLowerCase() === wanted)) {
    throw new SheetError(`There is no sheet called ${part.sheet}. Its sheets: ${sheet.sheets.map((one) => one.name).join(", ")}.`);
  }
  const computed = computeSheets(sheet.sheets);
  const find = part.find?.trim().toLowerCase();
  const start = Math.max(1, Math.floor(part.from ?? 1));
  const end = Math.floor(part.to ?? Number.POSITIVE_INFINITY);
  const isPart = Boolean(find) || start > 1 || end !== Number.POSITIVE_INFINITY;
  return {
    spreadsheet: sheet.id,
    title: sheet.title,
    sheets: sheet.sheets.flatMap((one, s) => {
      if (wanted && one.name.toLowerCase() !== wanted) return [];
      const shown = (r: number, c: number) => shownValue(computed[s]?.[r]?.[c]);
      const rows: number[] = [];
      let matches = 0;
      for (let r = start - 1; r < Math.min(one.rows.length, end); r += 1) {
        if (find && !one.rows[r]!.some((raw, c) => raw.toLowerCase().includes(find) || shown(r, c).toLowerCase().includes(find))) continue;
        matches += 1;
        if (rows.length < ROWS_READ) rows.push(r);
      }
      const results: Record<string, string> = {};
      for (const r of rows) one.rows[r]!.forEach((raw, c) => isFormula(raw) && (results[cellName(r, c)] = shown(r, c)));
      const isCut = matches > rows.length;
      return [
        {
          name: one.name,
          rows_in_all: one.rows.length,
          ...(isPart ? { headings: one.rows[0] ?? [], rows: Object.fromEntries(rows.map((r) => [r + 1, one.rows[r]!])) } : { rows: rows.map((r) => one.rows[r]!) }),
          ...(Object.keys(results).length ? { formula_results: results } : {}),
          ...(find ? { rows_found: matches } : {}),
          ...(isCut
            ? {
                note: `Only ${rows.length} of ${matches} rows are here, up to row ${rows[rows.length - 1]! + 1}. Read on with from, or look for rows with find. For a total, a count or an average over all of them, never add up what you see here: put a formula in the spreadsheet (SUMIFS, COUNTIFS, AVERAGEIFS) and read what it comes to.`,
              }
            : {}),
        },
      ];
    }),
  };
}

/** What a bot is told about the spreadsheets of its conversation, so it can change one by name. */
export function spreadsheetsLine(sheets: TensorSpreadsheet[]): string {
  if (!sheets.length) return "";
  const lines = sheets.slice(0, 8).map((one) => `- "${one.title}" (spreadsheet ${one.id}), last changed ${one.updated_at.slice(0, 10)}`);
  return `Spreadsheets you have made in this conversation, newest first (they may have edited them since; read one with read_sheet before changing it):\n${lines.join("\n")}`;
}

/** A file name from a title: letters, digits and dashes. */
export function sheetFileName(title: string, extension: string): string {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "spreadsheet";
  return `${base}.${extension}`;
}

/** The errors Excel itself knows; any other is left for Excel to work out again. */
const EXCEL_ERRORS = new Set(["#N/A", "#REF!", "#NAME?", "#DIV/0!", "#NULL!", "#VALUE!", "#NUM!"]);

/** Functions newer than Excel 2007, which its files name with this prefix: without it Excel shows #NAME?. */
const NEWER = /(?<![\w.])(XLOOKUP|MAXIFS|MINIFS|TEXTJOIN|CONCAT|SWITCH|IFS|IFNA|DAYS|RANK\.EQ|RANK\.AVG|MODE\.SNGL|STDEV\.S|STDEV\.P|VAR\.S|VAR\.P|PERCENTILE\.INC|QUARTILE\.INC)(?=\s*\()/gi;

/** A formula as an Excel file keeps it: no =, newer functions by their full names, words in quotes untouched. */
export function excelFormula(raw: string): string {
  return raw
    .slice(1)
    .split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/)
    .map((part, at) => (at % 2 ? part : part.replace(NEWER, (name) => `_xlfn.${name.toUpperCase()}`)))
    .join("");
}

/** The spreadsheet as an Excel file: their own file with the changes in it, when it was started from one; else a new one. */
export async function spreadsheetFile(sheet: TensorSpreadsheet): Promise<{ bytes: Buffer; extension: "xlsx" | "xlsm" }> {
  if (sheet.source && /\.xls[xm]$/i.test(sheet.source.name)) {
    const { getFile } = await import("@/lib/storage/files");
    const kept = await getFile("tensor-files", sheet.source.key).catch(() => null);
    if (kept?.ok) {
      const { sheetJob } = await import("@/lib/tensor-sheet-jobs");
      const theirs = Buffer.from(await kept.arrayBuffer());
      // Nothing was changed since it was kept: it is given as it is, not read and written all over again.
      const isSame = Boolean(sheet.source.at) && Date.parse(sheet.source.at!) === Date.parse(sheet.updated_at);
      const made = async () => {
        // What the file holds, read when it was kept: reading it again is most of the work on a long one.
        const { SHEETS_READ } = await import("@/lib/tensor-chat-files");
        const beside = await getFile("tensor-files", `${sheet.source!.key}${SHEETS_READ}`).catch(() => null);
        const read = beside?.ok ? new Uint8Array(await beside.arrayBuffer()) : undefined;
        if (!beside?.ok) await beside?.body?.cancel().catch(() => undefined);
        return sheetJob("into", new Uint8Array(theirs), sheet.title, sheet.sheets, read);
      };
      const bytes = isSame ? theirs : await made();
      // One with macros opens only under its own kind of name.
      if (bytes) return { bytes, extension: /\.xlsm$/i.test(sheet.source.name) ? "xlsm" : "xlsx" };
    } else await kept?.body?.cancel().catch(() => undefined);
    // Changed in the editor, this file is the spreadsheet. One made again from its cells would lose
    // the looks and charts in it, and the next change made to that one would lose them for good.
    if (sheet.source.key.startsWith("sheets/")) throw new SheetError("The spreadsheet could not be opened just now. Try again shortly.", 503);
  }
  const { sheetJob } = await import("@/lib/tensor-sheet-jobs");
  return { bytes: await sheetJob("make", sheet), extension: "xlsx" };
}

/** A new Excel file: every sheet, formulas kept as formulas (Excel works them out again on opening), dressed by lib/tensor-sheet-look.ts. */
export async function spreadsheetXlsx(sheet: TensorSpreadsheet): Promise<Buffer> {
  const [{ default: ExcelJS }, { currencyOf, datesCanBeReal, fileValue, sheetLook }] = await Promise.all([import("exceljs"), import("@/lib/tensor-sheet-look")]);
  const book = new ExcelJS.Workbook();
  book.creator = "Tensor";
  book.title = sheet.title;
  book.calcProperties.fullCalcOnLoad = true;
  const computed = computeSheets(sheet.sheets);
  const currency = currencyOf(sheet.title, sheet.sheets);
  const realDates = datesCanBeReal(sheet.sheets);
  sheet.sheets.forEach((one, s) => {
    const page = book.addWorksheet(one.name);
    const look = sheetLook(one, computed[s]!, currency, realDates);
    one.rows.forEach((row, r) =>
      row.forEach((raw, c) => {
        if (raw === "") return;
        const target = page.getCell(r + 1, c + 1);
        const done = computed[s]?.[r]?.[c];
        if (isFormula(raw)) {
          const result = !done ? undefined : "error" in done ? (EXCEL_ERRORS.has(done.error) ? { error: done.error } : undefined) : (done.value ?? undefined);
          target.value = { formula: excelFormula(raw), ...(result !== undefined ? { result } : {}) } as never;
        } else target.value = fileValue(raw, realDates).value as never;
        const { role, format, right } = look.cells.get(`${r}:${c}`) ?? {};
        if (format) target.numFmt = format;
        if (role) target.font = { bold: true, ...(role === "title" ? { size: 14 } : {}) };
        // No borders: a phone's preview draws the sides left out in black.
        if (role === "heading") target.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF2F2F2" } };
        if (right) target.alignment = { horizontal: "right" };
      }),
    );
    look.widths.forEach((width, c) => (page.getColumn(c + 1).width = width));
    if (look.frozen) page.views = [{ state: "frozen", ySplit: look.frozen }];
  });
  return Buffer.from(await book.xlsx.writeBuffer());
}

/**
 * One sheet as CSV, each cell as shown. Words that a spreadsheet would read as a formula (=, +, -,
 * @ first) start with ' so opening the file runs nothing.
 */
export function sheetCsv(sheet: TensorSpreadsheet, index: number): string {
  const one = sheet.sheets[index];
  if (!one) throw new SheetError("That spreadsheet has no such sheet.", 404);
  const computed = computeSheets(sheet.sheets)[index] ?? [];
  const width = one.rows.reduce((most, row) => Math.max(most, row.length), 0);
  const lines = one.rows.map((row, r) =>
    Array.from({ length: width }, (_, c) => {
      const done = computed[r]?.[c];
      let text = shownValue(done);
      if (done && "value" in done && typeof done.value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
      return /[",\n\r]/.test(text) || /^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    }).join(","),
  );
  // With a byte-order mark, so Excel reads ₦ and other signs as they are.
  return `﻿${lines.join("\r\n")}\r\n`;
}

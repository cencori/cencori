/**
 * What a spreadsheet's cells come to (lib/tensor-sheets.ts): each cell is kept as typed (a number,
 * words, or a formula starting with =), and worked out here as a spreadsheet does. The same file
 * is in tensor-by-cencori (app/lib/tensor/sheet-calc.ts), so a cell shows the same in the panel as
 * in its download and in what a bot reads back. Change both together.
 */
import FormulaParser from "fast-formula-parser";

/** One sheet (a tab): its name, and its cells row by row, as typed. */
export type Sheet = { name: string; rows: string[][] };
export type Value = number | string | boolean | null;
/** A worked-out cell: its value, or the error it came to ("#DIV/0!"). */
export type Computed = { value: Value } | { error: string };

export const MAX_SHEETS = 10;
export const MAX_ROWS = 2000;
/** A to AZ. */
export const MAX_COLUMNS = 52;
export const MAX_CELL_CHARS = 2000;
export const MAX_SHEET_NAME_CHARS = 31;

/** 0 is A, 25 is Z, 26 is AA. */
export function columnName(index: number): string {
  let n = index + 1;
  let name = "";
  while (n > 0) {
    const rest = (n - 1) % 26;
    name = String.fromCharCode(65 + rest) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

/** A cell's name from its place, counted from 0: (1, 2) is C2. */
export function cellName(row: number, col: number): string {
  return `${columnName(col)}${row + 1}`;
}

/** A cell's place, counted from 0, from its name ("C2"); null when it is not one. */
export function parseCell(name: string): { row: number; col: number } | null {
  const match = /^\s*([A-Za-z]{1,2})([1-9]\d{0,5})\s*$/.exec(name);
  if (!match) return null;
  let col = 0;
  for (const letter of match[1]!.toUpperCase()) col = col * 26 + (letter.charCodeAt(0) - 64);
  return { row: Number(match[2]) - 1, col: col - 1 };
}

export function isFormula(raw: string): boolean {
  return raw.length > 1 && raw.startsWith("=");
}

const NUMBER = /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?(?:[eE][-+]?\d+)?$/;

/**
 * What a typed cell that is not a formula holds: a number ("1,200", "12.5", "15%"), TRUE or FALSE,
 * or its words. A leading ' keeps it as words ("'007").
 */
export function literal(raw: string): Value {
  if (raw === "") return null;
  if (raw.startsWith("'")) return raw.slice(1);
  const text = raw.trim();
  if (/^(true|false)$/i.test(text)) return text.toLowerCase() === "true";
  const percent = text.endsWith("%");
  const body = percent ? text.slice(0, -1).trim() : text;
  if (/\d/.test(body) && NUMBER.test(body)) {
    const number = Number(body.replace(/,/g, ""));
    if (Number.isFinite(number)) return percent ? number / 100 : number;
  }
  return raw;
}

const { FormulaError } = FormulaParser;

/** A formula's result as kept: one value, or its error. */
function settle(result: unknown): Computed {
  if (result instanceof FormulaError) return { error: result.error };
  if (Array.isArray(result)) return settle(Array.isArray(result[0]) ? result[0][0] : result[0]);
  if (result === null || result === undefined) return { value: 0 };
  if (typeof result === "number") return Number.isFinite(result) ? { value: result } : { error: "#NUM!" };
  if (typeof result === "string" || typeof result === "boolean") return { value: result };
  return { error: "#VALUE!" };
}

/**
 * Every cell of a spreadsheet worked out, in the shape of its rows: a formula's result, or the
 * value typed. A formula that leads back to itself is #REF!, a function it does not know #NAME?,
 * and one that cannot be read #ERROR!.
 */
export function computeSheets(sheets: Sheet[]): Computed[][][] {
  const byName = new Map(sheets.map((sheet, index) => [sheet.name.toLowerCase(), index]));
  const kept: (Computed | undefined)[][][] = sheets.map((sheet) => sheet.rows.map((row) => new Array<Computed | undefined>(row.length)));
  const working = new Set<string>();
  const toParser = (cell: Computed) => ("error" in cell ? new FormulaError(cell.error) : cell.value);

  const parser = new FormulaParser({
    onCell: ({ sheet, row, col }) => {
      const index = byName.get(sheet.toLowerCase());
      return index === undefined ? FormulaError.REF : toParser(cellAt(index, row - 1, col - 1));
    },
    onRange: (range) => {
      const index = byName.get(range.sheet.toLowerCase());
      if (index === undefined) return [[FormulaError.REF]];
      const rows = sheets[index]!.rows;
      const width = rows.reduce((most, row) => Math.max(most, row.length), 0);
      // A whole column (A:A) or row reaches to the end of the sheet as it is, not a million rows.
      const lastRow = Math.min(range.to.row, Math.max(rows.length, range.from.row));
      const lastCol = Math.min(range.to.col, Math.max(width, range.from.col));
      const out: unknown[][] = [];
      for (let row = range.from.row; row <= lastRow; row += 1) {
        const line: unknown[] = [];
        for (let col = range.from.col; col <= lastCol; col += 1) line.push(toParser(cellAt(index, row - 1, col - 1)));
        out.push(line);
      }
      return out;
    },
  });

  function cellAt(sheet: number, row: number, col: number): Computed {
    const raw = sheets[sheet]?.rows[row]?.[col] ?? "";
    if (!isFormula(raw)) return { value: literal(raw) };
    const known = kept[sheet]?.[row]?.[col];
    if (known) return known;
    const key = `${sheet}:${row}:${col}`;
    if (working.has(key)) return { error: "#REF!" };
    working.add(key);
    let result: Computed;
    try {
      result = settle(parser.parse(raw.slice(1), { sheet: sheets[sheet]!.name, row: row + 1, col: col + 1 }));
    } catch (error) {
      result =
        error instanceof FormulaError
          ? { error: /not implemented/i.test(error.message ?? "") ? "#NAME?" : error.error }
          : { error: "#ERROR!" };
    } finally {
      working.delete(key);
    }
    kept[sheet]![row]![col] = result;
    return result;
  }

  // Top to bottom, left to right: a running total down a column finds the row above already done.
  return sheets.map((sheet, index) => sheet.rows.map((row, r) => row.map((_, c) => cellAt(index, r, c))));
}

/** A worked-out cell as a spreadsheet shows it: 0.30000000000000004 as 0.3, TRUE, #DIV/0!. */
export function shownValue(cell: Computed | undefined): string {
  if (!cell) return "";
  if ("error" in cell) return cell.error;
  const { value } = cell;
  if (value === null) return "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "number") return String(Number(value.toPrecision(12)));
  return value;
}

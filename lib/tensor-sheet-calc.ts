/**
 * What a spreadsheet's cells come to (lib/tensor-sheets.ts): each cell is kept as typed (a number,
 * words, or a formula starting with =), and worked out as a spreadsheet does. The engine is the
 * editor's own (lib/tensor-workbook, copied from the desktop app), so a cell shows the same on the
 * page as in its download and in what a bot reads back. Here are the limits a spreadsheet is kept
 * within on the server.
 */
export { cellName, columnName, computeSheets, isFormula, literal, parseCell, shownValue, type Computed, type Sheet, type Value } from "@/lib/tensor-workbook/calc";

export const MAX_SHEETS = 30;
export const MAX_ROWS = 25_000;
/** A to AZ. */
export const MAX_COLUMNS = 52;
export const MAX_CELL_CHARS = 2000;
export const MAX_SHEET_NAME_CHARS = 31;

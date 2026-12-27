/**
 * A spreadsheet as the Excel file it is, for the editor on the page (the desktop app's own: looks,
 * charts, filters and all, which cells alone cannot hold). The editor is given the whole file and
 * gives the whole file back; from then on that file is what the spreadsheet is kept in, and its
 * cells are read out of it for Tensor (lib/tensor-sheet-import.ts). What Tensor writes afterwards
 * goes into the same file, cell by cell (lib/tensor-sheet-download.ts).
 */
import { promisify } from "node:util";
import { gzip } from "node:zlib";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import { SHEETS_READ } from "@/lib/tensor-chat-files";
import type { Sheet } from "@/lib/tensor-sheet-calc";
import { LONG_ROWS, sheetJob } from "@/lib/tensor-sheet-jobs";
import { cleanSheets, sheetFileName, SheetError, SheetMoved, SHEETS_TABLE, spreadsheetFile, updateSpreadsheet, type TensorSpreadsheet } from "@/lib/tensor-sheets";

type Admin = ReturnType<typeof createAdminClient>;

/** The most a file saved from the page may be: past this Next.js cuts a request's body short. */
export const MAX_FILE_BYTES = 9 * 1024 * 1024;
const TYPES = {
  xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
const folderOf = (id: string) => `sheets/${id}/`;

/** Lets go of a file kept here, and of what was read of it. */
async function dropFile(key: string): Promise<void> {
  const { removeFiles } = await import("@/lib/storage/files");
  await removeFiles("tensor-files", [key, `${key}${SHEETS_READ}`]);
}

/** Keeps beside a long file what it holds, so that writing into it next time need not read it. The file is whole without it. */
async function keepRead(key: string, sheets: Sheet[]): Promise<void> {
  if (!isLongSheet(sheets)) return;
  const { putFile } = await import("@/lib/storage/files");
  const small = new Uint8Array(await promisify(gzip)(JSON.stringify({ fixed: 0, sheets })));
  const { error } = await putFile("tensor-files", `${key}${SHEETS_READ}`, small, "application/gzip");
  if (error) console.error("[Tensor Sheets] What a file holds was not kept beside it", error);
}
const isLongSheet = (sheets: Sheet[]) => sheets.reduce((sum, one) => sum + one.rows.length, 0) > LONG_ROWS;

/** Keeps the file the editor gave back, if the spreadsheet is still as it was when it was given out. `cells` are what it holds, where they are known. */
export async function keepSpreadsheetFile(admin: Admin, userId: string, sheet: TensorSpreadsheet, bytes: Uint8Array, was: string, cells?: Sheet[]): Promise<TensorSpreadsheet> {
  if (sheet.updated_at !== was) throw new SheetMoved();
  if (bytes.byteLength > MAX_FILE_BYTES) throw new SheetError("That spreadsheet is too large to keep here.", 413);
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new SheetError("That is not an Excel file.");
  const extension = /\.xlsm$/i.test(sheet.source?.name ?? "") ? "xlsm" : "xlsx";
  const name = sheetFileName(sheet.title, extension);
  const { putFile } = await import("@/lib/storage/files");
  const key = `${folderOf(sheet.id)}${crypto.randomUUID()}/${name}`;
  const drop = (old: string) => dropFile(old).catch((error: unknown) => console.error("[Tensor Sheets] An older copy was not removed", error));
  let kept: TensorSpreadsheet;
  try {
    // Both at once: each is seconds of a long file's saving. Settled, so what was stored can be dropped.
    const [stored, read] = await Promise.allSettled([putFile("tensor-files", key, bytes, TYPES[extension]), cells ?? sheetJob("read", "sheet.xlsx", TYPES.xlsx, bytes).then((book) => book!.sheets)]);
    if (read.status === "rejected") throw read.reason;
    if (stored.status === "rejected") throw stored.reason;
    if (stored.value.error) throw new Error(stored.value.error);
    const sheets = cleanSheets(read.value);
    await keepRead(key, sheets);
    kept = await updateSpreadsheet(admin, userId, sheet.id, { sheets, source: { key, name } }, was);
  } catch (error) {
    await drop(key);
    throw error;
  }
  // The copy this one takes the place of. The file they sent in the conversation is theirs, and stays.
  if (sheet.source?.key.startsWith(folderOf(sheet.id))) await drop(sheet.source.key);
  return kept;
}

type SheetFile = Awaited<ReturnType<typeof spreadsheetFile>>;
/** The long files being made now, by spreadsheet and revision: whoever else asks waits for the same one. */
const making = new Map<string, Promise<SheetFile>>();

/**
 * The Excel file to open. After Tensor writes in a long one, putting the changes into their file
 * takes the server up to half a minute, so what came of it is kept: only the first to open it waits.
 */
export async function openSpreadsheetFile(admin: Admin, sheet: TensorSpreadsheet): Promise<SheetFile> {
  const { source } = sheet;
  const isKept = Boolean(source?.at) && Date.parse(source!.at!) === Date.parse(sheet.updated_at);
  if (isKept || !isLongSheet(sheet.sheets)) return spreadsheetFile(sheet);
  const id = `${sheet.id} ${sheet.updated_at}`;
  const under = making.get(id);
  if (under) return under;
  const made = spreadsheetFile(sheet);
  making.set(id, made);
  void made
    .then((file) => keepMade(admin, sheet, file))
    .catch((error: unknown) => console.error("[Tensor Sheets] A file made for opening was not kept", error))
    .finally(() => making.delete(id));
  return made;
}

/** Longer than between two changes of one piece of work. */
const SETTLED_MS = 8_000;
const waiting = new Map<string, ReturnType<typeof setTimeout>>();

/** Makes the file to open before it is asked for, once Tensor has stopped changing it: made at every change, it slowed the very work it was for. */
export function makeAhead(admin: Admin, sheet: TensorSpreadsheet): void {
  if (!isLongSheet(sheet.sheets)) return;
  clearTimeout(waiting.get(sheet.id));
  waiting.set(
    sheet.id,
    setTimeout(() => {
      waiting.delete(sheet.id);
      openSpreadsheetFile(admin, sheet).catch((error: unknown) => console.error("[Tensor Sheets] A file was not made ahead", error));
    }, SETTLED_MS),
  );
}

/** Keeps a file made from the spreadsheet as it stands, which is no change to it: its revision stays. */
async function keepMade(admin: Admin, sheet: TensorSpreadsheet, { bytes, extension }: SheetFile): Promise<void> {
  if (bytes.byteLength > MAX_FILE_BYTES) return;
  const { putFile } = await import("@/lib/storage/files");
  const name = sheetFileName(sheet.title, extension);
  const key = `${folderOf(sheet.id)}${crypto.randomUUID()}/${name}`;
  const stored = await putFile("tensor-files", key, new Uint8Array(bytes), TYPES[extension]);
  if (stored.error) throw new Error(stored.error);
  await keepRead(key, sheet.sheets);
  const { data, error } = await admin
    .from(SHEETS_TABLE)
    .update({ source: { at: sheet.updated_at, key, name } })
    .eq("id", sheet.id)
    .eq("user_id", sheet.user_id)
    .eq("updated_at", sheet.updated_at)
    .select("id")
    .maybeSingle();
  // Changed meanwhile: this one is of no use, and the one it came from still is.
  const spare = error || !data ? key : sheet.source?.key.startsWith(folderOf(sheet.id)) ? sheet.source.key : null;
  if (spare) await dropFile(spare);
  if (error) throw error;
}

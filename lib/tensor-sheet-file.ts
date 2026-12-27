/**
 * A spreadsheet as the Excel file it is, for the editor on the page (the desktop app's own: looks,
 * charts, filters and all, which cells alone cannot hold). The editor is given the whole file and
 * gives the whole file back; from then on that file is what the spreadsheet is kept in, and its
 * cells are read out of it for Tensor (lib/tensor-sheet-import.ts). What Tensor writes afterwards
 * goes into the same file, cell by cell (lib/tensor-sheet-download.ts).
 */
import type { createAdminClient } from "@/lib/supabaseAdmin";
import { sheetJob } from "@/lib/tensor-sheet-jobs";
import { cleanSheets, sheetFileName, SheetError, SheetMoved, updateSpreadsheet, type TensorSpreadsheet } from "@/lib/tensor-sheets";

type Admin = ReturnType<typeof createAdminClient>;

/** The most a file saved from the page may be: past this Next.js cuts a request's body short. */
export const MAX_FILE_BYTES = 9 * 1024 * 1024;
const TYPES = {
  xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
const folderOf = (id: string) => `sheets/${id}/`;

/** Keeps the file the editor gave back, if the spreadsheet is still as it was when it was given out. */
export async function keepSpreadsheetFile(admin: Admin, userId: string, sheet: TensorSpreadsheet, bytes: Uint8Array, was: string): Promise<TensorSpreadsheet> {
  if (sheet.updated_at !== was) throw new SheetMoved();
  if (bytes.byteLength > MAX_FILE_BYTES) throw new SheetError("That spreadsheet is too large to keep here.", 413);
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new SheetError("That is not an Excel file.");
  const read = await sheetJob("read", "sheet.xlsx", TYPES.xlsx, bytes);
  const sheets = cleanSheets(read!.sheets);
  const extension = /\.xlsm$/i.test(sheet.source?.name ?? "") ? "xlsm" : "xlsx";
  const name = sheetFileName(sheet.title, extension);
  const { putFile, removeFiles } = await import("@/lib/storage/files");
  const key = `${folderOf(sheet.id)}${crypto.randomUUID()}/${name}`;
  const stored = await putFile("tensor-files", key, bytes, TYPES[extension]);
  if (stored.error) throw new Error(stored.error);
  const drop = (old: string) => removeFiles("tensor-files", [old]).catch((error: unknown) => console.error("[Tensor Sheets] An older copy was not removed", error));
  let kept: TensorSpreadsheet;
  try {
    kept = await updateSpreadsheet(admin, userId, sheet.id, { sheets, source: { key, name } }, was);
  } catch (error) {
    await drop(key);
    throw error;
  }
  // The copy this one takes the place of. The file they sent in the conversation is theirs, and stays.
  if (sheet.source?.key.startsWith(folderOf(sheet.id))) await drop(sheet.source.key);
  return kept;
}

/**
 * The heavy work on a long spreadsheet: reading an Excel file, working out its formulas, writing it
 * again. One server answers everybody, and a file of 25,000 rows holds it for seconds, so work that
 * long is done on a thread of its own (scripts/build-sheet-worker.mjs builds what it runs), one at a
 * time, for the memory it takes. Short work is quicker done where it is asked for.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";

import type { Sheet } from "@/lib/tensor-sheet-calc";
import { SheetError, type TensorSpreadsheet } from "@/lib/tensor-sheets";

/** What there is to do. Each runs the same here or on the thread. */
export const JOBS = {
  read: async (name: string, type: string, bytes: Uint8Array) => (await import("@/lib/tensor-sheet-import")).readWorkbook(name, type, bytes),
  words: async (name: string, type: string, bytes: Uint8Array, limit: number) => {
    const { readWorkbook, workbookWords } = await import("@/lib/tensor-sheet-import");
    const book = await readWorkbook(name, type, bytes);
    return book ? workbookWords(book.sheets, limit) : null;
  },
  into: async (bytes: Uint8Array, title: string, sheets: Sheet[]) => (await import("@/lib/tensor-sheet-download")).intoTheirFile(bytes, title, sheets),
  make: async (sheet: TensorSpreadsheet) => (await import("@/lib/tensor-sheets")).spreadsheetXlsx(sheet),
  check: async (sheets: Sheet[]) => (await import("@/lib/tensor-sheets")).afterWriting(sheets),
  look: async (sheet: TensorSpreadsheet, asked: unknown) => (await import("@/lib/tensor-sheets")).spreadsheetForBot(sheet, asked as never),
  dress: async (bytes: Uint8Array, asked: unknown) => (await import("@/lib/tensor-sheet-dress")).dressed(bytes, asked),
} as const;
export type Jobs = typeof JOBS;
export type JobAnswer = { done: unknown } | { refused: string; status: number } | { failed: string };

/** A file this large, or a spreadsheet this long, is worth the thread. */
const LONG_BYTES = 200 * 1024;
const LONG_ROWS = 2_000;
const WORKER = path.join(process.cwd(), ".sheet-worker", "worker.mjs");
const MOST_MS = 90_000;
const MOST_MEMORY_MB = 1_200;

const rowsOf = (sheets: Sheet[]) => sheets.reduce((sum, sheet) => sum + sheet.rows.length, 0);
const isLong = (given: unknown): boolean =>
  given instanceof Uint8Array
    ? given.byteLength > LONG_BYTES
    : Array.isArray(given)
      ? given.every((one) => Array.isArray((one as Sheet | null)?.rows)) && rowsOf(given as Sheet[]) > LONG_ROWS
      : Array.isArray((given as TensorSpreadsheet | null)?.sheets) && rowsOf((given as TensorSpreadsheet).sheets) > LONG_ROWS;

/** The one before it, finished or not: they go one at a time. */
let last: Promise<unknown> = Promise.resolve();

export async function sheetJob<K extends keyof Jobs>(name: K, ...given: Parameters<Jobs[K]>): Promise<Awaited<ReturnType<Jobs[K]>>> {
  const here = () => (JOBS[name] as (...all: unknown[]) => Promise<unknown>)(...given) as Promise<Awaited<ReturnType<Jobs[K]>>>;
  // Not built on a developer's machine or in tests: done here.
  if (!given.some(isLong) || !existsSync(WORKER)) return here();
  const turn = last.then(() => onThread(name, given));
  last = turn.catch(() => undefined);
  return (await turn) as Awaited<ReturnType<Jobs[K]>>;
}

function onThread(name: string, given: unknown[]): Promise<unknown> {
  return new Promise((done, fail) => {
    const worker = new Worker(WORKER, { workerData: { given, name }, resourceLimits: { maxOldGenerationSizeMb: MOST_MEMORY_MB } });
    const tooLarge = () => fail(new SheetError("That spreadsheet is too large to work on here.", 413));
    const late = setTimeout(() => {
      tooLarge();
      void worker.terminate();
    }, MOST_MS);
    worker.once("message", (answer: JobAnswer) => {
      clearTimeout(late);
      if ("done" in answer) done(answer.done instanceof Uint8Array ? Buffer.from(answer.done.buffer, answer.done.byteOffset, answer.done.byteLength) : answer.done);
      else fail("refused" in answer ? new SheetError(answer.refused, answer.status) : new Error(answer.failed));
      void worker.terminate();
    });
    worker.once("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(late);
      if (error.code === "ERR_WORKER_OUT_OF_MEMORY") tooLarge();
      else fail(error);
    });
    worker.once("exit", () => {
      clearTimeout(late);
      fail(new Error("The spreadsheet's thread ended before it answered."));
    });
  });
}

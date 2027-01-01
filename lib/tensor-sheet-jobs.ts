/**
 * The heavy work on a long spreadsheet: reading an Excel file, working out its formulas, writing it
 * again. One server answers everybody, and a file of 25,000 rows holds it for seconds, so work that
 * long is done on a thread of its own (scripts/build-sheet-worker.mjs builds what it runs), one at a
 * time, for the memory it takes. The thread stays for a while after: the next job, which is often
 * the same spreadsheet's, then finds it warm. Short work is quicker done where it is asked for.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import type { Worker } from "node:worker_threads";

import type { Sheet } from "@/lib/tensor-sheet-calc";
import { SheetError, type TensorSpreadsheet } from "@/lib/tensor-sheets";

/** What there is to do. Each runs the same here or on the thread. */
export const JOBS = {
  read: async (name: string, type: string, bytes: Uint8Array) => (await import("@/lib/tensor-sheet-import")).readWorkbook(name, type, bytes),
  /** A file they sent: its words for the conversation, and all of it as read, packed, so it is read this once. */
  open: async (name: string, type: string, bytes: Uint8Array, limit: number) => {
    const { readWorkbook, workbookWords } = await import("@/lib/tensor-sheet-import");
    const book = await readWorkbook(name, type, bytes);
    return book ? { read: new Uint8Array(gzipSync(JSON.stringify(book))), words: workbookWords(book.sheets, limit) } : null;
  },
  into: async (bytes: Uint8Array, title: string, sheets: Sheet[], read?: Uint8Array) => (await import("@/lib/tensor-sheet-download")).intoTheirFile(bytes, title, sheets, read),
  make: async (sheet: TensorSpreadsheet) => (await import("@/lib/tensor-sheets")).spreadsheetXlsx(sheet),
  link: async (sheets: Sheet[], before?: Sheet[], said?: string) => (await import("@/lib/tensor-sheets")).withLinks(sheets, before, said),
  check: async (sheets: Sheet[], before?: Sheet[]) => (await import("@/lib/tensor-sheets")).afterWriting(sheets, before),
  look: async (sheet: TensorSpreadsheet, asked: unknown) => (await import("@/lib/tensor-sheets")).spreadsheetForBot(sheet, asked as never),
  dress: async (bytes: Uint8Array, asked: unknown) => (await import("@/lib/tensor-sheet-dress")).dressed(bytes, asked),
} as const;
export type Jobs = typeof JOBS;
export type JobAnswer = { done: unknown } | { refused: string; status: number } | { failed: string };

/** A file this large, or a spreadsheet this long, is worth the thread. */
const LONG_BYTES = 200 * 1024;
export const LONG_ROWS = 2_000;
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

/** How long the thread waits for more before it goes, with its memory. */
const IDLE_MS = 60_000;
let thread: { leaving?: NodeJS.Timeout; worker: Worker } | null = null;

function startThread(): NonNullable<typeof thread> {
  // Asked of Node, not imported: Turbopack looks for the file of any imported Worker, and only the image build makes this one.
  const { Worker: Thread } = process.getBuiltinModule("node:worker_threads");
  const mine: NonNullable<typeof thread> = { worker: new Thread(WORKER, { resourceLimits: { maxOldGenerationSizeMb: MOST_MEMORY_MB } }) };
  const gone = () => {
    if (thread === mine) thread = null;
  };
  // Heard between jobs too: an error nobody listens for would end the server, and a thread that went is not asked again.
  mine.worker.on("error", gone).on("exit", gone);
  return mine;
}

function onThread(name: string, given: unknown[]): Promise<unknown> {
  return new Promise((done, fail) => {
    const mine = (thread ??= startThread());
    const { worker } = mine;
    clearTimeout(mine.leaving);
    worker.ref();
    const began = performance.now();
    const over = (isGone: boolean) => {
      clearTimeout(late);
      worker.off("message", onAnswer).off("error", onError).off("exit", onExit);
      console.info(`[Tensor Sheets] ${name} took ${Math.round(performance.now() - began)} ms`);
      if (isGone) {
        if (thread === mine) thread = null;
        void worker.terminate();
        return;
      }
      worker.unref();
      mine.leaving = setTimeout(() => {
        if (thread === mine) thread = null;
        void worker.terminate();
      }, IDLE_MS).unref();
    };
    const tooLarge = () => new SheetError("That spreadsheet is too large to work on here.", 413);
    const onAnswer = (answer: JobAnswer) => {
      over(false);
      if ("done" in answer) done(answer.done instanceof Uint8Array ? Buffer.from(answer.done.buffer, answer.done.byteOffset, answer.done.byteLength) : answer.done);
      else fail("refused" in answer ? new SheetError(answer.refused, answer.status) : new Error(answer.failed));
    };
    const onError = (error: NodeJS.ErrnoException) => {
      over(true);
      fail(error.code === "ERR_WORKER_OUT_OF_MEMORY" ? tooLarge() : error);
    };
    const onExit = () => {
      over(true);
      fail(new Error("The spreadsheet's thread ended before it answered."));
    };
    const late = setTimeout(() => {
      over(true);
      fail(tooLarge());
    }, MOST_MS);
    worker.on("message", onAnswer).on("error", onError).on("exit", onExit);
    worker.postMessage({ given, name });
  });
}

/** What runs on a long spreadsheet's own thread (lib/tensor-sheet-jobs.ts): one job, then it ends. */
import { parentPort, workerData } from "node:worker_threads";

import { JOBS, type JobAnswer } from "@/lib/tensor-sheet-jobs";

const { given, name } = workerData as { given: unknown[]; name: keyof typeof JOBS };
const answer = (what: JobAnswer) => parentPort!.postMessage(what);
(JOBS[name] as (...all: unknown[]) => Promise<unknown>)(...given).then(
  (done) => answer({ done }),
  (error: unknown) => {
    const status = (error as { status?: unknown } | null)?.status;
    const words = error instanceof Error ? error.message : String(error);
    answer(typeof status === "number" ? { refused: words, status } : { failed: words });
  },
);

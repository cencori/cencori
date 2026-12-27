/** What runs on long spreadsheets' own thread (lib/tensor-sheet-jobs.ts): a job at a time, as it is asked. */
import { parentPort } from "node:worker_threads";

import { JOBS, type JobAnswer } from "@/lib/tensor-sheet-jobs";

const answer = (what: JobAnswer) => parentPort!.postMessage(what);
parentPort!.on("message", ({ given, name }: { given: unknown[]; name: keyof typeof JOBS }) => {
  (JOBS[name] as (...all: unknown[]) => Promise<unknown>)(...given).then(
    (done) => answer({ done }),
    (error: unknown) => {
      const status = (error as { status?: unknown } | null)?.status;
      const words = error instanceof Error ? error.message : String(error);
      answer(typeof status === "number" ? { refused: words, status } : { failed: words });
    },
  );
});

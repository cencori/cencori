// Builds .sheet-worker/worker.mjs, what a long spreadsheet's own thread runs (lib/tensor-sheet-jobs.ts).
// The image build runs it (deploy/app/Dockerfile); without it the work is done on the main thread.
import { build } from "esbuild";

await build({
  bundle: true,
  // Storage and the database are the main thread's: nothing a job does here reaches for them.
  external: ["@/lib/storage/files", "@/lib/supabaseAdmin"],
  entryPoints: ["lib/tensor-sheet-worker.ts"],
  format: "esm",
  logLevel: "warning",
  outfile: ".sheet-worker/worker.mjs",
  packages: "external",
  platform: "node",
  target: "node22",
});

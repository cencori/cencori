/**
 * The steps of work started from a chat (lib/tensor-project-work.ts), as its chat shows them while
 * it goes on: in the shapes the project's own conversation has them, so both draw them alike, but
 * without what a command printed or a file holds, which stay in the project.
 */
import type { RuntimeNotification } from "@/lib/tensor-runtime-client";

export type WorkStep =
  | { type: "agentMessage"; id: string; text: string }
  /** `shows`: the file it opened for them (the project tool's "show"), by its path in the project. */
  | { type: "commandExecution"; id: string; command: string; status: string; exitCode: number | null; shows?: string }
  | { type: "fileChange"; id: string; status: string; changes: { path: string; kind: { type: string } }[] };

/** The newest are what is looked at; a long job has hundreds. */
export const STEPS_KEPT = 80;
const WORDS_KEPT = 1_500;
const COMMAND_KEPT = 300;
const FILES_KEPT = 20;

/** Keys and passwords given on a command's line are not kept. */
const hidden = (command: string): string =>
  command
    .replace(/\b(bearer\s+)[^\s"']+/gi, "$1…")
    .replace(/\b([\w-]*(?:key|token|secret|password|passwd|pwd))(\s*[=:]\s*|\s+)(["']?)[^\s"']{6,}\3/gi, "$1$2…")
    .replace(/(:\/\/[^\s:/@]+:)[^\s@]+@/g, "$1…@");

/** What the project tool's "show" prints, as the project's own chat reads it (the web's project-tool.ts). */
const SHOW_MARK = "tensor-show:";
const WORKSPACE = "/data/repo/";

function shownBy(item: Record<string, unknown>): string | null {
  if (item.exitCode !== 0 || typeof item.aggregatedOutput !== "string") return null;
  const line = item.aggregatedOutput.split("\n").find((one) => one.startsWith(SHOW_MARK));
  if (!line) return null;
  try {
    const { path } = JSON.parse(line.slice(SHOW_MARK.length)) as { path?: unknown };
    return typeof path === "string" && path.startsWith(WORKSPACE) ? path.slice(WORKSPACE.length) : null;
  } catch {
    return null;
  }
}

function stepOf(item: Record<string, unknown>): WorkStep | null {
  const id = typeof item.id === "string" ? item.id : null;
  if (!id) return null;
  const status = typeof item.status === "string" ? item.status : "completed";
  if (item.type === "agentMessage") {
    const text = typeof item.text === "string" ? item.text.trim() : "";
    return text ? { type: "agentMessage", id, text: text.slice(0, WORDS_KEPT) } : null;
  }
  if (item.type === "commandExecution" && typeof item.command === "string") {
    const shows = shownBy(item);
    return { type: "commandExecution", id, command: hidden(item.command).slice(0, COMMAND_KEPT), status, exitCode: typeof item.exitCode === "number" ? item.exitCode : null, ...(shows ? { shows } : {}) };
  }
  if (item.type === "fileChange" && Array.isArray(item.changes)) {
    const changes = (item.changes as { path?: unknown; kind?: { type?: unknown } }[]).flatMap((one) => (typeof one.path === "string" ? [{ path: one.path, kind: { type: String(one.kind?.type ?? "update") } }] : []));
    return changes.length ? { type: "fileChange", id, status, changes: changes.slice(0, FILES_KEPT) } : null;
  }
  return null;
}

/**
 * Gathers a turn's steps as they are heard and keeps them with `keep`, not oftener than `everyMs`:
 * a job says hundreds of things. `before` is what was kept by a server that has since gone.
 */
export function gatherSteps(keep: (steps: WorkStep[]) => Promise<void>, before: WorkStep[] = [], everyMs = 1_500) {
  const steps = new Map(before.map((step) => [step.id, step]));
  const now = () => [...steps.values()].slice(-STEPS_KEPT);
  const shown = new Set<string>();
  const note = (step: WorkStep) => void (step.type === "commandExecution" && step.shows && shown.add(step.shows));
  before.forEach(note);
  let waiting: ReturnType<typeof setTimeout> | null = null;
  let last: Promise<void> = Promise.resolve();
  const save = () => {
    waiting = null;
    last = last.then(() => keep(now())).catch((error) => console.error("[Tensor Work] Keeping a job's steps failed", error));
    return last;
  };
  return {
    hear({ method, params }: RuntimeNotification) {
      if (method !== "item/started" && method !== "item/completed") return;
      const step = stepOf((params.item ?? {}) as Record<string, unknown>);
      if (!step) return;
      steps.set(step.id, step);
      note(step);
      waiting ??= setTimeout(() => void save(), everyMs);
    },
    /** The files opened for them, whichever steps are still kept. */
    shown: () => [...shown],
    /** The last of them, once the work is over. */
    async end() {
      if (waiting) {
        clearTimeout(waiting);
        await save();
      } else await last;
    },
  };
}

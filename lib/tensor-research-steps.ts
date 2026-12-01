/**
 * What a research run is doing, in words for the person (lib/tensor-research.ts): each of the
 * runtime's notifications that means progress becomes a step on the chat's research card, and
 * some move its counts. Pure, so it can be tested without a sandbox.
 */

export type ResearchStepKind = "plan" | "search" | "read" | "trail" | "verify" | "format" | "write" | "note";
export type ResearchStep = { at: string; kind: ResearchStepKind; text: string };

/** The card's counts: searches made, papers opened, pages and PDFs read, citations checked. */
export type ResearchStats = { searches: number; papers: number; reads: number; checked: number };

export const emptyStats = (): ResearchStats => ({ checked: 0, papers: 0, reads: 0, searches: 0 });

type Notification = { method: string; params: Record<string, unknown> };
type Item = {
  type?: string;
  server?: string;
  tool?: string;
  arguments?: Record<string, unknown> | null;
  command?: string;
  changes?: Array<{ path?: string }>;
};

const clip = (text: string, length = 90) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > length ? `${flat.slice(0, length - 1)}…` : flat;
};

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** A step, and a count to move, for one notification; null when it says nothing worth showing. */
export function stepFromNotification(
  notification: Notification,
  at: string = new Date().toISOString(),
): { step?: ResearchStep; count?: { stat: keyof ResearchStats; by: number } } | null {
  const item = notification.params.item as Item | undefined;
  if (!item?.type) return null;
  const step = (kind: ResearchStepKind, text: string): ResearchStep => ({ at, kind, text });

  if (notification.method === "item/started" && item.type === "mcpToolCall" && item.server === "tensor_scholar") {
    const args = item.arguments ?? {};
    switch (item.tool) {
      case "research_method":
        return { step: step("plan", "Planning the research") };
      case "search_papers":
        return {
          count: { by: 1, stat: "searches" },
          step: step("search", `Searching papers: “${clip(String(args.query ?? ""), 70)}”`),
        };
      case "get_paper":
        return { count: { by: 1, stat: "papers" }, step: step("read", `Opening ${clip(String(args.id ?? "a paper"), 70)}`) };
      case "paper_citations":
        return {
          step: step(
            "trail",
            args.direction === "references" ? "Following a paper's references" : "Following the papers that cite it",
          ),
        };
      case "verify_citations": {
        const many = Array.isArray(args.citations) ? args.citations.length : 0;
        return {
          count: { by: many, stat: "checked" },
          step: step("verify", many ? `Checking ${many} citation${many === 1 ? "" : "s"} against the registries` : "Checking citations"),
        };
      }
      case "format_citations":
        return { step: step("format", `Formatting the references${args.style ? ` (${String(args.style).toUpperCase()})` : ""}`) };
      default:
        return null;
    }
  }

  if (notification.method === "item/started" && item.type === "commandExecution" && typeof item.command === "string") {
    const command = item.command;
    if (/\bpdftotext\b|pypdf|pdfminer|fitz\b/.test(command)) {
      return { count: { by: 1, stat: "reads" }, step: step("read", "Reading a paper's full text") };
    }
    const url = /\bcurl\b[^\n]*?(https?:\/\/[^\s'"\\)]+)/.exec(command)?.[1];
    const host = url ? hostOf(url) : null;
    if (host) return { count: { by: 1, stat: "reads" }, step: step("read", `Reading ${host}`) };
    return null;
  }

  if (notification.method === "item/completed" && item.type === "fileChange" && Array.isArray(item.changes)) {
    const paths = item.changes.map((change) => change.path ?? "");
    if (paths.some((path) => path.endsWith("research/report.md"))) return { step: step("write", "Writing the report") };
    if (paths.some((path) => path.endsWith("research/sources.md"))) return { step: step("note", "Adding to the source list") };
    if (paths.some((path) => path.endsWith("research/references.bib"))) return { step: step("format", "Writing the BibTeX") };
    return null;
  }

  return null;
}

/**
 * What the run's turn is asked. The person said yes in their chat and is not in this
 * conversation, so it must not ask or wait for anything, and its report is what they will read:
 * written for their chat, not as a file.
 */
export function buildResearchPrompt(input: { question: string; brief: string; earlier: boolean }): string {
  return [
    "Full research run. The person asked for this in a plain chat with Tensor and already said yes to going deep, so do not offer, ask or wait for anything: nobody can answer during this run. Where something is unclear, choose the most useful reading, say so in the report, and go.",
    "",
    `Question: ${input.question.trim()}`,
    "",
    `Brief (what was agreed in their chat): ${input.brief.trim()}`,
    "",
    "Call research_method on the tensor_scholar server first and follow it. Work in the research folder: keep research/sources.md as you go, verify every reference, and finish with:",
    "- research/report.md: the full report. It is posted in their chat as your answer, so write it for reading there: Markdown, a short title, the bottom line first, a section per sub-question with inline [n] citations, limitations, and the references formatted with format_citations (APA unless the brief says otherwise). Never mention files, folders, the workspace or this run in it.",
    "- research/references.bib: BibTeX for every reference (format_citations with style bibtex).",
    input.earlier
      ? "\nThis follows earlier research in the same chat: research/sources.md, research/references.bib and research/previous-report.md hold what was found before. Build on them (keep the sources that still matter, add what the new question needs) rather than starting over, and write the new report so it answers what was asked now."
      : "",
    "",
    "Your final message can be a single line: the report is what they see.",
  ]
    .filter((line, index, all) => !(line === "" && all[index - 1] === ""))
    .join("\n");
}

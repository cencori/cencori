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
/** What a rewrite writes instead of a report when it was asked about research it does not have. */
export const MISMATCH_MARK = "TENSOR_MISMATCH:";

/**
 * Why a rewrite stopped instead of writing: the request was about something the earlier research
 * did not cover. Null for a real report.
 */
export function readMismatch(report: string | null): string | null {
  // The line as asked for, or wrapped as a model may wrap it: in bold, italics, code or a quote.
  const first = (report?.trim().split("\n")[0] ?? "").replace(/^[\s>*_`"]+/, "");
  if (!first.startsWith(MISMATCH_MARK)) return null;
  const reason = first.slice(MISMATCH_MARK.length).replace(/[*_`"]+\s*$/, "").replace(/^[*_`"\s]+/, "").trim();
  return reason || "it asks about something the earlier research did not cover";
}

/** What a run writes: the research brief, or the academic version, written only when asked for. */
export type ResearchFormat = "brief" | "academic";

/**
 * The academic version: a literature review in the structure a lecturer expects, written from what
 * the run actually did. It is a foundation for the student's own work, and says so on its first
 * page; the research method's line on coursework still holds.
 */
const ACADEMIC_REPORT = [
  "- research/report.md: the report, as an academic literature review. This is the version the person asked for by name, to work from for a course, thesis or paper, so it follows academic conventions, not the brief's:",
  "  - Structure, with these headings: a title; Abstract (150 to 250 words); 1. Introduction (the question, why it matters, the scope); 2. Method (see below); 3. Findings, one numbered subsection per theme or sub-question; 4. Discussion (where the evidence agrees and conflicts, and why); 5. Limitations (of the evidence and of this review); 6. Conclusion; References. No bottom-line box, glossary or confidence line: what they would say belongs in the abstract and the discussion.",
  "  - Method: written from what this run actually did, never invented: the databases searched (from the sources search_papers queried), the main search terms, the years covered, how studies were chosen (inclusion and exclusion, with the evidence ranking you used), how many records were found, how many were opened, how many read in full and how many cited, and that every reference was checked against Crossref or DataCite. Keep research/search-log.md as you go (each search: where, the query, the years, what it returned) so this section is exact. Say plainly where a claim rests on an abstract only.",
  "  - Citations: author-date in the text, as (Carter et al., 2016), and an alphabetical reference list, in APA 7 unless the brief names another style (Harvard, MLA, Chicago, Vancouver, IEEE: then use that style's in-text form and order). Build the list with format_citations in that style.",
  "  - Language: formal academic English in the third person; no rhetorical questions, no dashes for asides, no colloquialisms, no 'you'. Match the level the brief gives (undergraduate, master's, doctoral; undergraduate unless it says). Respect a word count when one is given.",
  "  - First, before the title, a short note in italics, in your own words (one or two sentences, never a stock phrase): that this was prepared with Tensor as a foundation for their own work, that they should read the key sources themselves and write their own submission, and that they should check their institution's rules on using AI.",
  "  Never mention files, folders, the workspace or this run in it.",
].join("\n");

export function buildResearchPrompt(input: {
  question: string;
  brief: string;
  earlier: boolean;
  format?: ResearchFormat;
  /** What the earlier run did, for an academic rewrite's Method. */
  earlierStats?: ResearchStats | null;
  /** The academic version of the earlier research itself: written from it, without searching. */
  rewrite?: boolean;
}): string {
  const academic = input.format === "academic";
  const did = input.earlierStats;
  const earlierCounts = did
    ? ` The earlier run made ${did.searches} searches, opened ${did.papers} papers, read ${did.reads} in full and checked ${did.checked} citations: use these figures in the Method.`
    : "";
  return [
    "Full research run. The person asked for this in a plain chat with Tensor and already said yes to going deep, so do not offer, ask or wait for anything: nobody can answer during this run. Where something is unclear, choose the most useful reading, say so in the report, and go.",
    "",
    `Question: ${input.question.trim()}`,
    "",
    `Brief (what was agreed in their chat): ${input.brief.trim()}`,
    "",
    "Call research_method on the tensor_scholar server first and follow it. Work in the research folder: keep research/sources.md as you go, verify every reference, and finish with:",
    academic
      ? ACADEMIC_REPORT
      : "- research/report.md: the full report. It is posted in their chat as your answer, so write it for reading there: Markdown, a short title, the bottom line first, a section per sub-question with inline [n] citations, limitations, and the references formatted with format_citations (APA unless the brief says otherwise). Never mention files, folders, the workspace or this run in it.",
    "- research/references.bib: BibTeX for every reference (format_citations with style bibtex).",
    input.earlier
      ? `\nThis follows earlier research in the same chat: research/sources.md, research/references.bib and research/previous-report.md hold what was found before. Build on them (keep the sources that still matter, add what the new question needs) rather than starting over, and write the new report so it answers what was asked now.${academic && input.rewrite ? ` This is the academic version of that research. Check first: if the question above asks about something previous-report.md does not cover (another topic, population, outcome or setting, not just the same question reworded or narrowed), write nothing else and put exactly one line in research/report.md: ${MISMATCH_MARK} followed by one sentence on what the earlier research does not cover. Otherwise write it from the earlier work, the way a student turns a research brief into their paper: do not search for new sources. Work from previous-report.md, sources.md and references.bib; open a source already in sources.md only to check a detail, and keep every claim to what those sources support. Its Method describes the search the earlier run made (the databases and terms you can tell from sources.md and the earlier report).${earlierCounts} Skip research/search-log.md.` : ""}`
      : "",
    "",
    "Your final message can be a single line: the report is what they see.",
  ]
    .filter((line, index, all) => !(line === "" && all[index - 1] === ""))
    .join("\n");
}

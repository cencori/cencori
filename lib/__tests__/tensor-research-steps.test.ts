import { describe, expect, it } from "vitest";

import { buildResearchPrompt, MISMATCH_MARK, readMismatch, stepFromNotification } from "@/lib/tensor-research-steps";

const AT = "2026-12-01T08:00:00.000Z";
const started = (item: Record<string, unknown>) => ({ method: "item/started", params: { item, threadId: "t" } });

describe("stepFromNotification", () => {
  it("turns scholarly tool calls into steps and counts", () => {
    expect(stepFromNotification(started({ type: "mcpToolCall", server: "tensor_scholar", tool: "search_papers", arguments: { query: "social media sleep adolescents" } }), AT)).toEqual({
      count: { by: 1, stat: "searches" },
      step: { at: AT, kind: "search", text: "Searching papers: “social media sleep adolescents”" },
    });
    expect(stepFromNotification(started({ type: "mcpToolCall", server: "tensor_scholar", tool: "verify_citations", arguments: { citations: [{}, {}, {}] } }), AT)).toEqual({
      count: { by: 3, stat: "checked" },
      step: { at: AT, kind: "verify", text: "Checking 3 citations against the registries" },
    });
    expect(stepFromNotification(started({ type: "mcpToolCall", server: "tensor_scholar", tool: "research_method", arguments: {} }), AT)?.step?.kind).toBe("plan");
  });

  it("ignores other servers' tools", () => {
    expect(stepFromNotification(started({ type: "mcpToolCall", server: "tensor_memory", tool: "recall", arguments: {} }), AT)).toBeNull();
  });

  it("reads fetches and PDFs from shell commands", () => {
    expect(stepFromNotification(started({ type: "commandExecution", command: "curl -sL 'https://www.ncbi.nlm.nih.gov/pmc/articles/PMC123/' | head" }), AT)).toEqual({
      count: { by: 1, stat: "reads" },
      step: { at: AT, kind: "read", text: "Reading ncbi.nlm.nih.gov" },
    });
    expect(stepFromNotification(started({ type: "commandExecution", command: "pdftotext paper.pdf -" }), AT)?.step?.text).toBe("Reading a paper's full text");
    expect(stepFromNotification(started({ type: "commandExecution", command: "ls -la" }), AT)).toBeNull();
  });

  it("notices the report and the ledger being written", () => {
    const changed = (path: string) => ({ method: "item/completed", params: { item: { type: "fileChange", changes: [{ path }] } } });
    expect(stepFromNotification(changed("/data/repo/research/report.md"), AT)?.step?.text).toBe("Writing the report");
    expect(stepFromNotification(changed("/data/repo/research/sources.md"), AT)?.step?.text).toBe("Adding to the source list");
    expect(stepFromNotification(changed("/data/repo/src/app.ts"), AT)).toBeNull();
  });
});

describe("buildResearchPrompt", () => {
  it("tells the run not to ask, to follow the method, and to write the report for the chat", () => {
    const prompt = buildResearchPrompt({ brief: "Final-year project, UK, APA", earlier: false, question: "Does social media harm teen sleep?" });
    expect(prompt).toContain("do not offer, ask or wait");
    expect(prompt).toContain("research_method");
    expect(prompt).toContain("research/report.md");
    expect(prompt).toContain("Final-year project, UK, APA");
    expect(prompt).not.toContain("previous-report.md");
  });

  it("builds on earlier research when there is some", () => {
    expect(buildResearchPrompt({ brief: "b", earlier: true, question: "q" })).toContain("research/previous-report.md");
  });
});

describe("buildResearchPrompt formats", () => {
  const base = { question: "Social media and teen sleep?", brief: "For a psychology essay", earlier: false };

  it("writes the brief by default, with no academic structure", () => {
    const prompt = buildResearchPrompt(base);
    expect(prompt).toContain("the bottom line first");
    expect(prompt).not.toContain("Abstract");
  });

  it("writes the academic version only when asked, with a method from the run and the note", () => {
    const prompt = buildResearchPrompt({ ...base, format: "academic" });
    expect(prompt).toContain("Abstract (150 to 250 words)");
    expect(prompt).toContain("2. Method");
    expect(prompt).toContain("research/search-log.md");
    expect(prompt).toContain("APA 7 unless the brief names another style");
    expect(prompt).toContain("a short note in italics, in your own words");
    expect(prompt).not.toContain("Prepared with Tensor as a research foundation");
    expect(prompt).not.toContain("the bottom line first");
  });

  it("writes the academic version of earlier research from it, without searching, with its figures", () => {
    const prompt = buildResearchPrompt({
      ...base,
      earlier: true,
      format: "academic",
      earlierStats: { searches: 27, papers: 18, reads: 35, checked: 29 },
      rewrite: true,
    });
    expect(prompt).toContain("This is the academic version of that research");
    expect(prompt).toContain("do not search for new sources");
    expect(prompt).toContain("made 27 searches, opened 18 papers, read 35 in full and checked 29 citations");
    expect(prompt).toContain("Skip research/search-log.md");
    expect(buildResearchPrompt({ ...base, earlier: true })).not.toContain("academic version");
  });

  it("researches an academic piece on a new question properly, even after earlier research", () => {
    const prompt = buildResearchPrompt({ ...base, earlier: true, format: "academic" });
    expect(prompt).toContain("Abstract (150 to 250 words)");
    expect(prompt).not.toContain("do not search for new sources");
    expect(prompt).toContain("research/search-log.md");
  });
});

describe("academic rewrites that do not fit", () => {
  it("are told to stop with a mismatch line rather than write", () => {
    const prompt = buildResearchPrompt({ question: "Screen time and grades?", brief: "", earlier: true, format: "academic", rewrite: true });
    expect(prompt).toContain(`${MISMATCH_MARK} followed by one sentence`);
  });

  it("are read from the report's first line, and a real report is not one", () => {
    expect(readMismatch("TENSOR_MISMATCH: The earlier research covered sleep, not grades.\n")).toBe("The earlier research covered sleep, not grades.");
    expect(readMismatch("TENSOR_MISMATCH:")).toMatch(/did not cover/);
    expect(readMismatch("# A review\n\nTENSOR_MISMATCH: quoted later")).toBeNull();
    expect(readMismatch(null)).toBeNull();
    expect(readMismatch("**TENSOR_MISMATCH:** The earlier research covered sleep, not grades.")).toBe("The earlier research covered sleep, not grades.");
    expect(readMismatch("`TENSOR_MISMATCH: covered sleep, not grades`")).toBe("covered sleep, not grades");
  });
});

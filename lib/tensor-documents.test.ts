import { describe, expect, it } from "vitest";
import { cleanBody, cleanTitle, withoutTitle, documentsLine, DocumentError, MAX_DOCUMENT_CHARS, titleFromBody, withChanges, type TensorDocument } from "@/lib/tensor-documents";

describe("documents", () => {
  it("keeps a title to one trimmed line, never empty", () => {
    expect(cleanTitle("  A  proposal\nfor   Lagos ")).toBe("A proposal for Lagos");
    expect(cleanTitle("   ")).toBe("Untitled");
    expect(cleanTitle(undefined, "Notes")).toBe("Notes");
    expect(cleanTitle("x".repeat(300))).toHaveLength(200);
  });

  it("keeps the text as Markdown with plain line ends, within the limit", () => {
    expect(cleanBody("# Hi\r\n\r\nThere  ")).toBe("# Hi\n\nThere");
    expect(() => cleanBody(42)).toThrow(DocumentError);
    expect(() => cleanBody("x".repeat(MAX_DOCUMENT_CHARS + 1))).toThrow(DocumentError);
  });

  it("drops a first heading that only repeats the title, and keeps any other", () => {
    expect(withoutTitle("# The **Plan**\n\nBody", "The plan")).toBe("Body");
    expect(withoutTitle("# Another\n\nBody", "The plan")).toBe("# Another\n\nBody");
    expect(withoutTitle("Body", "The plan")).toBe("Body");
  });

  it("takes a title from the first heading when none is given", () => {
    expect(titleFromBody("Intro\n\n## The **plan** for Q1\n\ntext")).toBe("The plan for Q1");
    expect(titleFromBody("no heading")).toBeNull();
  });

  it("changes the words asked for and no others, or nothing", () => {
    expect(withChanges("One fee.\n\nTwo fees.", [{ find: "One fee", put: "A **fee**" }, { find: "\n\nTwo fees.", put: "" }])).toBe("A **fee**.");
    expect(withChanges("Pay $1", [{ find: "$1", put: "$& or $1" }])).toBe("Pay $& or $1");
    expect(() => withChanges("fee fee", [{ find: "fee", put: "x" }])).toThrow(/more than once/);
    expect(() => withChanges("fee", [{ find: "cost", put: "x" }])).toThrow(/is not in the document/);
    expect(() => withChanges("fee", [])).toThrow(DocumentError);
  });

  it("tells the bot its documents here, newest first, at most eight", () => {
    const doc = (n: number): TensorDocument => ({ id: `id-${n}`, user_id: "u", bot_id: null, chat_id: "c", title: `Doc ${n}`, body: "", created_at: "2026-12-09T00:00:00Z", updated_at: "2026-12-09T10:00:00Z" });
    const line = documentsLine(Array.from({ length: 10 }, (_, n) => doc(n)));
    expect(line).toContain('"Doc 0" (document id-0), last changed 2026-12-09');
    expect(line).not.toContain("Doc 8");
    expect(documentsLine([])).toBe("");
  });
});

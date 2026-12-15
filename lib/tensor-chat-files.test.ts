import { describe, expect, it } from "vitest";
import { cleanName, filesNote, storedName } from "@/lib/tensor-chat-files";
import { contextMessages } from "@/lib/tensor-chats";

describe("files sent to a bot", () => {
  it("keeps a file's name without its folders", () => {
    expect(cleanName("../../etc/passwd")).toBe("passwd");
    expect(cleanName("C:\\Users\\me\\notes.pdf")).toBe("notes.pdf");
    expect(cleanName("   ")).toBe("file");
  });

  it("reads a file's words and address to the bot under their message", () => {
    const file = { name: "plan.pdf", url: "https://cencori.com/api/files/tensor-files/chats/c/x/plan.pdf", type: "application/pdf", size: 10, key: "chats/c/x/plan.pdf", text: "Quarter one: launch." };
    const [message] = contextMessages([{ role: "user", content: "summarise this", status: "complete", files: [file] }]);
    expect(message.content).toContain("summarise this");
    expect(message.content).toContain("Quarter one: launch.");
    expect(message.content).toContain(file.url);
  });

  it("says when a file's words could not be read", () => {
    expect(filesNote([{ name: "scan.pdf", url: "u", type: "application/pdf", size: 1, key: "k" }])).toContain("could not be read");
  });
});

describe("storedName", () => {
  it("keeps only safe characters in the storage key", () => {
    expect(storedName("Weld Inspection AI Product Explanation, Training Plan and PRD.pdf")).toBe("Weld-Inspection-AI-Product-Explanation-Training-Plan-and-PRD.pdf");
  });
  it("keeps accents' letters and the extension", () => {
    expect(storedName("Résumé (final).DOCX")).toBe("Resume-final.DOCX");
  });
  it("never ends up empty", () => {
    expect(storedName("???.pdf")).toBe("file.pdf");
    expect(storedName("")).toBe("file");
    expect(storedName(".env")).toBe("env");
  });
});

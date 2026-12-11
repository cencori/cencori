import { describe, expect, it } from "vitest";
import { cleanName, filesNote } from "@/lib/tensor-chat-files";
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

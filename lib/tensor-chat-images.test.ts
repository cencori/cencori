import { describe, expect, it } from "vitest";
import { imagesNote, readDataUrl } from "@/lib/tensor-chat-images";
import { contextMessages } from "@/lib/tensor-chats";

describe("pictures they send a bot", () => {
  it("reads a picture sent as a data URL, and nothing else", () => {
    const read = readDataUrl(`data:image/jpeg;base64,${Buffer.from("hi").toString("base64")}`);
    expect(read?.type).toBe("image/jpeg");
    expect(Buffer.from(read!.bytes).toString()).toBe("hi");
    expect(readDataUrl("https://example.com/a.png")).toBeNull();
  });

  it("tells the bot where a kept picture is, under the message it came with", () => {
    expect(imagesNote([])).toBe("");
    const messages = contextMessages([{ role: "user", content: "use this for the hero", status: "complete", images: ["https://cencori.com/api/files/tensor-images/chats/c/a.jpg"] }]);
    expect(messages[0]!.content).toContain("use this for the hero");
    expect(messages[0]!.content).toContain("https://cencori.com/api/files/tensor-images/chats/c/a.jpg");
    expect(messages[0]!.content).toContain("work_on_computer");
  });
});

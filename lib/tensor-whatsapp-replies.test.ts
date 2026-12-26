import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { replyNote, withQuote } from "@/lib/tensor-whatsapp-replies";
import { parseInbound } from "@/lib/channels/whatsapp";

describe("a reply to one message on WhatsApp", () => {
  it("is read from what WhatsApp sends", () => {
    const delivery = (context?: object) => ({ entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "1" }, messages: [{ id: "wamid.2", from: "234", type: "text", text: { body: "Check this thou" }, ...(context ? { context } : {}) }] } }] }] });
    expect(parseInbound(delivery({ from: "2348031419230", id: "wamid.1" }))[0]).toMatchObject({ text: "Check this thou", replyTo: "wamid.1" });
    expect(parseInbound(delivery())[0]!.replyTo).toBeNull();
    // Forwarded: a context, and no message replied to.
    expect(parseInbound(delivery({ forwarded: true }))[0]!.replyTo).toBeNull();
  });

  it("carries the message at its top, as the apps write it", () => {
    expect(withQuote("One\nTwo", "ok")).toBe("> One\n> Two\n\nok");
    expect(withQuote("a".repeat(281), "ok")).toBe(`> ${"a".repeat(280)}…\n\nok`);
    expect(withQuote(null, "ok")).toBe("ok");
  });

  it("is explained only when it is one", () => {
    expect(replyNote("> One\n\nok", false)).toContain("reply to one earlier message");
    expect(replyNote("ok", false)).toBe("");
    expect(replyNote("ok", true)).toContain("could not be read");
  });
});

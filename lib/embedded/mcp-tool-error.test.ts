import { describe, expect, it } from "vitest";
import { toolErrorReason } from "./mcp";

describe("toolErrorReason", () => {
  it("gives the server's text, not JSON", () => {
    expect(toolErrorReason({ isError: true, content: [{ type: "text", text: "Insufficient wallet balance for this order." }] }))
      .toBe("Insufficient wallet balance for this order.");
  });

  it("joins several text parts and skips others", () => {
    expect(toolErrorReason({ isError: true, content: [{ type: "text", text: "Payment failed." }, { type: "image", data: "x" }, { type: "text", text: "Top up and try again." }] }))
      .toBe("Payment failed.\nTop up and try again.");
  });

  it("falls back to structured content", () => {
    expect(toolErrorReason({ isError: true, content: [], structuredContent: { code: "INSUFFICIENT_FUNDS" } }))
      .toBe('{"code":"INSUFFICIENT_FUNDS"}');
  });
});

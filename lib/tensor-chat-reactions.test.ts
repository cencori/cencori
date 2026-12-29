import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { mendReactions, plainMessageJson, withReactionNotes } = await import("@/lib/tensor-chats");
const { asReaction } = await import("@/lib/tensor-quality-reactions");

const row = (over: Record<string, unknown>) => ({ id: "m1", chat_id: "c1", role: "user" as const, content: "thanks!", status: "complete" as const, model: null, created_at: "2026-12-18T10:00:00Z", ...over });

describe("Tensor's reactions", () => {
  it("are told to the model on the message it reacted to, and only its own", () => {
    const told = withReactionNotes([row({ reactions: [{ by: "tensor", emoji: "🙏" }] }), row({ id: "m2", reactions: [{ by: "user", emoji: "👍" }] })]);
    expect(told[0]!.content).toBe("thanks!\n\n[Tensor's note: you reacted to this with 🙏.]");
    expect(told[1]!.content).toBe("thanks!");
  });

  it("show on the message for the page, and are left out when there are none", () => {
    expect(plainMessageJson(row({ reactions: [{ by: "tensor", emoji: "😂" }] }))).toMatchObject({ reactions: [{ by: "tensor", emoji: "😂" }] });
    expect(plainMessageJson(row({}))).not.toHaveProperty("reactions");
  });

  it("left in an answer as markup go on the message they were for", () => {
    const leaked = '<parameter name="emoji">🔥';
    const said = [row({}), row({ id: "a1", role: "assistant", content: `Nice logo.\n\n${leaked}` }), row({ id: "m2" }), row({ id: "a2", role: "assistant", content: leaked })];
    const mended = mendReactions(said as Parameters<typeof mendReactions>[0]);
    expect(mended.map((one) => [one.id, one.content, one.reactions?.[0]?.emoji])).toEqual([["m1", "thanks!", "🔥"], ["a1", "Nice logo.", undefined], ["m2", "thanks!", "🔥"]]);
  });

  it("are one of the emoji Tensor uses, with or without the variation selector", () => {
    expect(asReaction("❤")).toBe("❤️");
    expect(asReaction("🔥")).toBe("🔥");
    expect(asReaction("🍆")).toBeNull();
    expect(asReaction("👍 nice")).toBeNull();
  });

  it("say a message was said on WhatsApp, and nothing for the app", () => {
    expect(plainMessageJson(row({ via: "whatsapp" }))).toMatchObject({ via: "whatsapp" });
    // The device is Tensor's to know: an app from before it would mark it as WhatsApp.
    expect(plainMessageJson(row({ via: "iphone" }))).not.toHaveProperty("via");
    expect(plainMessageJson(row({ via: null }))).not.toHaveProperty("via");
  });
});

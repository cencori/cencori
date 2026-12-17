import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { homeGreetingNote } = await import("@/lib/tensor-one-chat");
const { cleanTensorName } = await import("@/lib/tensor-profile");

const today = new Date("2026-12-16T12:00:00Z");

describe("Tensor's name", () => {
  it("keeps a name they choose, and treats Tensor or nothing as no name", () => {
    expect(cleanTensorName("  Ada  ")).toBe("Ada");
    expect(cleanTensorName("tensor")).toBeNull();
    expect(cleanTensorName("")).toBeNull();
    expect(cleanTensorName("<script>")).toBeUndefined();
    expect(cleanTensorName("x".repeat(25))).toBeUndefined();
  });
});

describe("the one chat's hello", () => {
  it("asks someone new their name and offers to be renamed", () => {
    const note = homeGreetingNote({ name: null, returning: false, latest: null, tensorName: null }, today);
    expect(note).toContain("ask their name");
    expect(note).toContain("profile.tensor_name");
  });

  it("welcomes someone back by name with their latest project", () => {
    const note = homeGreetingNote({ name: "Bola", returning: true, latest: { name: "Porfolio", updatedAt: "2026-12-14T10:00:00Z" }, tensorName: null }, today);
    expect(note).toContain("welcome them back by name (Bola)");
    expect(note).toContain('"Porfolio"');
    expect(note).not.toContain("ask their name");
  });

  it("does not offer a new name once they gave one", () => {
    const note = homeGreetingNote({ name: "Bola", returning: true, latest: null, tensorName: "Ada" }, today);
    expect(note).not.toContain("profile.tensor_name");
  });
});

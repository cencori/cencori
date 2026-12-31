import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { iconFor } = await import("@/lib/tensor-channel-icon-pick");

const says = (...answers: string[]) => {
  const left = [...answers];
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ choices: [{ message: { content: left.shift() ?? "" } }] })));
};

describe("the icon chosen for a channel", () => {
  beforeEach(() => void vi.stubEnv("CENCORI_COPILOT_API_KEY", "key"));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  it("is the one a model names, as the set writes it", async () => {
    says("<think>a trip</think>\n✈", "");
    expect(await iconFor("Lagos to Accra")).toBe("✈️");
  });
  it("comes from the other model when one names something else", async () => {
    says("🦄", "🎓");
    expect(await iconFor("Thesis")).toBe("🎓");
  });
  it("is none when nothing can be chosen, and never fails the channel", async () => {
    says("🦄", "I would say a rocket");
    expect(await iconFor("Thesis")).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("down"))));
    expect(await iconFor("Thesis")).toBeNull();
  });
});

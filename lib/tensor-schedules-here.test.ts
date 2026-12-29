import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { lastHereLine, scheduledPrompt } = await import("@/lib/tensor-schedules");

const LAGOS = "Africa/Lagos";
const now = new Date("2026-12-29T05:00:00Z");
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
const row = { title: "Wake check", task: "Ask how the night was.", time_zone: LAGOS, email: false, kind: "daily", at_hour: 6, at_minute: 0 } as unknown as Parameters<typeof scheduledPrompt>[0];

describe("what a scheduled turn knows of them", () => {
  it("is that they were up all night, when they were", () => {
    const night = Array.from({ length: 15 }, (_, index) => ago(5 + index * 30));
    expect(lastHereLine([...night, ago(900)], LAGOS, now)).toMatch(/05:55 \(5 minutes ago\), and had been writing since .*22:55 without a break .* have not slept/);
    const told = scheduledPrompt(row, now, night);
    expect(told).toContain("they were here moments ago");
    expect(told).not.toContain("They are not here");
    expect(told).toContain("Ask how the night was.");
  });

  it("is when they left, when they slept", () => {
    expect(lastHereLine([ago(420), ago(425)], LAGOS, now)).toMatch(/23:00 \(about 7 hours ago\)\.$/);
    expect(scheduledPrompt(row, now, [ago(420)])).toContain("They are not here");
  });

  it("is nothing made up, when it is not known", () => {
    expect(lastHereLine([], LAGOS, now)).toBe("");
    expect(scheduledPrompt(row, now)).not.toContain("last wrote");
  });
});

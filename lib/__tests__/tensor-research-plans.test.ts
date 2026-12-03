import { describe, expect, it } from "vitest";
import { RESEARCH_RUNS_PER_MONTH, researchWindow } from "../tensor-research-plans";

describe("research runs per plan", () => {
  it("includes 2 on Pro, 3 on Max, 4 on Ultra and none below Pro", () => {
    expect(RESEARCH_RUNS_PER_MONTH.pro).toBe(2);
    expect(RESEARCH_RUNS_PER_MONTH.max).toBe(3);
    expect(RESEARCH_RUNS_PER_MONTH.ultra).toBe(4);
    for (const plan of ["free", "starter", "builder"]) expect(RESEARCH_RUNS_PER_MONTH[plan] ?? 0).toBe(0);
  });
});

describe("researchWindow", () => {
  it("is the 30 days from the pass's start in its first month", () => {
    expect(researchWindow("2026-12-01T10:00:00.000Z", new Date("2026-12-15T00:00:00Z"))).toEqual({
      startsAt: "2026-12-01T10:00:00.000Z",
      endsAt: "2026-12-31T10:00:00.000Z",
    });
  });

  it("moves on in 30-day steps, so a long pass gets its runs back each month", () => {
    expect(researchWindow("2026-01-01T00:00:00.000Z", new Date("2026-03-05T00:00:00Z"))).toEqual({
      startsAt: "2026-03-02T00:00:00.000Z",
      endsAt: "2026-04-01T00:00:00.000Z",
    });
  });

  it("has none without a start", () => {
    expect(researchWindow(null)).toBeNull();
    expect(researchWindow("not a date")).toBeNull();
  });
});

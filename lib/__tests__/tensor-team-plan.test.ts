import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/bachsClient", () => ({ createCheckoutSession: vi.fn() }));
vi.mock("@/lib/tensor-teams", () => ({
  person: vi.fn(),
  TeamError: class TeamError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
}));

import { addedSeatsPriceMinor, periodPriceMinor, teamPlanInviteUrl, teamPlanReference, teamRunning } from "@/lib/tensor-team-plan";

const pro = { billing_period_days: 30, price_ngn_minor: 1_500_000, price_usd_minor: 1_500 };
const DAY = 86_400_000;

describe("team plan prices", () => {
  it("charges a month at the plan's price for each seat", () => {
    expect(periodPriceMinor(pro, 6, "USD")).toBe(9_000);
    expect(periodPriceMinor(pro, 6, "NGN")).toBe(9_000_000);
    expect(periodPriceMinor({ ...pro, price_ngn_minor: null }, 6, "NGN")).toBeNull();
  });

  it("charges added seats for what is left of the month, rounded up", () => {
    const now = Date.UTC(2026, 11, 14);
    const halfLeft = new Date(now + 15 * DAY).toISOString();
    expect(addedSeatsPriceMinor(pro, 2, "USD", halfLeft, now)).toBe(1_500);
    expect(addedSeatsPriceMinor(pro, 1, "NGN", new Date(now + 10 * DAY).toISOString(), now)).toBe(500_000);
  });

  it("never charges added seats below the smallest charge, or more than a month", () => {
    const now = Date.UTC(2026, 11, 14);
    expect(addedSeatsPriceMinor(pro, 1, "USD", new Date(now + 60_000).toISOString(), now)).toBe(100);
    expect(addedSeatsPriceMinor(pro, 1, "USD", new Date(now + 90 * DAY).toISOString(), now)).toBe(1_500);
    expect(addedSeatsPriceMinor(pro, 1, "USD", new Date(now - DAY).toISOString(), now)).toBe(100);
  });
});

describe("team plan state", () => {
  it("runs only on a plan with a month still to come", () => {
    const now = Date.UTC(2026, 11, 14);
    expect(teamRunning({ period_ends_at: new Date(now + DAY).toISOString(), plan_code: "pro" }, now)).toBe(true);
    expect(teamRunning({ period_ends_at: new Date(now - DAY).toISOString(), plan_code: "pro" }, now)).toBe(false);
    expect(teamRunning({ period_ends_at: null, plan_code: null }, now)).toBe(false);
  });

  it("names payments and invitation links in the shapes Bachs and the site expect", () => {
    expect(teamPlanReference("2f0c7a2e-0000-4000-8000-000000000001")).toBe("team-2f0c7a2e000040008000000000000001");
    expect(teamPlanInviteUrl("abc_DEF-123")).toBe("https://tensorade.app/team/join/abc_DEF-123");
  });
});

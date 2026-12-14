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

const max = { billing_period_days: 30, price_ngn_minor: 3_000_000, price_usd_minor: 2_000 };
const ultra = { billing_period_days: 30, price_ngn_minor: 15_000_000, price_usd_minor: 10_000 };
const plans = { premium: ultra, standard: max };
const DAY = 86_400_000;

describe("team prices", () => {
  it("charges a month at each seat's plan price: Standard is Max, Premium is Ultra", () => {
    expect(periodPriceMinor(plans, { premium: 1, standard: 5 }, "USD")).toBe(20_000);
    expect(periodPriceMinor(plans, { premium: 2, standard: 0 }, "NGN")).toBe(30_000_000);
    expect(periodPriceMinor({ ...plans, premium: { ...ultra, price_ngn_minor: null } }, { premium: 1, standard: 1 }, "NGN")).toBeNull();
    expect(periodPriceMinor({ ...plans, premium: { ...ultra, price_ngn_minor: null } }, { premium: 0, standard: 1 }, "NGN")).toBe(3_000_000);
  });

  it("charges added seats for what is left of the month, rounded up", () => {
    const now = Date.UTC(2026, 11, 14);
    const halfLeft = new Date(now + 15 * DAY).toISOString();
    expect(addedSeatsPriceMinor(plans, { premium: 1, standard: 1 }, "USD", halfLeft, now)).toBe(6_000);
    expect(addedSeatsPriceMinor(plans, { premium: 0, standard: 1 }, "NGN", new Date(now + 10 * DAY).toISOString(), now)).toBe(1_000_000);
  });

  it("never charges added seats below the smallest charge, or more than a month", () => {
    const now = Date.UTC(2026, 11, 14);
    expect(addedSeatsPriceMinor(plans, { premium: 0, standard: 1 }, "USD", new Date(now + 60_000).toISOString(), now)).toBe(100);
    expect(addedSeatsPriceMinor(plans, { premium: 0, standard: 1 }, "USD", new Date(now + 90 * DAY).toISOString(), now)).toBe(2_000);
    expect(addedSeatsPriceMinor(plans, { premium: 1, standard: 0 }, "USD", new Date(now - DAY).toISOString(), now)).toBe(100);
  });
});

describe("team plan state", () => {
  it("runs while its month has time left", () => {
    const now = Date.UTC(2026, 11, 14);
    expect(teamRunning({ period_ends_at: new Date(now + DAY).toISOString() }, now)).toBe(true);
    expect(teamRunning({ period_ends_at: new Date(now - DAY).toISOString() }, now)).toBe(false);
    expect(teamRunning({ period_ends_at: null }, now)).toBe(false);
  });

  it("names payments and invitation links in the shapes Bachs and the site expect", () => {
    expect(teamPlanReference("2f0c7a2e-0000-4000-8000-000000000001")).toBe("team-2f0c7a2e000040008000000000000001");
    expect(teamPlanInviteUrl("abc_DEF-123")).toBe("https://tensorade.app/team/join/abc_DEF-123");
  });
});

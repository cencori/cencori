import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/bachsClient", () => ({ createCheckoutSession: vi.fn() }));
vi.mock("@/lib/tensor-billing", () => ({ getOrCreateTensorBillingAccount: vi.fn(), getTensorPlan: vi.fn() }));
vi.mock("@/lib/tensor-teams", () => ({ person: vi.fn(), TeamError: class extends Error {} }));

const { addedSeatsPriceMinor, isSeatType, periodPriceMinor, SEAT_NAME, SEAT_PLAN, SEAT_TYPES, seatTotal } = await import("./tensor-team-plan");

const plan = (ngn: number | null, usd: number | null) => ({ billing_period_days: 30, price_ngn_minor: ngn, price_usd_minor: usd });
const plans = {
  builder: plan(1_000_000, 1_000),
  pro: plan(2_000_000, 2_000),
  standard: plan(5_000_000, 5_000),
  premium: plan(20_000_000, 20_000),
};
const none = { builder: 0, premium: 0, pro: 0, standard: 0 };

describe("Tensor Business seats", () => {
  it("sells Builder, Pro, Max and Ultra, and not Starter", () => {
    expect(SEAT_TYPES.map((type) => SEAT_PLAN[type])).toEqual(["builder", "pro", "max", "ultra"]);
    expect(SEAT_TYPES.map((type) => SEAT_NAME[type])).toEqual(["Builder", "Pro", "Max", "Ultra"]);
    expect(isSeatType("builder")).toBe(true);
    expect(isSeatType("standard")).toBe(true);
    expect(isSeatType("starter")).toBe(false);
    expect(isSeatType("max")).toBe(false);
  });

  it("prices a month as each seat at its plan's price", () => {
    const counts = { ...none, builder: 3, pro: 1, standard: 1 };
    expect(seatTotal(counts)).toBe(5);
    expect(periodPriceMinor(plans, counts, "NGN")).toBe(3 * 1_000_000 + 2_000_000 + 5_000_000);
    expect(periodPriceMinor(plans, counts, "USD")).toBe(3 * 1_000 + 2_000 + 5_000);
  });

  it("is not sold in a currency a chosen plan lacks, but ignores plans not chosen", () => {
    const gap = { ...plans, pro: plan(null, 2_000) };
    expect(periodPriceMinor(gap, { ...none, pro: 1 }, "NGN")).toBeNull();
    expect(periodPriceMinor(gap, { ...none, builder: 2 }, "NGN")).toBe(2_000_000);
  });

  it("charges added seats for what is left of the month", () => {
    const now = Date.parse("2026-12-15T00:00:00Z");
    const endsAt = new Date(now + 15 * 86_400_000).toISOString();
    expect(addedSeatsPriceMinor(plans, { ...none, builder: 2 }, "NGN", endsAt, now)).toBe(1_000_000);
  });
});

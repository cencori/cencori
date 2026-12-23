import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getCharge: vi.fn(), apply: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/bachsClient", () => ({ getCharge: mocks.getCharge, getTensorPlanBySubscriptionProductId: vi.fn() }));
vi.mock("@/lib/tensor-refills", () => ({ applyRefillPayment: vi.fn() }));
vi.mock("@/lib/tensor-team-plan", () => ({ applyTeamPlanCharge: vi.fn() }));
vi.mock("@/lib/tensor-billing", async (original) => ({ ...(await original<object>()), applyVerifiedTensorPayment: mocks.apply }));

import { collectedMoney } from "@/lib/billing/collected-money";
import { handleTensorPassCharge } from "./tensor-subscription-events";

// As Bachs answered for a Starter month paid in Ghana by mobile money: no reference, no cart.
const cedis = {
  charge_id: "ch_1", amount: "25.71", currency: "GHS", settlement_amount: "2.00", settlement_currency: "USD",
  status: "succeeded", metadata: { checkout_id: "ours", plan_code: "starter" }, created_at: "2026-12-23T15:25:39Z",
};
const event = { charge_id: "ch_1", reference: "tensor-ours", checkout_id: "chk_1", metadata: {} } as never;

describe("a plan paid for in the person's own money", () => {
  beforeEach(() => vi.clearAllMocks());

  it("grants it at the price it settled at", async () => {
    mocks.getCharge.mockResolvedValue(cedis);
    await handleTensorPassCharge(event, {} as never, "starter");
    expect(mocks.apply).toHaveBeenCalledWith({}, expect.objectContaining({ amountMinor: 200, currency: "USD", reference: "tensor-ours", planCode: "starter", paidAt: "2026-12-23T15:25:39Z" }));
  });

  it("grants nothing for an unpaid charge, or one settled in nothing we sell in", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const charge of [{ ...cedis, status: "failed" }, { ...cedis, settlement_currency: "GHS" }, { ...cedis, settlement_amount: undefined }]) {
      mocks.getCharge.mockResolvedValue(charge);
      await expect(handleTensorPassCharge(event, {} as never)).rejects.toThrow("did not verify");
    }
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("reads dollars and naira as paid, whatever they settle in", () => {
    expect(collectedMoney({ amount: "2030.00", currency: "NGN", settlement_amount: "1.30", settlement_currency: "USD" })).toEqual({ amount: "2030.00", currency: "NGN" });
  });
});

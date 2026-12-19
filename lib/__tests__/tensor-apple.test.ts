import { describe, expect, it } from "vitest";
import {
  APPLE_CREDIT_PRODUCTS,
  APPLE_PLAN_PRODUCTS,
  appleProduct,
  appleSubscriptionAction,
  appleTokenMatches,
} from "@/lib/tensor-apple";

describe("tensor apple", () => {
  it("knows every plan and credit pack the app sells", () => {
    expect(Object.values(APPLE_PLAN_PRODUCTS).sort()).toEqual(["builder", "max", "pro", "starter", "ultra"]);
    expect(Object.values(APPLE_CREDIT_PRODUCTS)).toEqual([500, 1_000, 2_500, 5_000]);
    expect(appleProduct("com.cencori.tensor.plan.pro")).toEqual({ kind: "plan", plan: "pro" });
    expect(appleProduct("com.cencori.tensor.credits.25")).toEqual({ kind: "credits", amountMinor: 2_500 });
    expect(appleProduct("com.other.app.plan.pro")).toBeNull();
    expect(appleProduct(undefined)).toBeNull();
  });

  it("matches a purchase to the account that made it, whatever the case of the UUID", () => {
    const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
    expect(appleTokenMatches(id.toUpperCase(), id)).toBe(true);
    expect(appleTokenMatches("7c9e6679-7425-40de-944b-e07fc1f90ae7", id)).toBe(false);
    expect(appleTokenMatches(undefined, id)).toBe(false);
    expect(appleTokenMatches(null, id)).toBe(false);
  });

  it("applies a running period, revokes a refunded one and ignores the rest", () => {
    const now = Date.UTC(2026, 11, 19);
    const day = 86_400_000;
    const running = { purchaseDate: now - day, expiresDate: now + 29 * day };
    expect(appleSubscriptionAction(running, now)).toBe("apply");
    expect(appleSubscriptionAction({ ...running, revocationDate: now }, now)).toBe("revoke");
    expect(appleSubscriptionAction({ ...running, isUpgraded: true }, now)).toBe("ignore");
    expect(appleSubscriptionAction({ purchaseDate: now - 31 * day, expiresDate: now - day }, now)).toBe("ignore");
    expect(appleSubscriptionAction({ purchaseDate: now }, now)).toBe("ignore");
  });
});

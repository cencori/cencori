import { describe, expect, it } from "vitest";
import { monthRange, readCategory } from "@/lib/studio/expenses";

describe("the month", () => {
  it("runs from its first day to the next month's, across the year end", () => {
    expect(monthRange("2026-12")).toEqual({ from: "2026-12-01", to: "2027-01-01" });
    expect(monthRange("2027-02")).toEqual({ from: "2027-02-01", to: "2027-03-01" });
  });

  it("refuses a month it cannot read", () => {
    expect(monthRange("2026-13")).toBeNull();
    expect(monthRange("December")).toBeNull();
  });

  it("keeps spending in known categories, anything else as other", () => {
    expect(readCategory(" Stock ")).toBe("stock");
    expect(readCategory("Data and airtime")).toBe("data and airtime");
    expect(readCategory("snacks")).toBe("other");
  });
});

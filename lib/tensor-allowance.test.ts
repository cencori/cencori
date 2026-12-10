import { describe, expect, it } from "vitest";
import { comesBack } from "@/lib/tensor-allowance";

describe("when a spent allowance comes back", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  it("says it as a person would", () => {
    expect(comesBack("2026-12-10T12:30:00Z", now)).toBe("within the hour");
    expect(comesBack("2026-12-10T17:00:00Z", now)).toBe("in 5 hours");
    expect(comesBack("2026-12-11T13:00:00Z", now)).toBe("tomorrow");
    expect(comesBack("2026-12-13T12:00:00Z", now)).toBe("in 3 days");
  });
  it("says nothing without a time to come", () => {
    expect(comesBack(null, now)).toBeNull();
    expect(comesBack("2026-12-01T00:00:00Z", now)).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { cleanEvents, MAX_EVENTS } from "@/lib/tensor-dashboards";

describe("dashboard events a page reports", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");

  it("keeps known events with their time and short details", () => {
    const events = cleanEvents([{ dashboard: "bots", kind: "message", detail: { where: "group" }, at: "2026-12-08T11:59:00Z" }], now);
    expect(events).toEqual([{ dashboard: "bots", kind: "message", detail: { where: "group" }, at: "2026-12-08T11:59:00.000Z" }]);
  });

  it("drops unknown dashboards and kinds, and switches, which only the server records", () => {
    expect(cleanEvents([{ dashboard: "other", kind: "open" }, { dashboard: "bots", kind: "switch" }, { dashboard: "classic", kind: "love" }], now)).toEqual([]);
  });

  it("puts times in the future or over a day old at now", () => {
    const [future, old] = cleanEvents(
      [
        { dashboard: "classic", kind: "active", at: "2026-12-09T00:00:00Z" },
        { dashboard: "classic", kind: "active", at: "2026-12-01T00:00:00Z" },
      ],
      now,
    );
    expect(future!.at).toBe(new Date(now).toISOString());
    expect(old!.at).toBe(new Date(now).toISOString());
  });

  it("keeps only short text details, and at most a report's worth of events", () => {
    const [event] = cleanEvents([{ dashboard: "bots", kind: "open", detail: { path: "x".repeat(500), Bad: "y", n: 3 } }], now);
    expect(event!.detail).toEqual({ path: "x".repeat(200) });
    expect(cleanEvents(Array.from({ length: 80 }, () => ({ dashboard: "bots", kind: "active" })), now)).toHaveLength(MAX_EVENTS);
  });

  it("takes nothing from what is not a list", () => {
    expect(cleanEvents({ dashboard: "bots" }, now)).toEqual([]);
  });
});

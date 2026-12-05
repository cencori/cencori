import { describe, expect, it } from "vitest";
import { applyScheduleChanges } from "@/lib/studio/schedule-change";
import { DEFAULT_SETTINGS } from "@/lib/studio/schedule-slots";

describe("applyScheduleChanges", () => {
  it("sets up a book from services and hours by day name", () => {
    const applied = applyScheduleChanges(DEFAULT_SETTINGS, {
      services: [{ name: "Knotless braids", minutes: 240, price: 35000 }, { name: "Wash", minutes: 30 }],
      hours: { sunday: null, monday: { open: "10:00", close: "19:00" } },
    });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.settings.services.map((service) => service.name)).toEqual(["Knotless braids", "Wash"]);
    expect(applied.settings.hours[0]).toBeNull();
    expect(applied.settings.hours[1]).toEqual({ open: "10:00", close: "19:00" });
    expect(applied.changes.map((change) => change.label)).toEqual(["Services", "Hours"]);
  });

  it("adds to the list, updating a service of the same name, and takes services off", () => {
    const first = applyScheduleChanges(DEFAULT_SETTINGS, { services: [{ name: "Trim", minutes: 30, price: 3000 }, { name: "Dye", minutes: 90 }] });
    if (!first.ok) throw new Error(first.error);
    const id = first.settings.services[0]!.id;
    const added = applyScheduleChanges(first.settings, { services: [{ name: "trim", minutes: 45, price: 5000 }, { name: "Shave", minutes: 20 }], add_services: true, remove_services: ["Dye"] });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.settings.services.map((service) => [service.name, service.minutes])).toEqual([["trim", 45], ["Shave", 20]]);
    // The updated service keeps its id, so bookings of it still point at it.
    expect(added.settings.services[0]!.id).toBe(id);
  });

  it("refuses a book with no services, and a change that changes nothing", () => {
    expect(applyScheduleChanges(DEFAULT_SETTINGS, { chairs: 2 })).toEqual({ ok: false, error: "The book needs at least one service (name and how long it takes)." });
    expect(applyScheduleChanges(DEFAULT_SETTINGS, {})).toEqual({ ok: false, error: "Nothing to change. Say what to set." });
  });
});

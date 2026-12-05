import { describe, expect, it } from "vitest";
import { plan } from "@/lib/studio/broadcast";
import { canWriteFreely, cleanTag } from "@/lib/studio/people";

const now = Date.parse("2026-12-05T12:00:00Z");
const person = (wrote: string | null, stopped = false) => ({ person: { phone: "2348031234567", name: "Tolu", last_wrote_at: wrote, opted_out_at: stopped ? "2026-12-01T00:00:00Z" : null } });

describe("writing to people on WhatsApp", () => {
  it("writes freely only within WhatsApp's 24 hours of their last message", () => {
    expect(canWriteFreely({ last_wrote_at: "2026-12-05T01:00:00Z" }, now)).toBe(true);
    expect(canWriteFreely({ last_wrote_at: "2026-12-04T12:30:00Z" }, now)).toBe(false);
    expect(canWriteFreely({ last_wrote_at: null }, now)).toBe(false);
  });

  it("never sends news to anyone who replied STOP, but still reminds them of what they owe", () => {
    const people = [person("2026-12-05T10:00:00Z"), person("2026-11-01T00:00:00Z"), person(null, true)];
    expect(plan(people, "news", now)).toEqual({ total: 3, free: 1, template: 1, opted_out: 1 });
    expect(plan(people, "owed", now)).toEqual({ total: 3, free: 1, template: 2, opted_out: 0 });
  });

  it("keeps group names plain", () => {
    expect(cleanTag("  VIP   Buyers ")).toBe("vip buyers");
    expect(cleanTag(42)).toBe("");
  });
});

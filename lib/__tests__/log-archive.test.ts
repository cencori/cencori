import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { ArchiveError, authorized, column, cutoff, dayStart, monthStart } from "@/lib/log-archive";

const now = new Date("2026-11-29T12:00:00Z");
const token = "t".repeat(40);

describe("the log archive's guards", () => {
  it("answers only the archive's own token, and nothing when none is set", () => {
    expect(authorized(`Bearer ${token}`, token)).toBe(true);
    expect(authorized(`Bearer ${"x".repeat(40)}`, token)).toBe(false);
    expect(authorized(token, token)).toBe(false);
    expect(authorized(`Bearer ${token}`, undefined)).toBe(false);
    expect(authorized("Bearer short", "short")).toBe(false);
  });

  it("never reaches the current month or the one before it", () => {
    expect(cutoff(1, now).toISOString()).toBe("2026-10-01T00:00:00.000Z");
    expect(cutoff(0, now).toISOString()).toBe("2026-10-01T00:00:00.000Z");
    expect(monthStart("2026-09", 1, now).toISOString()).toBe("2026-09-01T00:00:00.000Z");
    expect(() => monthStart("2026-10", 1, now)).toThrow(ArchiveError);
    expect(() => monthStart("2026-11", 1, now)).toThrow(ArchiveError);
    expect(() => dayStart("2026-10-03", 1, now)).toThrow(ArchiveError);
    expect(dayStart("2026-09-30", 1, now).toISOString()).toBe("2026-09-30T00:00:00.000Z");
    expect(() => dayStart("2026-09-31", 1, now)).toThrow(ArchiveError);
  });

  it("touches only the log tables it lists", () => {
    expect(column("api_gateway_request_logs")).toBe("created_at");
    expect(() => column("users")).toThrow(ArchiveError);
    expect(() => column("auth_users")).toThrow(ArchiveError);
  });
});

import { describe, expect, it } from "vitest";
import { ACTIVE_FOR_MS, isActiveProject } from "@/lib/tensor-cloud-tasks";

describe("projects in use", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  const row = (over: Record<string, unknown>) => ({ status: "stopped", created_at: "2026-11-01T00:00:00Z", kind: "project", active_at: "2026-12-08T00:00:00Z", ...over });

  it("counts a project used this week", () => {
    expect(isActiveProject(row({}), now)).toBe(true);
  });

  it("sets aside one untouched for seven days", () => {
    expect(isActiveProject(row({ active_at: new Date(now - ACTIVE_FOR_MS - 1).toISOString() }), now)).toBe(false);
  });

  it("never counts a bot's own computer, or what is gone", () => {
    expect(isActiveProject(row({ kind: "computer" }), now)).toBe(false);
    expect(isActiveProject(row({ status: "deleted" }), now)).toBe(false);
    expect(isActiveProject(row({ status: "failed" }), now)).toBe(false);
  });

  it("reads an older row by when it changed", () => {
    expect(isActiveProject(row({ active_at: null, updated_at: "2026-12-07T00:00:00Z" }), now)).toBe(true);
  });
});

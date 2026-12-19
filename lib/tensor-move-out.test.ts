import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { countScript, isMovingOut, packFolderScript } = await import("@/lib/tensor-move-out");

describe("moving projects out of a bot's computer", () => {
  it("packs the folder as the top of the new computer, with its chats' conversations", () => {
    const script = packFolderScript("projects/tmstylesandstrands", ["019a-thread", "bad'; rm -rf /"]);
    expect(script).toContain("--transform='s,^repo/projects/tmstylesandstrands,repo,'");
    expect(script).toContain("repo/projects/tmstylesandstrands");
    expect(script).toContain("-name '*019a-thread*'");
    // A thread id that is not one is left out, never run.
    expect(script).not.toContain("rm -rf /'");
    expect(script).toContain("--exclude=node_modules");
  });

  it("counts the files and the last commit where they are", () => {
    expect(countScript("/data/repo/projects/x")).toMatch(/^cd '\/data\/repo\/projects\/x'; \(git rev-parse HEAD/);
  });

  it("holds opening only while a move is under way", () => {
    const now = Date.parse("2026-12-19T10:00:00Z");
    expect(isMovingOut({ host_task_id: "h", moving_since: "2026-12-19T09:55:00Z" }, now)).toBe(true);
    expect(isMovingOut({ host_task_id: "h", moving_since: "2026-12-19T09:00:00Z" }, now)).toBe(false);
    expect(isMovingOut({ host_task_id: null, moving_since: "2026-12-19T09:59:00Z" }, now)).toBe(false);
    expect(isMovingOut({ host_task_id: "h", moving_since: null }, now)).toBe(false);
  });
});

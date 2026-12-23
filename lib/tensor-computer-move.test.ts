import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { isMoving, movesWanted, neverCloned, readPacked, unpackScript, PACK_SCRIPT, COUNT_SCRIPT } = await import("@/lib/tensor-computer-move");

describe("moving computers to Agent37", () => {
  it("moves none unless told, all, or the projects named", () => {
    expect(movesWanted({})).toEqual([]);
    expect(movesWanted({ TENSOR_MOVE_TO_AGENT37: "all" })).toBe("all");
    expect(movesWanted({ TENSOR_MOVE_TO_AGENT37: " a, b ,," })).toEqual(["a", "b"]);
  });

  it("takes a computer for empty only when its repository was never cloned", () => {
    const exit = (exit_code: number, timestamp: number, requested_stop?: boolean) => ({ type: "exit", timestamp, request: { exit_event: { exit_code, requested_stop } } });
    // As Fly tells it: the clone failed, and the machine stopped itself.
    expect(neverCloned({ state: "stopped", events: [exit(128, 2), { type: "start", timestamp: 1 }] })).toBe(true);
    expect(neverCloned({ state: "stopped", events: [exit(128, 1), exit(0, 2)] })).toBe(false);
    expect(neverCloned({ state: "stopped", events: [exit(128, 2, true)] })).toBe(false);
    expect(neverCloned({ state: "started", events: [exit(128, 2)] })).toBe(false);
    expect(neverCloned({ state: "stopped" })).toBe(false);
  });

  it("holds opening a project only while its move is under way", () => {
    const now = Date.parse("2026-12-19T10:00:00Z");
    expect(isMoving({ machine_id: "865901fe5d7568", moving_since: "2026-12-19T09:50:00Z" }, now)).toBe(true);
    expect(isMoving({ machine_id: "865901fe5d7568", moving_since: "2026-12-19T09:00:00Z" }, now)).toBe(false);
    expect(isMoving({ machine_id: "865901fe5d7568", moving_since: null }, now)).toBe(false);
    // An Agent37 computer moving to one with a screen (renewComputer) is held too.
    expect(isMoving({ machine_id: "z37abc", moving_since: "2026-12-19T09:59:00Z" }, now)).toBe(true);
    // A project moving out of a bot's computer is that move's to hold (lib/tensor-move-out.ts).
    expect(isMoving({ machine_id: "z37abc", moving_since: "2026-12-19T09:59:00Z", host_task_id: "h" }, now)).toBe(false);
  });

  it("reads what the pack said, and refuses what it cannot", () => {
    const sha = "a".repeat(64);
    expect(readPacked(`12345\n${sha}\npiece.0000 piece.0001 `)).toEqual({ bytes: 12345, sha256: sha, pieces: ["piece.0000", "piece.0001"] });
    expect(readPacked("tar: error\n")).toBeNull();
    expect(readPacked(`12\n${sha}\n`)).toBeNull();
  });

  it("packs the project and Tensor's conversations, not what is made again or open", () => {
    expect(PACK_SCRIPT).toContain("repo home");
    for (const left of ["node_modules", ".next", "home/config.toml", "home/*.sqlite"]) expect(PACK_SCRIPT).toContain(left);
    expect(COUNT_SCRIPT).toContain("home/sessions");
    expect(unpackScript("b".repeat(64))).toContain(`= "${"b".repeat(64)}" ]`);
    expect(unpackScript("b".repeat(64))).toContain("rm -rf /data/repo/.git");
  });
});

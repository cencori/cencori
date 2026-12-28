import { beforeEach, describe, expect, it, vi } from "vitest";

const tell = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/tensor-project-work", () => ({ tellInChat: tell }));
vi.mock("@/lib/tensor-chats", () => ({ updatePlainChat: async () => undefined }));

import { canLinkMac, finishMacJob, hearFromMac, keepMacSteps, macLine, macOfRequest, macWorkGone, readMac, readSteps, settleQuietMacWork, startMacWork, takeMacJob, type Mac } from "./tensor-mac-work";

type Row = Record<string, unknown>;
const MAC = "11111111-1111-4111-8111-111111111111";

/** The two tables, with the filters these calls make. */
function db(seed: { macs?: Row[]; jobs?: Row[] } = {}) {
  const tables: Record<string, Row[]> = { tensor_macs: seed.macs ?? [], tensor_bot_jobs: seed.jobs ?? [] };
  const from = (name: string) => {
    const rows = tables[name];
    const tests: Array<(row: Row) => boolean> = [];
    let change: Row | null = null;
    let made: Row | null = null;
    let gone = false;
    const run = () => {
      if (made) {
        if (rows.some((row) => row.id === made!.id)) return { data: null, error: { code: "23505" } };
        rows.push(made);
        return { data: [made], error: null };
      }
      const found = rows.filter((row) => tests.every((test) => test(row)));
      if (change) for (const row of found) Object.assign(row, change);
      if (gone) for (const row of found) rows.splice(rows.indexOf(row), 1);
      return { data: found, error: null };
    };
    const chain: Record<string, unknown> = {
      select: () => chain,
      order: () => chain,
      limit: () => chain,
      eq: (key: string, value: unknown) => (tests.push((row) => row[key] === value), chain),
      is: (key: string, value: unknown) => (tests.push((row) => (row[key] ?? null) === value), chain),
      not: (key: string) => (tests.push((row) => (row[key] ?? null) !== null), chain),
      lt: (key: string, value: string) => (tests.push((row) => String(row[key]) < value), chain),
      update: (value: Row) => ((change = value), chain),
      delete: () => ((gone = true), chain),
      insert: (value: Row) => ((made = { id: `job-${rows.length + 1}`, status: "running", started_at: new Date().toISOString(), ...value }), chain),
      single: async () => ({ error: run().error, data: made }),
      maybeSingle: async () => {
        const { data, error } = run();
        return { data: data?.[0] ?? null, error };
      },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve),
    };
    return chain;
  };
  return { tables, admin: { from } as never };
}

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const mac = (over: Partial<Mac> = {}): Mac => ({ id: MAC, user_id: "u", name: "Studio Mac", system: "mac", folders: [{ id: "f1", name: "shop-app" }], seen_at: ago(5_000), ...over });
const start = (admin: never, over = {}) => startMacWork(admin, { userId: "u", plainChatId: "c", macId: MAC, folder: "Shop app", job: "Fix the login page", ...over });

describe("work on their own computer", () => {
  beforeEach(() => tell.mockClear());

  it("gives a job to a computer that is on and awake, in a folder added there", async () => {
    const { admin, tables } = db({ macs: [mac() as never] });
    expect(await start(admin)).toMatchObject({ ok: true, folder: "shop-app" });
    expect(tables.tensor_bot_jobs[0]).toMatchObject({ mac_id: MAC, mac_folder: "f1", plain_chat_id: "c", task_id: null });
  });

  it("starts nothing when it is off, asleep, someone else's, or the folder was not added", async () => {
    for (const [seed, over] of [[[], {}], [[mac({ seen_at: ago(10 * 60_000) })], {}], [[mac({ user_id: "other" })], {}], [[mac()], { folder: "Documents" }]] as const) {
      const { admin, tables } = db({ macs: [...seed] as never });
      expect(await start(admin, over)).toMatchObject({ ok: false });
      expect(tables.tensor_bot_jobs).toHaveLength(0);
    }
  });

  it("hands waiting work over once, and only its own", async () => {
    const job = { id: "j", user_id: "u", mac_id: MAC, mac_folder: "f1", job: "Fix it", status: "running", mac_taken_at: null, heartbeat_at: ago(0), started_at: ago(0) };
    const { admin } = db({ macs: [mac() as never], jobs: [job, { ...job, id: "other", mac_id: "another" }] });
    const said = { name: "Studio Mac", system: "mac" as const, folders: [] };
    expect(await hearFromMac(admin, "u", MAC, said)).toEqual({ jobs: [{ id: "j", job: "Fix it", folder: "f1" }] });
    expect(await takeMacJob(admin, "u", MAC, "j")).toBe(true);
    expect(await takeMacJob(admin, "u", MAC, "j")).toBe(false);
    expect(await hearFromMac(admin, "u", MAC, said)).toEqual({ jobs: [] });
    // Another account cannot speak for this computer.
    expect(await hearFromMac(admin, "stranger", MAC, said)).toBeNull();
  });

  it("tells them once what came of it, and is not wanted after", async () => {
    const { admin, tables } = db({ jobs: [{ id: "j", user_id: "u", mac_id: MAC, status: "running", heartbeat_at: ago(0), started_at: ago(0) }] });
    expect(await finishMacJob(admin, "u", "j", { done: "Fixed." }, MAC)).toBe(true);
    expect(await finishMacJob(admin, "u", "j", { failed: "late" }, MAC)).toBe(false);
    expect(tell).toHaveBeenCalledTimes(1);
    expect(tables.tensor_bot_jobs[0]).toMatchObject({ status: "done", result: "Fixed." });
    expect(await keepMacSteps(admin, "u", MAC, "j", null)).toBe(false);
  });

  it("says a computer that went away has stopped, and leaves one that is working alone", async () => {
    const base = { user_id: "u", mac_id: MAC, status: "running", started_at: ago(20 * 60_000) };
    const { admin, tables } = db({ jobs: [
      { ...base, id: "untaken", heartbeat_at: ago(3 * 60_000), mac_taken_at: null },
      { ...base, id: "quiet", heartbeat_at: ago(5 * 60_000), mac_taken_at: ago(15 * 60_000) },
      { ...base, id: "working", heartbeat_at: ago(3 * 60_000), mac_taken_at: ago(15 * 60_000) },
    ] });
    expect(await settleQuietMacWork(admin)).toBe(2);
    expect(tables.tensor_bot_jobs.map((row) => row.status)).toEqual(["failed", "failed", "running"]);
    expect(tables.tensor_bot_jobs[0].error).toContain("never picked it up");
    expect(macWorkGone({ mac_taken_at: null, heartbeat_at: ago(0), started_at: ago(0) })).toBeNull();
  });

  it("knows which computer a message is from, and speaks of it truly", () => {
    const from = (said: string) => new Headers({ "x-tensor-device": said });
    expect(macOfRequest(from(`app=mac&link=${MAC}`))).toBe(MAC);
    expect(macOfRequest(from("app=mac&link=off"))).toBeNull();
    expect(canLinkMac(from("app=mac&link=off"))).toBe(true);
    expect(canLinkMac(from("app=mac"))).toBe(false);
    expect(macLine([mac()], MAC, true)).toContain("shop-app");
    expect(macLine([], null, true)).toContain("off now");
    expect(macLine([mac()], null, false)).toContain("cannot start");
    expect(macLine([], null, false)).toBe("");
  });

  it("keeps only what it knows of what a computer says", () => {
    expect(readMac({ name: " My  Mac ", system: "mac", folders: [{ id: "a", name: "x", path: "/Users/me" }, {}] })).toEqual({ name: "My Mac", system: "mac", folders: [{ id: "a", name: "x" }] });
    expect(readMac({ system: "toaster", folders: [] })).toBeNull();
    expect(readSteps([{ type: "commandExecution", id: "1", command: "npm test", status: "completed", exitCode: 0, aggregatedOutput: "secret" }, { type: "x", id: "2" }, null])).toEqual([{ type: "commandExecution", id: "1", command: "npm test", status: "completed", exitCode: 0 }]);
  });
});

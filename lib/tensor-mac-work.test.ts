import { beforeEach, describe, expect, it, vi } from "vitest";

const tell = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/tensor-project-work", () => ({ tellInChat: tell }));
const seal = vi.hoisted(() => vi.fn(async () => "sealed" as string | null));
vi.mock("@/lib/tensor-actions", () => ({ sealAction: seal }));
vi.mock("@/lib/tensor-chats", () => ({ updatePlainChat: async () => undefined }));

import { answerMacWork, askedPlace, canLinkMac, finishMacJob, goAhead, hearFromMac, keepMacSteps, macLine, macOfRequest, macWorkGone, readHeld, readMac, readSteps, settleQuietMacWork, startMacWork, stopMacWork, takeMacJob, waitingOn, type Mac } from "./tensor-mac-work";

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
      gte: (key: string, value: string) => (tests.push((row) => String(row[key]) >= value), chain),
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
const start = (admin: never, over = {}) => startMacWork(admin, { userId: "u", plainChatId: "c", here: MAC as string | null, folder: "Shop app", job: "Fix the login page", ...over });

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

  it("looks on the computer itself for what is not in a folder there, only where that is open", async () => {
    const wide = mac({ folders: [{ id: "computer", name: "Whole computer" }, { id: "f1", name: "shop-app" }] });
    const { admin, tables } = db({ macs: [wide as never] });
    expect(await start(admin)).toMatchObject({ ok: true, folder: "shop-app" });
    expect(await start(admin, { folder: "Whole computer", job: "Find the receipt" })).toMatchObject({ ok: true });
    expect(await start(admin, { folder: "my-site" })).toMatchObject({ ok: true, folder: "Whole computer" });
    expect(tables.tensor_bot_jobs.map((row) => row.mac_folder)).toEqual(["f1", "computer", "computer"]);
    expect(tables.tensor_bot_jobs[1].job).toBe("Find the receipt");
    expect(tables.tensor_bot_jobs[2].job).toContain('"my-site"');
    expect(macLine([wide], MAC, true)).toContain("the whole computer");
    expect(macLine([wide], MAC, true)).toContain("Folders: shop-app");
    expect(macLine([mac()], MAC, true)).toContain("and nowhere else");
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
    expect(macLine([mac({ anywhere: true })], null, false)).toMatch(/Studio Mac, awake\. Folders: shop-app/);
    expect(macLine([mac({ anywhere: true, seen_at: ago(10 * 60_000) })], null, false)).toContain("asleep, offline or closed now");
    expect(macLine([], null, false)).toBe("");
  });

  it("keeps only what it knows of what a computer says", () => {
    expect(readMac({ name: " My  Mac ", system: "mac", folders: [{ id: "a", name: "x", path: "/Users/me" }, {}] })).toEqual({ name: "My Mac", system: "mac", folders: [{ id: "a", name: "x" }], anywhere: false });
    expect(readMac({ system: "toaster", folders: [] })).toBeNull();
    expect(readSteps([{ type: "commandExecution", id: "1", command: "npm test", status: "completed", exitCode: 0, aggregatedOutput: "secret" }, { type: "x", id: "2" }, null])).toEqual([{ type: "commandExecution", id: "1", command: "npm test", status: "completed", exitCode: 0 }]);
  });

  it("is started from anywhere, where the computer allows that", async () => {
    const from = async (macs: Mac[], over = {}) => {
      const { admin, tables } = db({ macs: macs as never });
      return { done: await start(admin, { here: null, ...over }), jobs: tables.tensor_bot_jobs };
    };
    expect((await from([mac()])).done).toMatchObject({ ok: false, error: expect.stringContaining("not turned on for where they are") });
    expect((await from([mac({ anywhere: true })])).done).toMatchObject({ ok: true, computer: "Studio Mac" });
    const asleep = mac({ anywhere: true, seen_at: ago(10 * 60_000) });
    expect((await from([asleep])).done).toMatchObject({ ok: false, error: expect.stringMatching(/not answering.*GitHub.*not pushed/) });
    // The same folder on two: the one that is awake, unless they named the other.
    const other = mac({ id: "22222222-2222-4222-8222-222222222222", name: "Laptop", anywhere: true });
    expect((await from([asleep, other])).done).toMatchObject({ ok: true, computer: "Laptop" });
    expect((await from([asleep, other], { computer: "studio mac" })).done).toMatchObject({ ok: false });
    expect((await from([mac({ user_id: "other", anywhere: true })])).jobs).toHaveLength(0);
  });

  const HELD = [{ id: "77777777-7777-4777-8777-777777777777", why: "it sends something out", command: "cd . && git push" }];
  const working = { id: "j", user_id: "u", plain_chat_id: "c", mac_id: MAC, mac_folder: "f1", job: "Fix it", status: "running", heartbeat_at: ago(0), started_at: ago(0) };

  it("asks for their yes to what was held back, and gives the computer only its ids, once", async () => {
    const { admin, tables } = db({ macs: [mac({ anywhere: true }) as never], jobs: [{ ...working }] });
    await finishMacJob(admin, "u", "j", { done: "Fixed." }, MAC, HELD);
    expect(tell).toHaveBeenCalledWith(admin, expect.anything(), { done: "Fixed." }, "Fixed.", { steps: HELD, confirm: "sealed" });
    expect(await goAhead(admin, { userId: "u", chatId: "another" })).toMatchObject({ ok: false });
    expect(await goAhead(admin, { userId: "stranger", chatId: "c" })).toMatchObject({ ok: false });
    expect(await goAhead(admin, { userId: "u", chatId: "c", jobId: "j" })).toMatchObject({ ok: true, steps: HELD });
    expect(await goAhead(admin, { userId: "u", chatId: "c", jobId: "j" })).toMatchObject({ ok: false });
    expect(tables.tensor_bot_jobs).toHaveLength(2);
    const said = { name: "Studio Mac", system: "mac" as const, folders: [], anywhere: true };
    const given = (await hearFromMac(admin, "u", MAC, said))!.jobs.find((one) => one.id !== "j");
    expect(given).toMatchObject({ approved: [HELD[0]!.id], folder: "f1" });
    expect(JSON.stringify(given)).not.toContain("git push");
  });

  it("does not ask from a chat when the computer keeps that to itself, and keeps waiting while it is asleep", async () => {
    const before = db({ macs: [mac() as never], jobs: [{ ...working }] });
    await finishMacJob(before.admin, "u", "j", { done: "Fixed." }, MAC, HELD);
    expect(tell).toHaveBeenLastCalledWith(before.admin, expect.anything(), expect.anything(), "Fixed.", null);
    // An app that has the card says so by offering the whole computer.
    const kept = db({ macs: [mac({ folders: [{ id: "computer", name: "Whole computer" }] }) as never], jobs: [{ ...working }] });
    await finishMacJob(kept.admin, "u", "j", { done: "Fixed." }, MAC, HELD);
    expect(tell).toHaveBeenLastCalledWith(kept.admin, expect.anything(), expect.anything(), "Fixed.", { steps: HELD, confirm: null });
    expect(await goAhead(kept.admin, { userId: "u", chatId: "c" })).toMatchObject({ ok: false, error: expect.stringContaining("press Allow") });
    expect(kept.tables.tensor_bot_jobs[0]!.mac_held).toEqual(HELD);
    const asleep = db({ macs: [mac({ anywhere: true, seen_at: ago(10 * 60_000) }) as never], jobs: [{ ...working, status: "done", finished_at: ago(0), mac_held: HELD }] });
    expect(await goAhead(asleep.admin, { userId: "u", chatId: "c" })).toMatchObject({ ok: false, error: expect.stringContaining("still waits") });
    expect(asleep.tables.tensor_bot_jobs[0]!.mac_held).toEqual(HELD);
  });

  it("is answered on the computer itself, once, whatever it lets be asked from elsewhere", async () => {
    const seed = () => db({ macs: [mac() as never], jobs: [{ ...working, status: "done", finished_at: ago(0), mac_held: HELD }] });
    const yes = seed();
    expect(waitingOn(yes.tables.tensor_bot_jobs[0] as never)).toEqual(HELD);
    expect(await answerMacWork(yes.admin, "u", "22222222-2222-4222-8222-222222222222", "j", true)).toMatchObject({ ok: false });
    expect(await answerMacWork(yes.admin, "stranger", MAC, "j", true)).toMatchObject({ ok: false });
    expect(await answerMacWork(yes.admin, "u", MAC, "j", true)).toEqual({ ok: true, next: "job-2" });
    expect(yes.tables.tensor_bot_jobs[1]).toMatchObject({ mac_approved: [HELD[0]!.id], mac_folder: "f1" });
    expect(await answerMacWork(yes.admin, "u", MAC, "j", true)).toMatchObject({ ok: false });
    const no = seed();
    expect(await answerMacWork(no.admin, "u", MAC, "j", false)).toEqual({ ok: true });
    expect(no.tables.tensor_bot_jobs).toHaveLength(1);
    expect(waitingOn(no.tables.tensor_bot_jobs[0] as never)).toEqual([]);
    expect(waitingOn({ status: "done", finished_at: ago(13 * 60 * 60_000), mac_held: HELD })).toEqual([]);
    expect(askedPlace("cd . && tensor-look '/Users/me/My files'")).toEqual({ does: "look", place: "/Users/me/My files" });
    expect(askedPlace("cd . && tensor-look '/a' && rm b")).toBeNull();
  });

  it("takes a command whole or not at all", () => {
    expect(readHeld([...HELD, { ...HELD[0], command: "x".repeat(2_001) }, { ...HELD[0], id: "no" }, null])).toEqual(HELD);
    expect(readHeld("x")).toEqual([]);
  });

  it("stops when they say so, and says nothing more about it", async () => {
    const { admin, tables } = db({ jobs: [{ ...working }, { ...working, id: "theirs", user_id: "other" }, { ...working, id: "cloud", mac_id: null }] });
    expect(await stopMacWork(admin, "u")).toBe(1);
    expect(tables.tensor_bot_jobs.map((row) => row.status)).toEqual(["failed", "running", "running"]);
    expect(await keepMacSteps(admin, "u", MAC, "j", null)).toBe(false);
    expect(await finishMacJob(admin, "u", "j", { failed: "They stopped it." }, MAC)).toBe(false);
    expect(tell).not.toHaveBeenCalled();
  });
});

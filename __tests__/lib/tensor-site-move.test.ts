import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/tensor-billing", () => ({
  getOrCreateTensorBillingAccount: async () => ({ plan_code: "starter" }),
  effectiveTensorPlan: () => "starter",
}));

import { AppHosts, hostToken } from "@/lib/tensor-app-hosts";
import { sitesFly, type TensorCloudConfig } from "@/lib/tensor-cloud";
import { destroySiteMachine, ensureSiteMachine, type TensorCloudDeployment } from "@/lib/tensor-cloud-tasks";
import { isSiteMoving, moveSite, RESUME_SCRIPT, sendScript, siteMovesWanted } from "@/lib/tensor-site-move";

const TASK = "49195752-541c-4b08-90e2-bb209026445a";
const FLY = "83d594a7516de8";
const HOST = "z37abcdefghij";
const config = {
  sandboxTokenSecret: "s".repeat(40),
  ticketSecret: "t".repeat(40),
  gatewayUrl: "wss://gateway.test",
  sitesApp: "sites-test",
  sitesFlyApiToken: "fly-token",
  flyApiToken: "fly-token",
  sitesImage: "image",
  agent37: { apiKey: "the-key", region: "us" },
} as unknown as TensorCloudConfig;

const row = (over: Partial<TensorCloudDeployment> = {}) =>
  ({ task_id: TASK, user_id: "u1", name: "shop", kind: "app", machine_id: FLY, volume_id: "vol_1", published_at: "2026-12-01T00:00:00Z", ...over }) as TensorCloudDeployment;

/** A database that hands back one deployment, and notes what is written to it. */
function database(deployment: TensorCloudDeployment | null) {
  const writes: Record<string, unknown>[] = [];
  const from = (table: string) => {
    const query: Record<string, unknown> = {};
    for (const name of ["select", "eq", "neq", "is", "not", "or", "lt", "in", "limit", "order"]) query[name] = () => query;
    query.update = (change: Record<string, unknown>) => {
      writes.push(change);
      return query;
    };
    const answer = { data: table === "tensor_cloud_deployments" ? deployment : null, error: null };
    query.maybeSingle = async () => answer;
    query.single = async () => answer;
    query.then = (done: (value: unknown) => unknown) => Promise.resolve(answer).then(done);
    return query;
  };
  return { admin: { from } as never, writes };
}

type Call = { method: string; url: string; body: string; headers: Record<string, string> };
/** Answers by the first pattern that matches "METHOD url"; anything else is a 404. */
function network(answers: [RegExp, number, unknown][]) {
  const calls: Call[] = [];
  const fetcher = (async (url: string | URL, init: RequestInit = {}) => {
    const call = { method: init.method ?? "GET", url: String(url), body: String(init.body ?? ""), headers: (init.headers ?? {}) as Record<string, string> };
    calls.push(call);
    const found = answers.find(([pattern]) => pattern.test(`${call.method} ${call.url}`));
    return new Response(JSON.stringify(found ? found[2] : { error: "no" }), { status: found ? found[1] : 404 });
  }) as typeof fetch;
  return { fetcher, calls, asked: (pattern: RegExp) => calls.filter((one) => pattern.test(`${one.method} ${one.url}`)) };
}

const listed: [RegExp, number, unknown] = [/GET .*\/v1\/instances$/, 200, { data: [
  { id: "someoneelse", status: "running", template: "tensor-computer" },
  { id: "fullfullfu", status: "running", template: "tensor-apps" },
  { id: "abcdefghij", status: "sleeping", template: "tensor-apps" },
] }];
const full: [RegExp, number, unknown] = [/PUT https:\/\/fullfullfu-8080/, 409, { code: "full" }];
const room: [RegExp, number, unknown] = [/PUT https:\/\/abcdefghij-8080/, 200, { placed: true }];
const app = { taskId: TASK, tokenSha256: "a".repeat(64), diskGb: 1 };

describe("a place on a shared machine", () => {
  it("is on the first of ours with room, asked with the manager's own token", async () => {
    const { fetcher, asked } = network([listed, full, room]);
    expect(await new AppHosts(config, fetcher).place(app)).toEqual({ ok: true, value: HOST });
    expect(asked(/someoneelse|POST/)).toEqual([]);
    expect(asked(/abcdefghij/)[0]!.headers).toMatchObject({ "x-agent37-key": "the-key", authorization: `Bearer ${hostToken(config.sandboxTokenSecret)}` });
  });

  it("is on a new machine only when every one is full", async () => {
    const { fetcher, asked } = network([
      [/GET .*\/v1\/instances$/, 200, { data: [{ id: "fullfullfu", status: "running", template: "tensor-apps" }] }],
      full,
      [/POST .*\/v1\/instances$/, 201, { id: "abcdefghij", status: "running" }],
      [/GET https:\/\/abcdefghij-8080.*status/, 200, {}],
      room,
    ]);
    expect(await new AppHosts(config, fetcher).place(app)).toEqual({ ok: true, value: HOST });
    expect(JSON.parse(asked(/POST/)[0]!.body)).toMatchObject({ template: "tensor-apps", region: "eu", auto_sleep: true, mount_path: "/data" });
  });

  it("makes no machine when one did not answer, or the list could not be had", async () => {
    for (const answers of [[listed, full, [/PUT/, 502, {}]], [[/GET/, 500, {}]]] as [RegExp, number, unknown][][]) {
      const { fetcher, asked } = network(answers);
      expect((await new AppHosts(config, fetcher).place(app)).ok).toBe(false);
      expect(asked(/POST/)).toEqual([]);
    }
  });
});

describe("a published app's machine", () => {
  it("is a shared one for a new app, which the deployment records", async () => {
    const { fetcher, asked } = network([listed, full, room]);
    const { admin, writes } = database(null);
    expect(await ensureSiteMachine(admin, sitesFly(config, fetcher), config, row({ machine_id: null, volume_id: null }), 1)).toEqual({ ok: true, machineId: HOST });
    expect(writes).toMatchObject([{ machine_id: HOST, volume_id: "agent37-disk" }]);
    expect(asked(/fly|machines\.dev/)).toEqual([]);
  });

  it("is never destroyed for one app when it is shared: the app is taken off it, and what it left on Fly removed", async () => {
    const { fetcher, asked } = network([[/DELETE https:\/\/abcdefghij-8080/, 200, {}], [/DELETE .*(machines|volumes)\//, 200, {}]]);
    const { admin, writes } = database(row({ machine_id: HOST, moved_from_machine_id: FLY, moved_from_volume_id: "vol_1" }));
    expect(await destroySiteMachine(admin, sitesFly(config, fetcher), { task_id: TASK, machine_id: HOST, volume_id: "agent37-disk" })).toBe(true);
    expect(asked(/DELETE .*abcdefghij/).map((one) => one.url)).toEqual([`https://abcdefghij-8080.agent37.app/_host/apps/${TASK}`]);
    expect(asked(/DELETE .*v1\/instances/)).toEqual([]);
    expect(asked(new RegExp(`DELETE .*machines/${FLY}`))).toHaveLength(1);
    expect(asked(/DELETE .*volumes\/vol_1/)).toHaveLength(1);
    expect(writes.at(-1)).toMatchObject({ machine_id: null, moved_from_machine_id: null });
  });

  it("stays recorded when the shared machine did not answer", async () => {
    const { fetcher } = network([[/DELETE/, 502, {}]]);
    const { admin, writes } = database(row());
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await destroySiteMachine(admin, sitesFly(config, fetcher), { task_id: TASK, machine_id: HOST, volume_id: "agent37-disk" })).toBe(false);
    expect(writes).toEqual([]);
  });
});

describe("moving a published app", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const fly: [RegExp, number, unknown][] = [
    [new RegExp(`GET .*/machines/${FLY}$`), 200, { id: FLY, state: "stopped" }],
    [/POST .*\/exec$/, 200, { stdout: "sending\n", exit_code: 0 }],
    [/POST .*\/(start|stop)$/, 200, {}],
    [/GET .*\/wait/, 200, { ok: true }],
    [/POST .*signed-url$/, 200, { url: "https://abcdefghij-8080.agent37.app/?a37_token=T" }],
  ];
  const run = async (answers: [RegExp, number, unknown][]) => {
    const web = network([listed, full, room, ...fly, ...answers]);
    vi.stubGlobal("fetch", web.fetcher);
    const { admin, writes } = database(row());
    const moving = moveSite(admin, config, TASK);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    return { ...web, writes, result: await moving };
  };

  it("sends visitors over only once its files have arrived, and keeps the Fly copy", async () => {
    const { calls, asked, writes, result } = await run([
      [/GET https:\/\/abcdefghij-8080.*apps/, 200, { imported: { ok: true, files: 12 } }],
      [/POST .*sites\/move/, 200, { ok: true }],
    ]);
    expect(result).toMatchObject({ ok: true, machineId: HOST });
    const order = calls.map((one) => one.url);
    expect(order.findIndex((url) => /_host\/apps\/[^/]+$/.test(url) && url.includes("abcdefghij"))).toBeLessThan(order.findIndex((url) => url.includes("/v1/sites/move")));
    expect(writes.at(-1)).toMatchObject({ machine_id: HOST, moved_from_machine_id: FLY, moved_from_volume_id: "vol_1", moving_since: null });
    expect(asked(/POST .*\/stop$/)).toHaveLength(1);
    expect(asked(/DELETE/)).toEqual([]);
  });

  it("lets the app carry on where it was when its files did not arrive", async () => {
    const { asked, writes, result } = await run([[/GET https:\/\/abcdefghij-8080.*apps/, 200, { imported: { ok: false, error: "3 of 12" } }], [/DELETE https:\/\/abcdefghij-8080/, 200, {}]]);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("3 of 12") });
    expect(asked(/sites\/move/)).toEqual([]);
    expect(JSON.parse(asked(/POST .*\/exec$/).at(-1)!.body).stdin).toBe(RESUME_SCRIPT);
    expect(asked(/DELETE https:\/\/abcdefghij-8080/)).toHaveLength(1);
    expect(asked(/DELETE .*machines\.dev|DELETE .*fly/)).toEqual([]);
    expect(writes.some((one) => "machine_id" in one)).toBe(false);
  });

  it("removes neither copy when it cannot tell which one visitors are on", async () => {
    const { asked, writes, result } = await run([[/GET https:\/\/abcdefghij-8080.*apps/, 200, { imported: { ok: true, files: 12 } }], [/POST .*sites\/move/, 502, {}]]);
    expect(result.ok).toBe(false);
    expect(asked(/DELETE/)).toEqual([]);
    expect(writes.some((one) => "machine_id" in one)).toBe(false);
  });

  it("keeps what opens the shared machine off every command line", () => {
    const script = sendScript({ link: "https://abcdefghij-8080.agent37.app/?a37_token=LINK", importToken: "ONCE", taskId: TASK });
    for (const line of script.split("\n").filter((one) => /LINK|ONCE/.test(one))) expect(line).toMatch(/^(url|header) = "/);
  });

  it("is only for the apps named, and holds publishing back only while it is under way", () => {
    expect(siteMovesWanted({})).toEqual([]);
    expect(siteMovesWanted({ TENSOR_MOVE_SITES: "all" })).toBe("all");
    expect(siteMovesWanted({ TENSOR_MOVE_SITES: `${TASK}, ` })).toEqual([TASK]);
    const now = Date.parse("2026-12-23T04:00:00Z");
    expect(isSiteMoving({ moving_since: "2026-12-23T03:55:00Z" }, now)).toBe(true);
    expect(isSiteMoving({ moving_since: "2026-12-23T03:30:00Z" }, now)).toBe(false);
    expect(isSiteMoving({ moving_since: null }, now)).toBe(false);
  });
});

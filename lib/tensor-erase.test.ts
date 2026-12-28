import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const did = vi.hoisted(() => ({ log: [] as string[], files: new Map<string, string[]>(), forgetCardFails: false }));
vi.mock("@/lib/tensor-renewals", () => ({ forgetCard: async () => { if (did.forgetCardFails) throw new Error("Bachs is down"); did.log.push("card"); } }));
vi.mock("@/lib/tensor-connectors", () => ({ listTensorConnections: async () => [{ id: "c1" }], removeTensorConnection: async (_a: unknown, _u: string, id: string) => { did.log.push(`app ${id}`); } }));
vi.mock("@/lib/tensor-own-whatsapp", () => ({ disconnectOwnWhatsApp: async () => { did.log.push("whatsapp"); } }));
vi.mock("@/lib/tensor-memory", () => ({ forgetEverything: async () => { did.log.push("memory"); } }));
vi.mock("@/lib/tensor-cloud", () => ({ readTensorCloudConfig: () => ({}), sitesFly: () => ({}) }));
vi.mock("@/lib/tensor-agent37", () => ({ SandboxMachines: class {} }));
vi.mock("@/lib/tensor-cloud-tasks", () => ({ destroyTask: async (_a: unknown, _f: unknown, task: { id: string }) => { did.log.push(`project ${task.id}`); } }));
vi.mock("@/lib/storage/files", () => ({
  listFiles: async (bucket: string, folder: string) => did.files.get(`${bucket}/${folder}`) ?? [],
  removeFiles: async (bucket: string, keys: string[]) => { did.log.push(`files ${bucket}`); did.files.delete(`${bucket}/${keys[0].slice(0, keys[0].lastIndexOf("/"))}`); },
}));

import { eraseTensorData, THEIR_TABLES } from "./tensor-erase";

const ME = "11111111-1111-4111-8111-111111111111";
type Row = Record<string, unknown>;

/** Rows in memory, answering the few questions asked of the database here. */
function database(tables: Record<string, Row[]>, failing: Record<string, { code?: string; message: string }> = {}) {
  const from = (table: string) => {
    const tests: Array<(row: Row) => boolean> = [];
    let act: "read" | "delete" | Row = "read";
    let range: [number, number] | null = null;
    const run = () => {
      if (failing[table]) return { data: null, error: failing[table] };
      const rows = tables[table] ?? [];
      const mine = rows.filter((row) => tests.every((test) => test(row)));
      if (act === "delete") tables[table] = rows.filter((row) => !mine.includes(row));
      else if (act !== "read") mine.forEach((row) => Object.assign(row, act));
      return { data: range ? mine.slice(range[0], range[1] + 1) : mine, error: null };
    };
    const query: Record<string, unknown> = {
      select: () => query, order: () => query,
      delete: () => { act = "delete"; return query; },
      update: (to: Row) => { act = to; return query; },
      eq: (key: string, value: unknown) => { tests.push((row) => row[key] === value); return query; },
      neq: (key: string, value: unknown) => { tests.push((row) => row[key] !== value); return query; },
      is: (key: string, value: unknown) => { tests.push((row) => (row[key] ?? null) === value); return query; },
      not: (key: string) => { tests.push((row) => row[key] != null); return query; },
      in: (key: string, values: unknown[]) => { tests.push((row) => values.includes(row[key])); return query; },
      gte: (key: string, value: string) => { tests.push((row) => String(row[key]) >= value); return query; },
      lte: (key: string, value: string) => { tests.push((row) => String(row[key]) <= value); return query; },
      range: (a: number, b: number) => { range = [a, b]; return query; },
      maybeSingle: async () => { const { data, error } = run(); return { data: data?.[0] ?? null, error }; },
      then: (done: (value: unknown) => unknown) => Promise.resolve(run()).then(done),
    };
    return query;
  };
  return { from } as never;
}

const filled = () => ({
  ...Object.fromEntries(THEIR_TABLES.map((table) => [table, [{ id: `${table}-mine`, user_id: ME }, { id: `${table}-other`, user_id: "other" }]])),
  basecode_billing_accounts: [{ id: "acc", user_id: ME }],
  tensor_renewals: [{ account_id: "acc", auto_renew: true }, { account_id: "acc2", auto_renew: true }],
  tensor_cloud_tasks: [{ id: "t1", user_id: ME, status: "ready", title: "Secret plan" }, { id: "t2", user_id: "other", status: "ready", title: "Theirs" }],
  tool_connections: [{ id: "c1", owner_type: "user", external_user_id: ME, status: "active" }, { id: "c2", owner_type: "user", external_user_id: "other", status: "active" }],
  basecode_usage_events: Array.from({ length: 150 }, (_, at) => ({ id: at, account_id: "acc", gateway_request_id: `r${at}`, created_at: "2026-12-01T10:00:00.000Z" })),
  ai_requests: [...Array.from({ length: 150 }, (_, at) => `r${at}`), "someone-else"].map((request_id) => ({ request_id, created_at: "2026-12-01T10:00:01.000Z", cost_usd: 1, request_payload: { messages: ["hi"] }, response_payload: { content: "yo" }, ip_address: "1.2.3.4" })),
  tensor_api_keys: [{ id: "k", user_id: ME, revoked_at: null }],
}) as Record<string, Row[]>;

beforeEach(() => { did.log = []; did.files.clear(); did.forgetCardFails = false; vi.spyOn(console, "error").mockImplementation(() => undefined); });

describe("deleting an account", () => {
  it("removes everything of theirs and nothing of anyone else's", async () => {
    const tables = filled();
    did.files.set("tensor-files/chats/tensor_chats-mine", ["chats/tensor_chats-mine/a.pdf"]);
    did.files.set(`tensor-voice/${ME}`, [`${ME}/a.mp3`]);
    await eraseTensorData(database(tables), ME);
    for (const table of THEIR_TABLES) expect(tables[table], table).toEqual([{ id: `${table}-other`, user_id: "other" }]);
    expect(did.log).toEqual(expect.arrayContaining(["card", "whatsapp", "app c1", "project t1", "memory", "files tensor-files", "files tensor-voice"]));
    expect(did.log).not.toContain("project t2");
    expect(tables.tensor_renewals.map((row) => row.auto_renew)).toEqual([false, true]);
    expect(tables.tool_connections.map((row) => row.status)).toEqual(["revoked", "active"]);
    expect(tables.tensor_cloud_tasks[0].title).toBeNull();
    expect(tables.tensor_cloud_tasks[1].title).toBe("Theirs");
    expect(tables.tensor_api_keys[0].revoked_at).toBeTruthy();
    expect(tables.basecode_billing_accounts).toHaveLength(1);
    expect(tables.ai_requests.slice(0, 150).every((row) => row.response_payload === null && row.ip_address === null && row.cost_usd === 1)).toBe(true);
    expect(tables.ai_requests[150].response_payload).toEqual({ content: "yo" });
  });

  it("goes on when another company does not answer, with renewing already off", async () => {
    const tables = filled();
    did.forgetCardFails = true;
    await eraseTensorData(database(tables), ME);
    expect(tables.tensor_renewals[0].auto_renew).toBe(false);
    expect(tables.tensor_chats).toHaveLength(1);
  });

  it("says so when a table could not be cleared, and passes over one that is not there", async () => {
    await expect(eraseTensorData(database(filled(), { tensor_chats: { message: "down" } }), ME)).rejects.toThrow();
    await expect(eraseTensorData(database(filled(), { tensor_orders: { code: "PGRST205", message: "none" } }), ME)).resolves.toBeUndefined();
  });

  it("never runs without a person", async () => {
    await expect(eraseTensorData(database(filled()), "")).rejects.toThrow();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const ran = vi.hoisted(() => ({ turn: vi.fn(), said: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/tensor-schedules", () => ({ runInProjectChat: ran.turn }));
vi.mock("@/lib/tensor-helper-call", () => ({ serverChatCall: async () => ({ content: "Your totals are ready." }) }));
vi.mock("@/lib/tensor-chats", () => ({ addPlainMessage: ran.said, updatePlainChat: async () => undefined }));
vi.mock("@/lib/tensor-cloud-tasks", () => ({ touchProject: async () => undefined }));
vi.mock("@/lib/tensor-models", () => ({ projectModelFor: async () => "maximo-atlas-1.5" }));

import { adoptLeftWork, chatsWorkedFrom } from "@/lib/tensor-project-work";

type Row = Record<string, unknown>;
/** As much of the database as this work asks of it. */
function database(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    let rows = tables[table] ?? [];
    let patch: Row | null = null;
    const keep = (test: (row: Row) => boolean) => ((rows = rows.filter(test)), query);
    const result = () => {
      if (patch) for (const row of rows) Object.assign(row, patch);
      return rows.map((row) => ({ ...row }));
    };
    const query: Record<string, unknown> = {
      eq: (key: string, value: unknown) => keep((row) => row[key] === value),
      is: (key: string, value: unknown) => keep((row) => (row[key] ?? null) === value),
      lt: (key: string, value: string) => keep((row) => typeof row[key] === "string" && (row[key] as string) < value),
      in: (key: string, values: unknown[]) => keep((row) => values.includes(row[key])),
      not: () => query, limit: () => query, order: () => query, select: () => query,
      maybeSingle: async () => ({ data: result()[0] ?? null, error: null }),
      then: (done: (value: unknown) => unknown) => Promise.resolve({ data: result(), error: null }).then(done),
      update: (change: Row) => ((patch = change), query),
    };
    return query;
  };
  return { from } as never;
}

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const job = (more: Row): Row => ({ id: "j1", bot_id: null, task_id: "t1", user_id: "u1", plain_chat_id: "c1", job: "Totals", status: "running", started_at: ago(8), heartbeat_at: ago(5), ...more });
const world = (row: Row) => ({
  tensor_bot_jobs: [row],
  tensor_cloud_chats: [{ archived_at: null, id: "pc1", task_id: "t1", thread_id: "thr_1" }],
  tensor_cloud_tasks: [{ host_task_id: null, id: "t1", kind: "project", project_name: "Ledger" }],
});

describe("work from a chat whose server went away", () => {
  beforeEach(() => {
    ran.turn.mockReset().mockResolvedValue({ ok: true, message: { id: null, content: "Done, 20,000 entries." } });
    ran.said.mockReset().mockResolvedValue({ id: "m1" });
  });

  it("is followed from its turn, not started again, and told in the chat once", async () => {
    const row = job({ thread_id: "thr_1", turn_id: "turn_1", turn_key: "key_1" });
    const admin = database(world(row));
    expect(await adoptLeftWork(admin)).toBe(1);
    expect(await adoptLeftWork(admin)).toBe(0);
    await vi.waitFor(() => expect(row.status).toBe("done"));
    expect(ran.turn).toHaveBeenCalledTimes(1);
    expect(ran.turn.mock.calls[0]![1].resume).toEqual({ startedAt: Date.parse(row.started_at as string), threadId: "thr_1", turnId: "turn_1", turnKey: "key_1" });
    expect(ran.said).toHaveBeenCalledTimes(1);
    expect(ran.said.mock.calls[0]![1]).toMatchObject({ chatId: "c1", content: "Your totals are ready." });
    expect(row.result_message_id).toBe("m1");
  });

  it("is started when its turn had not", async () => {
    const row = job({});
    expect(await adoptLeftWork(database(world(row)))).toBe(1);
    await vi.waitFor(() => expect(row.status).toBe("done"));
    expect(ran.turn.mock.calls[0]![1].resume).toBeUndefined();
  });

  it("is left alone while a server has it, and when it is from before this", async () => {
    expect(await adoptLeftWork(database(world(job({ heartbeat_at: ago(1) }))))).toBe(0);
    expect(await adoptLeftWork(database(world(job({ heartbeat_at: null }))))).toBe(0);
    expect(ran.turn).not.toHaveBeenCalled();
  });
});

describe("the chat a project was worked on from", () => {
  it("is the latest they still have, and only theirs", async () => {
    // As the database gives them: newest first.
    const from = (task: string, chat: string | null, more: Row = {}) => ({ bot_id: null, plain_chat_id: chat, task_id: task, user_id: "u1", ...more });
    const admin = database({
      tensor_bot_jobs: [from("t1", "gone"), from("t1", "archived"), from("t1", "c2"), from("t1", "c1"), from("t2", "c1"), from("t3", null), from("t4", "c9", { user_id: "u2" }), from("t5", "c1", { bot_id: "b1" })],
      tensor_chats: [{ archived_at: null, id: "c1", user_id: "u1" }, { archived_at: null, id: "c2", user_id: "u1" }, { archived_at: "2026-12-01", id: "archived", user_id: "u1" }],
    });
    expect(Object.fromEntries(await chatsWorkedFrom(admin, "u1"))).toEqual({ t1: "c2", t2: "c1" });
  });
});

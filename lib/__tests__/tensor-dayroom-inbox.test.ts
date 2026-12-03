import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/tensor-background-turn", () => ({
  queueBackgroundTurn: vi.fn(async (admin: { from: (table: string) => { insert: (row: unknown) => unknown } }, input: { prompt: string; taskId: string; userId: string; source: string }) => {
    const row = { created_at: new Date().toISOString(), id: `turn_${++turns}`, prompt: input.prompt, source: input.source, status: "queued", task_id: input.taskId, user_id: input.userId };
    admin.from("tensor_cloud_background_turns").insert(row);
    return row;
  }),
  runBackgroundTurn: vi.fn(),
}));
vi.mock("@/lib/tensor-helper-call", () => ({ serverChatCall: vi.fn(async () => null), serverHelperCall: vi.fn(async () => null) }));
vi.mock("@/lib/tensor-memory", () => ({
  memoryForElsewhere: vi.fn(async () => ""),
  rememberElsewhere: vi.fn(async () => undefined),
}));
let turns = 0;

import {
  matchProject,
  projectAsked,
  receiveDayroomEvent,
  roomPrompt,
  sayHowItWent,
  takeUpRoomMessages,
  threadKey,
  threadOf,
  verifyDayroomSignature,
  type DayroomVoice,
  type WaitingMessage,
} from "@/lib/tensor-dayroom-inbox";
import { readMe, readMessage, type DayroomInstallation } from "@/lib/tensor-dayroom";
import { serverHelperCall } from "@/lib/tensor-helper-call";

/** Just enough of Supabase's query builder, over tables kept in memory. */
type Row = Record<string, unknown>;
function fakeDb(seed: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = Object.fromEntries(Object.entries(seed).map(([name, rows]) => [name, rows.map((row) => ({ ...row }))]));
  const rows = (name: string) => (tables[name] ??= []);
  const query = (name: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    let action: { kind: "select" } | { kind: "update"; patch: Row } | { kind: "delete" } = { kind: "select" };
    let limit = Infinity;
    let order: { column: string; ascending: boolean } | null = null;
    const run = () => {
      let found = rows(name).filter((row) => filters.every((keep) => keep(row)));
      if (action.kind === "update") for (const row of found) Object.assign(row, (action as { patch: Row }).patch);
      if (action.kind === "delete") tables[name] = rows(name).filter((row) => !found.includes(row));
      if (order) {
        const { column, ascending } = order;
        found = [...found].sort((a, b) => String(a[column] ?? "").localeCompare(String(b[column] ?? "")) * (ascending ? 1 : -1));
      }
      return found.slice(0, limit).map((row) => ({ ...row }));
    };
    const builder: Record<string, unknown> = {
      select: () => builder,
      update: (patch: Row) => ((action = { kind: "update", patch }), builder),
      delete: () => ((action = { kind: "delete" }), builder),
      eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), builder),
      neq: (column: string, value: unknown) => (filters.push((row) => row[column] !== value), builder),
      is: (column: string, value: unknown) => (filters.push((row) => (row[column] ?? null) === value), builder),
      not: (column: string, _op: string, value: unknown) => (filters.push((row) => (row[column] ?? null) !== value), builder),
      in: (column: string, values: unknown[]) => (filters.push((row) => values.includes(row[column])), builder),
      gte: (column: string, value: string) => (filters.push((row) => String(row[column]) >= value), builder),
      lt: (column: string, value: string) => (filters.push((row) => String(row[column]) < value), builder),
      order: (column: string, options: { ascending?: boolean } = {}) => ((order = { column, ascending: options.ascending !== false }), builder),
      limit: (count: number) => ((limit = count), builder),
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      single: async () => ({ data: run()[0] ?? null, error: null }),
      then: (resolve: (value: { data: Row[]; error: null }) => unknown) => resolve({ data: run(), error: null }),
    };
    return builder;
  };
  const keys: Record<string, string[]> = {
    tensor_dayroom_messages: ["event_id"],
    tensor_dayroom_rooms: ["installation_id", "room_id"],
  };
  const admin = {
    from: (name: string) => ({
      ...(query(name) as object),
      insert: (row: Row) => {
        rows(name).push({ received_at: new Date().toISOString(), ...row });
        return Promise.resolve({ error: null });
      },
      upsert: (given: Row | Row[], options: { ignoreDuplicates?: boolean } = {}) => {
        for (const row of Array.isArray(given) ? given : [given]) {
          const key = keys[name] ?? ["id"];
          const existing = rows(name).find((one) => key.every((column) => one[column] === row[column]));
          if (existing) {
            if (!options.ignoreDuplicates) Object.assign(existing, row);
          } else rows(name).push({ received_at: new Date(Date.now() + rows(name).length).toISOString(), ...row });
        }
        return Promise.resolve({ error: null });
      },
    }),
  };
  return { admin: admin as never, tables };
}

const USER = "11111111-1111-4111-8111-111111111111";
const TASK = "22222222-2222-4222-8222-222222222222";
const OTHER_TASK = "33333333-3333-4333-8333-333333333333";

const installation: DayroomInstallation = {
  agent_id: "agent_tensor",
  created_at: new Date().toISOString(),
  installation_id: "inst_1",
  scope: "agent:read agent:write",
  sealed_token: null,
  sealed_webhook_secret: null,
  status: "active",
  user_id: USER,
  workspace_id: "ws_1",
  workspace_name: "Acme",
};

function event(id: string, text: string, extra: { threadRootId?: number | null; author?: Row; room?: string } = {}) {
  return {
    id,
    installation_id: "inst_1",
    message: {
      author: extra.author ?? { id: "person_ada", kind: "person", name: "Ada" },
      conversation_id: extra.room ?? "room_1",
      created: 1795000000,
      id: Number(id.replace(/\D/g, "")) || 1,
      source_protected: false,
      text,
      thread_root_id: extra.threadRootId ?? null,
    },
    type: "message.created",
    workspace_id: "ws_1",
  };
}

function fakeVoice(room: ReturnType<typeof readMessage>[] = []): DayroomVoice & { posts: Array<{ at: unknown; text: string; key: string }> } {
  const posts: Array<{ at: unknown; text: string; key: string }> = [];
  return {
    agentId: async () => "agent_tensor",
    post: async (at, text, key) => {
      posts.push({ at, key, text });
    },
    posts,
    read: async () => room.filter(Boolean) as never,
  };
}

const projects = [
  { id: TASK, project_name: "Acme site", status: "ready", title: null, updated_at: "2026-12-02", user_id: USER },
  { id: OTHER_TASK, project_name: "Bakery app", status: "ready", title: null, updated_at: "2026-12-01", user_id: USER },
];

beforeEach(() => {
  vi.mocked(serverHelperCall).mockReset().mockResolvedValue(null);
});

describe("verifyDayroomSignature", () => {
  const body = JSON.stringify({ id: "evt_1" });
  const t = String(Math.floor(Date.now() / 1000));
  const sign = (secret = "whsec") => `v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
  it("accepts Dayroom's signature and refuses anything else", () => {
    expect(verifyDayroomSignature("whsec", t, sign(), body)).toBe(true);
    expect(verifyDayroomSignature("whsec", t, sign("other"), body)).toBe(false);
    expect(verifyDayroomSignature("whsec", t, sign(), body + " ")).toBe(false);
    expect(verifyDayroomSignature("whsec", String(Number(t) - 600), sign(), body)).toBe(false);
    expect(verifyDayroomSignature("whsec", null, sign(), body)).toBe(false);
  });
});

describe("choosing a room's project", () => {
  it("reads what they asked for", () => {
    expect(projectAsked("@Tensor use Acme site")).toBe("Acme site");
    expect(projectAsked("@tensor, please work on the Bakery app project")).toBe("Bakery app");
    expect(projectAsked("@Tensor switch to \"Acme site\".")).toBe("Acme site");
    expect(projectAsked("@Tensor can you use a darker blue on the header")).toBe(null);
    expect(projectAsked("let's work on the Bakery app one")).toBe("Bakery app");
    expect(projectAsked("switch to Acme site please")).toBe("Acme site");
  });
  it("matches a name exactly or, failing that, only when one project fits", () => {
    const list = [{ id: "a", name: "Acme site" }, { id: "b", name: "Acme admin" }, { id: "c", name: "Bakery app" }];
    expect(matchProject(list, "acme site")?.id).toBe("a");
    expect(matchProject(list, "bakery")?.id).toBe("c");
    expect(matchProject(list, "acme")).toBe(null);
  });
});

/** Receives an event and, in a room with no project, waits for Tensor's answer there too. */
async function receive(...args: Parameters<typeof receiveDayroomEvent>) {
  const received = await receiveDayroomEvent(...args);
  if (!received.kept || !received.later) return received;
  const chosen = await received.later();
  return { kept: true, taskId: chosen };
}

describe("receiveDayroomEvent", () => {
  it("keeps an @Tensor message in a room with a project, and ignores the rest", async () => {
    const db = fakeDb({ tensor_cloud_tasks: projects, tensor_dayroom_rooms: [{ installation_id: "inst_1", room_id: "room_1", task_id: TASK }] });
    const voice = fakeVoice();
    expect(await receiveDayroomEvent(db.admin, event("evt_1", "@Tensor make the header blue"), installation, voice)).toEqual({ kept: true, taskId: TASK });
    expect(await receiveDayroomEvent(db.admin, event("evt_2", "lunch anyone?"), installation, voice)).toMatchObject({ kept: false });
    expect(await receiveDayroomEvent(db.admin, event("evt_3", "@Tensor hi", { author: { id: "bot", kind: "agent", name: "Bot" } }), installation, voice)).toMatchObject({ kept: false });
    expect(db.tables.tensor_dayroom_messages).toHaveLength(1);
    expect(db.tables.tensor_dayroom_messages[0]).toMatchObject({ author_name: "Ada", task_id: TASK, thread_root_id: "1" });
    // The same event again is the same message.
    await receiveDayroomEvent(db.admin, event("evt_1", "@Tensor make the header blue"), installation, voice);
    expect(db.tables.tensor_dayroom_messages).toHaveLength(1);
  });

  it("follows a thread Tensor is in without @Tensor, until someone else is named", async () => {
    const db = fakeDb({ tensor_cloud_tasks: projects, tensor_dayroom_rooms: [{ installation_id: "inst_1", room_id: "room_1", task_id: TASK }] });
    const voice = fakeVoice();
    await receiveDayroomEvent(db.admin, event("evt_7", "@Tensor make the header blue"), installation, voice);
    expect(await receiveDayroomEvent(db.admin, event("evt_8", "a bit darker", { threadRootId: 7 }), installation, voice)).toEqual({ kept: true, taskId: TASK });
    expect(await receiveDayroomEvent(db.admin, event("evt_9", "@Sam what do you think?", { threadRootId: 7 }), installation, voice)).toMatchObject({ kept: false });
    expect(await receiveDayroomEvent(db.admin, event("evt_10", "a bit darker", { threadRootId: 99 }), installation, voice)).toMatchObject({ kept: false });
  });

  it("asks which project when the account has several, and takes it up once one is chosen", async () => {
    const db = fakeDb({ tensor_cloud_tasks: projects });
    const voice = fakeVoice();
    expect(await receive(db.admin, event("evt_1", "@Tensor fix the footer"), installation, voice)).toEqual({ kept: true, taskId: null });
    expect(voice.posts[0].text).toMatch(/Which project/);
    expect(voice.posts[0].text).toMatch(/Acme site, Bakery app/);

    expect(await receiveDayroomEvent(db.admin, event("evt_2", "@Tensor use bakery"), installation, voice)).toEqual({ kept: true, taskId: OTHER_TASK });
    expect(voice.posts[1].text).toBe("Got it, Bakery app it is. I'll work on that in this room.");
    expect(db.tables.tensor_dayroom_rooms[0]).toMatchObject({ room_id: "room_1", task_id: OTHER_TASK });
    // What was asked before is waiting for that project now.
    expect(db.tables.tensor_dayroom_messages.find((row) => row.event_id === "evt_1")).toMatchObject({ handled: null, task_id: OTHER_TASK });
  });

  it("talks in a room with no project, and asks which project only for work, once", async () => {
    const db = fakeDb({ tensor_cloud_tasks: projects });
    const voice = fakeVoice();
    vi.mocked(serverHelperCall).mockResolvedValueOnce("TALK Hey Ada, good to be here.");
    expect(await receive(db.admin, event("evt_1", "@Tensor hi"), installation, voice)).toEqual({ kept: true, taskId: null });
    expect(voice.posts[0].text).toBe("Hey Ada, good to be here.");
    expect(db.tables.tensor_dayroom_messages[0]).toMatchObject({ handled: "talked" });

    vi.mocked(serverHelperCall).mockResolvedValueOnce("WORK");
    await receive(db.admin, event("evt_2", "@Tensor fix the footer"), installation, voice);
    expect(voice.posts[1].text).toMatch(/Which project/);
  });

  it("does not ask which project twice in a thread", async () => {
    const db = fakeDb({ tensor_cloud_tasks: projects });
    const asked = readMessage({ author: { id: "agent_tensor", kind: "agent", name: "Tensor" }, conversation_id: "room_1", created: 1795000000, id: 2, text: "Which project is this for? Acme site, Bakery app. Just tell me here.", thread_root_id: 1 });
    const voice = fakeVoice([asked]);
    vi.mocked(serverHelperCall).mockResolvedValueOnce("WORK");
    await receive(db.admin, event("evt_3", "@Tensor make it blue", { threadRootId: 1 }), installation, voice);
    expect(voice.posts).toHaveLength(0);
  });

  it("takes a bare project name as the answer when Tensor asked, without @Tensor", async () => {
    const db = fakeDb({ tensor_cloud_tasks: projects, tensor_dayroom_messages: [{ event_id: "evt_0", installation_id: "inst_1", room_id: "room_1", thread_root_id: "1", handled: "no-project" }] });
    const asked = readMessage({ author: { id: "agent_tensor", kind: "agent", name: "Tensor" }, conversation_id: "room_1", created: 1795000000, id: 2, text: "Which project is this for? Acme site, Bakery app. Just tell me here.", thread_root_id: 1 });
    const voice = fakeVoice([asked]);
    expect(await receiveDayroomEvent(db.admin, event("evt_4", "the bakery one", { threadRootId: 1 }), installation, voice)).toEqual({ kept: true, taskId: OTHER_TASK });
    expect(voice.posts[0].text).toMatch(/Bakery app it is/);
  });

  it("works on the account's only project without asking", async () => {
    const db = fakeDb({ tensor_cloud_tasks: [projects[0]] });
    const voice = fakeVoice();
    expect(await receiveDayroomEvent(db.admin, event("evt_1", "@Tensor fix the footer"), installation, voice)).toEqual({ kept: true, taskId: TASK });
    expect(voice.posts).toHaveLength(0);
    expect(db.tables.tensor_dayroom_rooms[0]).toMatchObject({ task_id: TASK });
  });
});

describe("taking messages up", () => {
  it("says a first line, runs one turn, and answers in the thread", async () => {
    const db = fakeDb({ tensor_cloud_tasks: projects, tensor_dayroom_rooms: [{ installation_id: "inst_1", room_id: "room_1", task_id: TASK }] });
    const voice = fakeVoice();
    vi.mocked(serverHelperCall).mockResolvedValue("WORK Making the header blue now.");
    await receiveDayroomEvent(db.admin, event("evt_5", "@Tensor make the header blue"), installation, voice);
    const run = vi.fn(async () => ({ error: null, reply: "Changed it.\nTHREAD room_1:5 | done | The header is blue now.", status: "completed" as const, threadId: "t", turnId: "u" }));
    const row = await takeUpRoomMessages(db.admin, {} as never, TASK, { quietMs: 0, run, voice });
    expect(row?.prompt).toMatch(/Thread room_1:5/);
    expect(run).toHaveBeenCalledTimes(1);
    expect(voice.posts.map((post) => post.text)).toEqual(["Making the header blue now. (Acme site)", "The header is blue now."]);
    expect(voice.posts[1].at).toEqual({ installationId: "inst_1", roomId: "room_1", rootId: "5" });
    expect(new Set(voice.posts.map((post) => post.key)).size).toBe(2);
  });

  it("leaves a thanks without a turn", async () => {
    const db = fakeDb({ tensor_cloud_tasks: projects, tensor_dayroom_rooms: [{ installation_id: "inst_1", room_id: "room_1", task_id: TASK }] });
    const voice = fakeVoice();
    await receiveDayroomEvent(db.admin, event("evt_5", "@Tensor thanks!"), installation, voice);
    const run = vi.fn();
    expect(await takeUpRoomMessages(db.admin, {} as never, TASK, { quietMs: 0, run, voice })).toBe(null);
    expect(run).not.toHaveBeenCalled();
    expect(db.tables.tensor_dayroom_messages[0]).toMatchObject({ handled: "nothing" });
  });
});

describe("what Tensor says", () => {
  const message: WaitingMessage = {
    author_name: "Ada",
    content: "@Tensor make the header blue",
    event_id: "evt_5",
    installation_id: "inst_1",
    message_id: "5",
    received_at: new Date().toISOString(),
    room_id: "room_1",
    task_id: TASK,
    thread_root_id: "5",
    user_id: USER,
  };

  it("names each thread so the closing lines can be matched", () => {
    expect(threadKey(message)).toBe("room_1:5");
    const prompt = roomPrompt([message], new Map(), { project: "Acme site" });
    expect(prompt).toMatch(/the project Acme site/);
    expect(prompt).toMatch(/Ada: "@Tensor make the header blue"/);
    expect(prompt).toMatch(/THREAD <thread> \|/);
  });

  it("stays quiet when Tensor said everything in the thread already", async () => {
    const voice = fakeVoice();
    await sayHowItWent(voice, "turn_x", [message], { error: null, reply: "THREAD room_1:5 | done | -", status: "completed", threadId: null, turnId: null });
    expect(voice.posts).toHaveLength(0);
    await sayHowItWent(voice, "turn_y", [message], { error: "boom", reply: null, status: "failed", threadId: null, turnId: null });
    expect(voice.posts[0].text).toMatch(/couldn't finish/);
  });

  it("reads a thread from the room, Tensor's own lines marked", () => {
    const room = [
      readMessage({ author: { id: "person_ada", kind: "person", name: "Ada" }, conversation_id: "room_1", id: 5, text: "make it blue" }),
      readMessage({ author: { id: "person_sam", kind: "person", name: "Sam" }, conversation_id: "room_1", id: 6, text: "other talk" }),
      readMessage({ author: { id: "agent_tensor", kind: "agent", name: "Tensor" }, conversation_id: "room_1", id: 7, text: "Done.", thread_root_id: 5 }),
    ].filter((one): one is NonNullable<typeof one> => Boolean(one));
    expect(threadOf(room, "5", "agent_tensor")).toEqual([
      { said: "make it blue", who: "Ada" },
      { said: "Done.", who: "Tensor (you)" },
    ]);
  });

  it("reads /me defensively", () => {
    expect(readMe({ agent: { id: "a1", name: "Tensor" }, rooms: [{ id: "r1", name: "general" }, "r2"], workspace: { name: "Acme" } })).toEqual({
      agentId: "a1",
      agentName: "Tensor",
      rooms: [{ id: "r1", name: "general" }, { id: "r2", name: null }],
      workspaceName: "Acme",
    });
  });
});

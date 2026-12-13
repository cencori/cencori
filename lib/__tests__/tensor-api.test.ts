import { describe, expect, it, vi } from "vitest";

import { apiKeyJson, createApiKey, normalizeWebhookUrl, resolveApiKey, revokeApiKey, updateApiKey, webhookSecretOf } from "@/lib/tensor-api-keys";
import { apiPrompt, queueApiTurn, turnJson, type ApiSession } from "@/lib/tensor-api";
import { API_RUNNING_MAX, makeRoomForApi, type TensorCloudTask } from "@/lib/tensor-cloud-tasks";
import type { BackgroundTurnRow } from "@/lib/tensor-background-turn";

type Row = Record<string, unknown>;

/** Enough of the admin client for these tables: eq/is/not/in filters, insert, update, count. */
function fakeDb(tables: Record<string, Row[]> = {}) {
  const from = (name: string) => {
    const rows = (tables[name] ??= []);
    const filters: Array<(row: Row) => boolean> = [];
    let patch: Row | null = null;
    let inserted: Row[] | null = null;
    const matching = () => rows.filter((row) => filters.every((keep) => keep(row)));
    const chain: Record<string, unknown> = {
      select: () => chain,
      eq: (key: string, value: unknown) => (filters.push((row) => row[key] === value), chain),
      neq: (key: string, value: unknown) => (filters.push((row) => row[key] !== value), chain),
      is: (key: string, value: unknown) => (filters.push((row) => (row[key] ?? null) === value), chain),
      not: (key: string, op: string, value: unknown) => (filters.push((row) => (op === "is" ? (row[key] ?? null) !== value : true)), chain),
      in: (key: string, values: unknown[]) => (filters.push((row) => values.includes(row[key])), chain),
      order: () => chain,
      limit: () => chain,
      insert: (row: Row | Row[]) => {
        inserted = (Array.isArray(row) ? row : [row]).map((one) => ({
          id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, "0")}`,
          created_at: new Date().toISOString(),
          revoked_at: null,
          last_used_at: null,
          ...one,
        }));
        rows.push(...inserted);
        return chain;
      },
      update: (values: Row) => ((patch = values), chain),
      maybeSingle: async () => ({ data: inserted?.[0] ?? matching()[0] ?? null, error: null }),
      single: async () => {
        if (patch) for (const row of matching()) Object.assign(row, patch);
        return { data: inserted?.[0] ?? matching()[0] ?? null, error: null };
      },
      then: (resolve: (value: unknown) => void) => {
        if (patch) {
          const hit = matching();
          for (const row of hit) Object.assign(row, patch);
          return resolve({ data: hit, error: null });
        }
        resolve({ data: matching(), error: null });
      },
    };
    return chain;
  };
  return { tables, client: { from } as never };
}

describe("Tensor API keys", () => {
  it("keeps only the hash, finds the account from the key, and stops at revoke", async () => {
    const db = fakeDb();
    const made = await createApiKey(db.client, "user_1", { name: " Site builder ", webhook_url: "https://partner.example/hooks/tensor" });
    expect(made.secret).toMatch(/^tak_[A-Za-z0-9_-]{32}$/);
    expect(made.webhookSecret).toMatch(/^whsec_/);
    const stored = db.tables.tensor_api_keys![0]!;
    expect(stored.key_hash).not.toContain(made.secret);
    expect(JSON.stringify(stored)).not.toContain(made.secret);
    expect(webhookSecretOf(made.row)).toBe(made.webhookSecret);
    expect(apiKeyJson(made.row)).toEqual(expect.objectContaining({ name: "Site builder", last4: made.secret.slice(-4), webhook_url: "https://partner.example/hooks/tensor" }));
    expect(apiKeyJson(made.row)).not.toHaveProperty("key_hash");

    expect((await resolveApiKey(db.client, `Bearer ${made.secret}`))?.user_id).toBe("user_1");
    expect(await resolveApiKey(db.client, `Bearer ${made.secret}x`)).toBeNull();
    expect(await resolveApiKey(db.client, "Bearer sk_live_nope")).toBeNull();

    expect(await revokeApiKey(db.client, "user_1", made.row.id)).toBe(true);
    expect(await resolveApiKey(db.client, `Bearer ${made.secret}`)).toBeNull();
  });

  it("gives a new webhook secret only when the webhook changes", async () => {
    const db = fakeDb();
    const made = await createApiKey(db.client, "user_1", { name: "One" });
    expect(made.webhookSecret).toBeNull();
    const same = await updateApiKey(db.client, "user_1", made.row.id, { name: "Two", webhook_url: null });
    expect(same.webhookSecret).toBeNull();
    const set = await updateApiKey(db.client, "user_1", made.row.id, { name: "Two", webhook_url: "https://a.example/h" });
    expect(set.webhookSecret).toMatch(/^whsec_/);
    const again = await updateApiKey(db.client, "user_1", made.row.id, { name: "Two", webhook_url: "https://a.example/h" });
    expect(again.webhookSecret).toBeNull();
  });

  it("refuses an eleventh key and webhooks that are not https", async () => {
    const db = fakeDb();
    for (let i = 0; i < 10; i++) await createApiKey(db.client, "user_1", { name: `k${i}` });
    await expect(createApiKey(db.client, "user_1", { name: "k10" })).rejects.toMatchObject({ code: "key_limit", status: 409 });
    expect(normalizeWebhookUrl("http://partner.example/h")).toBeUndefined();
    expect(normalizeWebhookUrl("https://user:pw@partner.example/h")).toBeUndefined();
    expect(normalizeWebhookUrl("")).toBeNull();
  });
});

describe("Tensor API turns", () => {
  const row = (patch: Partial<BackgroundTurnRow>): BackgroundTurnRow => ({
    id: "t1", task_id: "p1", user_id: "user_1", source: "api", status: "queued", prompt: "Make a bakery site",
    thread_id: null, turn_id: null, turn_key: null, reply: null, error: null, created_at: "2026-12-13T10:00:00Z",
    started_at: null, finished_at: null, ...patch,
  });

  it("reports a turn as queued, running, completed or failed", () => {
    expect(turnJson(row({ status: "busy" })).status).toBe("queued");
    expect(turnJson(row({ status: "busy", finished_at: "2026-12-13T22:00:00Z" })).status).toBe("failed");
    expect(turnJson(row({ status: "interrupted", finished_at: "x" }))).toMatchObject({ status: "failed", error: "The turn did not finish." });
    expect(turnJson(row({ status: "completed", reply: "Done", finished_at: "x" }))).toMatchObject({ status: "completed", reply: "Done", error: null, message: "Make a bakery site" });
  });

  it("takes one message at a time in a project, and says it came through the API", async () => {
    const db = fakeDb({ tensor_cloud_background_turns: [] });
    const session = { admin: db.client, key: { id: "k1" }, userId: "user_1" } as unknown as ApiSession;
    const task = { id: "p1", status: "stopped" } as TensorCloudTask;
    await expect(queueApiTurn(session, task, {})).rejects.toMatchObject({ code: "message_required" });
    const first = await queueApiTurn(session, task, { message: "Make a bakery site" });
    expect(first).toMatchObject({ source: "api", api_key_id: "k1", prompt: "Make a bakery site" });
    Object.assign(db.tables.tensor_cloud_background_turns![0]!, { status: "queued", finished_at: null });
    await expect(queueApiTurn(session, task, { message: "And a menu" })).rejects.toMatchObject({ code: "turn_in_progress", status: 409 });
    expect(apiPrompt("Make a bakery site")).toMatch(/Tensor API[\s\S]*Do not publish[\s\S]*Make a bakery site$/);
  });
});

describe("running API projects", () => {
  const project = (id: string, minutesAgo: number, midTurn = false): Row => ({
    id, user_id: "user_1", api_key_id: "k1", status: "ready", machine_id: `m_${id}`, created_at: "2026-12-01T00:00:00Z",
    last_connected_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    last_model_call_at: midTurn ? new Date().toISOString() : null, turn_ended_at: null,
  });

  it("puts the one used longest ago to sleep at the limit, never one mid-turn", async () => {
    const running = Array.from({ length: API_RUNNING_MAX }, (_, i) => project(`p${i}`, 10 + i, i === API_RUNNING_MAX - 1));
    const db = fakeDb({ tensor_cloud_tasks: running });
    const fly = { stop: vi.fn(async () => ({ ok: true as const, value: undefined })) };
    expect(await makeRoomForApi(db.client, fly as never, "user_1", "new")).toBe(true);
    // The oldest is mid-turn, so the next oldest goes.
    expect(fly.stop).toHaveBeenCalledTimes(1);
    expect(fly.stop).toHaveBeenCalledWith(`m_p${API_RUNNING_MAX - 2}`);
  });

  it("says no when every running one is mid-turn, and does nothing under the limit", async () => {
    const busy = fakeDb({ tensor_cloud_tasks: Array.from({ length: API_RUNNING_MAX }, (_, i) => project(`p${i}`, i, true)) });
    const fly = { stop: vi.fn() };
    expect(await makeRoomForApi(busy.client, fly as never, "user_1", "new")).toBe(false);
    const few = fakeDb({ tensor_cloud_tasks: [project("a", 1)] });
    expect(await makeRoomForApi(few.client, fly as never, "user_1", "new")).toBe(true);
    expect(fly.stop).not.toHaveBeenCalled();
  });
});

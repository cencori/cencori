import { beforeEach, describe, expect, it, vi } from "vitest";

const execute = vi.hoisted(() => vi.fn());
const remove = vi.hoisted(() => vi.fn(async (_admin: unknown, _userId: string, _id: string) => true));
vi.mock("@/lib/integrations/composio", async (original) => ({ ...(await original<typeof import("@/lib/integrations/composio")>()), executeOwnerTool: execute }));
vi.mock("@/lib/tensor-connectors", () => ({ removeTensorConnection: remove }));

import { accountOf, addressIn, repeated, settleDoubledConnections } from "./tensor-connection-doubles";

const row = (id: string, day: number, over: Record<string, unknown> = {}) => ({
  id, project_id: "p", connector_slug: "googlecalendar", status: "active", owner_type: "user", tenant_id: null, external_user_id: "u",
  created_at: `2026-12-${String(day).padStart(2, "0")}T00:00:00Z`, metadata: { managed: { toolkit: "googlecalendar", account_id: `ca_${id}` } }, ...over,
});

/** Just enough of the table: what is read, and what is written back. */
function table(rows: unknown[]) {
  const updates: unknown[] = [];
  const read: Record<string, unknown> = {};
  for (const step of ["select", "eq", "is", "neq", "order"]) read[step] = () => read;
  read.limit = async () => ({ data: rows, error: null });
  read.update = (patch: unknown) => {
    updates.push(patch);
    const written: Record<string, unknown> = {};
    written.eq = () => written;
    written.then = (done: (value: unknown) => unknown) => Promise.resolve({ error: null }).then(done);
    return written;
  };
  return { admin: { from: () => read } as never, updates };
}
const removed = () => remove.mock.calls.map((call) => call[2]);

describe("doubled connections", () => {
  beforeEach(() => {
    execute.mockReset();
    remove.mockClear();
  });

  it("keeps the newest of two sign-ins to the same account", async () => {
    execute.mockResolvedValue({ ok: true, data: { response_data: { id: "Me@Example.com" } } });
    const { admin, updates } = table([row("new", 27), row("old", 9)]);
    expect(await settleDoubledConnections(admin, "p", "u")).toBe(1);
    expect(removed()).toEqual(["old"]);
    expect(updates).toContainEqual({ metadata: expect.objectContaining({ account: expect.objectContaining({ label: "me@example.com" }) }) });
  });

  it("keeps two different accounts", async () => {
    execute.mockImplementation(async ({ accountId }: { accountId: string }) => ({ ok: true, data: { id: `${accountId}@example.com` } }));
    await settleDoubledConnections(table([row("a", 27), row("b", 9)]).admin, "p", "u");
    expect(removed()).toEqual([]);
  });

  it("removes nothing that works when the app cannot say whose it is", async () => {
    execute.mockRejectedValue(new Error("down"));
    await settleDoubledConnections(table([row("a", 27), row("b", 9)]).admin, "p", "u");
    expect(removed()).toEqual([]);
  });

  it("asks nothing when there is one of each", async () => {
    await settleDoubledConnections(table([row("a", 27), row("b", 9, { connector_slug: "gmail" })]).admin, "p", "u");
    expect(execute).not.toHaveBeenCalled();
  });

  it("removes one that ended once the app is connected again, and never one being signed in to", async () => {
    const chow = { connector_slug: "chowdeck", metadata: { remote: { url: "https://x" } } };
    await settleDoubledConnections(table([row("new", 23, chow), row("over", 15, { ...chow, status: "expired" }), row("going", 14, { ...chow, status: "pending" })]).admin, "p", "u");
    expect(removed()).toEqual(["over"]);
  });

  it("leaves their own servers alone, whatever they are called", async () => {
    const own = { metadata: { remote: { custom: { name: "Mine" } } }, connector_slug: "mine" };
    await settleDoubledConnections(table([row("a", 23, own), row("b", 15, { ...own, status: "expired" })]).admin, "p", "u");
    expect(removed()).toEqual([]);
  });

  it("keeps an ended one known to be another account's, or newer than the one that works", () => {
    expect(repeated([{ id: "a", status: "active", label: "a@x.co" }, { id: "b", status: "expired", label: "b@x.co" }])).toEqual([]);
    expect(repeated([{ id: "b", status: "expired", label: null }, { id: "a", status: "active", label: null }])).toEqual([]);
  });

  it("reads the account's address, and only an address", () => {
    expect(addressIn({ data: [{ mailboxId: 1, primaryEmailAddress: "me@zoho.com" }] })).toBe("me@zoho.com");
    expect(addressIn({ id: "12345", name: "Me" })).toBeNull();
    expect(accountOf({ x_account: { username: "bola" } })).toBe("@bola");
    expect(accountOf({})).toBeNull();
  });
});

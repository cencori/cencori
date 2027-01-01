import { beforeEach, describe, expect, it, vi } from "vitest";

const start = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tensor-connectors", () => ({
  RENEWABLE: ["pending", "expired", "error"],
  TensorConnectorError: class extends Error {},
  startTensorConnection: start,
  tensorConnectorHome: async () => ({ projectId: "p", organizationId: "o" }),
}));
const db = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/supabaseAdmin", () => ({ createAdminClient: () => admin }));

import { asksZohoRegion, connectLink, openConnectLink, readConnectLink } from "./tensor-connect-links";
import { GET } from "@/app/api/tensor/connectors/open/[link]/route";
import { NextRequest } from "next/server";

/** The two tables, as far as they are used here. */
const admin = {
  from(table: string) {
    let rows = table === "connectors" ? [{ id: "app", slug: "linkedin", status: "active" }, { id: "app2", slug: "zoho_mail", status: "active" }] as Array<Record<string, unknown>> : db.rows;
    let patch: Record<string, unknown> | null = null;
    const done = () => {
      if (patch) for (const row of rows) Object.assign(row, patch);
      return { data: rows, error: null };
    };
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (key: string, value: unknown) => { rows = rows.filter((row) => row[key] === value); return q; },
      is: () => q,
      in: (key: string, values: unknown[]) => { rows = rows.filter((row) => values.includes(row[key])); return q; },
      order: () => q,
      limit: () => q,
      update: (next: Record<string, unknown>) => { patch = next; return q; },
      insert: (row: Record<string, unknown>) => { const made = { ...row, id: `00000000-0000-4000-8000-00000000000${db.rows.length}` }; db.rows.push(made); rows = [made]; return q; },
      single: async () => ({ data: rows[0] ?? null, error: null }),
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (ok: (value: unknown) => unknown) => Promise.resolve(done()).then(ok),
    };
    return q;
  },
} as never;
const tail = (url: string) => url.split("/").pop()!;
const press = (link: string, query = "") => GET(new NextRequest(`https://cencori.com/api/tensor/connectors/open/${link}${query}`), { params: Promise.resolve({ link }) });
const BACK = "https://tensorade.app/connected/chat";

describe("a Connect button's link", () => {
  beforeEach(() => {
    db.rows.length = 0;
    let times = 0;
    start.mockReset().mockImplementation(async (_admin, _user, _slug, returnUrl) => {
      const row = db.rows[0]!;
      // As the real one does: the connection is written anew.
      Object.assign(row, { status: "pending", metadata: { managed: { toolkit: "x", account_id: "ca", return_url: returnUrl } } });
      return { connectionId: row.id, authorizeUrl: `https://connect.example/${++times}`, status: "pending" };
    });
  });

  it("starts nothing until it is pressed, then a new sign-in each time", async () => {
    const { url } = await connectLink(admin, "u", "linkedin", BACK);
    expect(start).not.toHaveBeenCalled();
    expect((await press(tail(url))).headers.get("location")).toBe("https://connect.example/1");
    expect((await press(tail(url))).headers.get("location")).toBe("https://connect.example/2");
    expect(start).toHaveBeenLastCalledWith(expect.anything(), "u", "linkedin", BACK);
  });

  it("uses the entry there is rather than adding one, and leaves it as it stands", async () => {
    db.rows.push({ id: "00000000-0000-4000-8000-00000000000a", project_id: "p", owner_type: "user", external_user_id: "u", connector_slug: "linkedin", status: "expired", metadata: { managed: { toolkit: "linkedin" } } });
    await connectLink(admin, "u", "linkedin", BACK);
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]).toMatchObject({ status: "expired", metadata: { managed: { toolkit: "linkedin" }, open: { return_url: BACK } } });
  });

  it("goes back when it is connected already, and never signs in over it", async () => {
    const { url } = await connectLink(admin, "u", "linkedin", BACK);
    db.rows[0]!.status = "active";
    expect((await press(tail(url))).headers.get("location")).toBe(`${BACK}?status=connected`);
    expect(start).not.toHaveBeenCalled();
  });

  it("is over once removed, after a month, or when it is not ours", async () => {
    const { url } = await connectLink(admin, "u", "linkedin", BACK);
    expect(await openConnectLink(admin, tail(url), false, Date.now() + 31 * 86_400_000)).toEqual({ kind: "over" });
    db.rows[0]!.status = "revoked";
    expect((await press(tail(url))).status).toBe(410);
    const id = tail(url).split(".")[0]!;
    for (const bad of [id, `${id}.`, `${id}.${"a".repeat(24)}`, `${tail(url)}.x`, "no"]) expect(readConnectLink(bad)).toBeNull();
    expect(start).not.toHaveBeenCalled();
  });

  it("says what to put in Zoho's form before it opens", async () => {
    const { url } = await connectLink(admin, "u", "zoho_mail", BACK);
    const told = await press(tail(url));
    expect(told.status).toBe(200);
    expect(await told.text()).toContain("Leave it as <b>com</b>");
    expect(start).not.toHaveBeenCalled();
    expect((await press(tail(url), "?go=1")).headers.get("location")).toBe("https://connect.example/1");
    expect(asksZohoRegion("zoho")).toBe(true);
    expect(asksZohoRegion("zoho_calendar")).toBe(false);
  });

  it("says so when the app does not answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { url } = await connectLink(admin, "u", "linkedin", BACK);
    start.mockRejectedValue(new Error("down"));
    expect((await press(tail(url))).status).toBe(502);
  });
});

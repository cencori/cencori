import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const emails: Record<string, string> = {};
vi.mock("@/lib/auth/admin-users", () => ({
  adminUsers: {
    getUserById: vi.fn(async (id: string) => ({ data: { user: { email: emails[id] ?? null, id, user_metadata: {} } }, error: null })),
  },
}));
vi.mock("@/lib/tensor-profile", () => ({
  profileJson: (_row: unknown, user: { email: string | null }) => ({ avatarUrl: null, email: user.email, firstName: null, lastName: null }),
  readProfileRow: vi.fn(async () => null),
}));

import {
  acceptInvite,
  createInvite,
  listMembers,
  projectRole,
  removeMember,
  seatsTaken,
  sharedWith,
  TeamError,
} from "@/lib/tensor-teams";

const OWNER = "11111111-1111-4111-8111-111111111111";
const ADMIN = "22222222-2222-4222-8222-222222222222";
const MEMBER = "33333333-3333-4333-8333-333333333333";
const STRANGER = "44444444-4444-4444-8444-444444444444";
const BAKERY = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", user_id: OWNER };
const STUDIO = { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", user_id: OWNER };
const tasks = () => [
  { ...BAKERY, project_name: "Bakery", status: "ready" },
  { ...STUDIO, project_name: "Studio", status: "stopped" },
];

type Row = Record<string, unknown>;

/** Just enough of the database for the team rules: rows by table, and the filters they use. */
function database(seed: Record<string, Row[]>) {
  const tables: Record<string, Row[]> = { tensor_cloud_tasks: [], tensor_project_invites: [], tensor_project_members: [], ...seed };
  const query = (table: string) => {
    let rows = () => tables[table];
    const filters: Array<(row: Row) => boolean> = [];
    let counting = false;
    const chain: Record<string, unknown> = {};
    const match = () => rows().filter((row) => filters.every((filter) => filter(row)));
    Object.assign(chain, {
      eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), chain),
      neq: (column: string, value: unknown) => (filters.push((row) => row[column] !== value), chain),
      gt: (column: string, value: string) => (filters.push((row) => String(row[column]) > value), chain),
      in: (column: string, values: unknown[]) => (filters.push((row) => values.includes(row[column])), chain),
      is: (column: string, value: unknown) => (filters.push((row) => (row[column] ?? null) === value), chain),
      maybeSingle: async () => ({ data: match()[0] ?? null, error: null }),
      order: () => chain,
      select: (_columns?: string, options?: { count?: string; head?: boolean }) => {
        counting = Boolean(options?.head);
        return chain;
      },
      single: async () => ({ data: match()[0] ?? null, error: null }),
      then: (resolve: (value: unknown) => void) =>
        resolve(counting ? { count: match().length, error: null } : { data: match(), error: null }),
    });
    return {
      delete: () => {
        rows = () => tables[table];
        const done = { ...chain, then: (resolve: (value: unknown) => void) => {
          const keep = tables[table].filter((row) => !filters.every((filter) => filter(row)));
          tables[table] = keep;
          resolve({ error: null });
        } };
        Object.assign(chain, { then: done.then });
        return chain;
      },
      insert: (row: Row) => {
        const made = { created_at: new Date().toISOString(), id: `invite-${tables[table].length + 1}`, ...row };
        tables[table].push(made);
        rows = () => [made];
        return chain;
      },
      select: (columns?: string, options?: { count?: string; head?: boolean }) => (chain.select as (c?: string, o?: object) => unknown)(columns, options),
      update: (patch: Row) => {
        Object.assign(chain, {
          then: (resolve: (value: unknown) => void) => {
            for (const row of match()) Object.assign(row, patch);
            resolve({ error: null });
          },
          select: async () => {
            const hit = match();
            for (const row of hit) Object.assign(row, patch);
            return { data: hit, error: null };
          },
        });
        return chain;
      },
      upsert: async (row: Row) => {
        tables[table].push(row);
        return { error: null };
      },
    };
  };
  return { admin: { from: query } as never, tables };
}

const future = new Date(Date.now() + 86_400_000).toISOString();
const plan = (user: string, code: string) => ({ entitlement_ends_at: future, plan_code: code, status: "active", user_id: user });

describe("Sharing Tensor projects", () => {
  beforeEach(() => {
    Object.assign(emails, { [ADMIN]: "admin@example.com", [MEMBER]: "member@example.com", [OWNER]: "owner@example.com", [STRANGER]: "stranger@example.com" });
  });

  it("shares on Max and Ultra only, counting each person once across the owner's projects and pending invitations as taken", async () => {
    const pro = database({ basecode_billing_accounts: [plan(OWNER, "pro")], tensor_cloud_tasks: tasks() });
    await expect(createInvite(pro.admin, { actorRole: "owner", email: "a@x.com", invitedBy: OWNER, role: "member", task: BAKERY })).rejects.toMatchObject({ status: 402 });

    const max = database({
      basecode_billing_accounts: [plan(OWNER, "max")],
      tensor_cloud_tasks: tasks(),
      tensor_project_members: [{ role: "member", task_id: BAKERY.id, user_id: MEMBER }],
    });
    for (const name of ["a", "b", "c", "d"]) {
      await createInvite(max.admin, { actorRole: "owner", email: `${name}@x.com`, invitedBy: OWNER, role: "member", task: BAKERY });
    }
    expect((await seatsTaken(max.admin, OWNER)).taken).toBe(5);
    await expect(createInvite(max.admin, { actorRole: "owner", email: "f@x.com", invitedBy: OWNER, role: "member", task: BAKERY })).rejects.toMatchObject({ status: 409 });
    // Someone already counted takes no new seat on another project, invited or already in.
    await createInvite(max.admin, { actorRole: "owner", email: "a@x.com", invitedBy: OWNER, role: "member", task: STUDIO });
    await createInvite(max.admin, { actorRole: "owner", email: "member@example.com", invitedBy: OWNER, role: "member", task: STUDIO });
    expect((await seatsTaken(max.admin, OWNER)).taken).toBe(5);
    // Only a hash of the link is kept.
    expect(max.tables.tensor_project_invites.every((row) => typeof row.token_sha256 === "string" && !("token" in row))).toBe(true);
  });

  it("lets admins invite members but not admins, and refuses someone invited twice", async () => {
    const { admin } = database({ basecode_billing_accounts: [plan(OWNER, "ultra")], tensor_cloud_tasks: tasks() });
    await expect(createInvite(admin, { actorRole: "admin", email: "a@x.com", invitedBy: ADMIN, role: "admin", task: BAKERY })).rejects.toMatchObject({ status: 403 });
    await createInvite(admin, { actorRole: "admin", email: "a@x.com", invitedBy: ADMIN, role: "member", task: BAKERY });
    await expect(createInvite(admin, { actorRole: "owner", email: "A@x.com", invitedBy: OWNER, role: "member", task: BAKERY })).rejects.toMatchObject({ status: 409 });
    await expect(createInvite(admin, { actorRole: "member", email: "b@x.com", invitedBy: MEMBER, role: "member", task: BAKERY })).rejects.toBeInstanceOf(TeamError);
  });

  it("lets only the invited address in, once, while the link lasts, and into that project only", async () => {
    const { admin, tables } = database({ basecode_billing_accounts: [plan(OWNER, "max")], tensor_cloud_tasks: tasks() });
    const { token } = await createInvite(admin, { actorRole: "owner", email: "member@example.com", invitedBy: OWNER, role: "member", task: BAKERY });
    await expect(acceptInvite(admin, token, { email: "stranger@example.com", id: STRANGER })).rejects.toMatchObject({ status: 403 });
    await expect(acceptInvite(admin, token, { email: "MEMBER@example.com", id: MEMBER })).resolves.toEqual({ role: "member", taskId: BAKERY.id });
    expect(tables.tensor_project_members).toHaveLength(1);
    await expect(acceptInvite(admin, token, { email: "member@example.com", id: MEMBER })).rejects.toMatchObject({ status: 409 });
    expect(await projectRole(admin, BAKERY, MEMBER)).toBe("member");
    expect(await projectRole(admin, STUDIO, MEMBER)).toBeNull();

    const old = await createInvite(admin, { actorRole: "owner", email: "late@example.com", invitedBy: OWNER, role: "member", task: BAKERY });
    tables.tensor_project_invites.at(-1)!.expires_at = new Date(Date.now() - 1000).toISOString();
    await expect(acceptInvite(admin, old.token, { email: "late@example.com", id: STRANGER })).rejects.toMatchObject({ status: 410 });
  });

  it("closes shared projects while their owner is below Max, and opens them again after", async () => {
    const { admin, tables } = database({
      basecode_billing_accounts: [plan(OWNER, "max")],
      tensor_cloud_tasks: tasks(),
      tensor_project_members: [{ role: "member", task_id: BAKERY.id, user_id: MEMBER }],
    });
    expect(await projectRole(admin, BAKERY, MEMBER)).toBe("member");
    expect((await sharedWith(admin, MEMBER)).map((one) => one.taskId)).toEqual([BAKERY.id]);
    tables.basecode_billing_accounts[0].plan_code = "pro";
    expect(await projectRole(admin, BAKERY, MEMBER)).toBeNull();
    expect(await sharedWith(admin, MEMBER)).toEqual([]);
    // The owner always has their own.
    expect(await projectRole(admin, BAKERY, OWNER)).toBe("owner");
  });

  it("lets the owner remove anyone, admins only members, and anyone leave; never the owner", async () => {
    const { admin, tables } = database({
      basecode_billing_accounts: [plan(OWNER, "ultra")],
      tensor_cloud_tasks: tasks(),
      tensor_project_members: [
        { role: "admin", task_id: BAKERY.id, user_id: ADMIN },
        { role: "member", task_id: BAKERY.id, user_id: MEMBER },
        { role: "member", task_id: BAKERY.id, user_id: STRANGER },
      ],
    });
    await expect(removeMember(admin, BAKERY, { id: MEMBER, role: "member" }, STRANGER)).rejects.toMatchObject({ status: 403 });
    await expect(removeMember(admin, BAKERY, { id: ADMIN, role: "admin" }, OWNER)).rejects.toMatchObject({ status: 400 });
    await removeMember(admin, BAKERY, { id: ADMIN, role: "admin" }, STRANGER);
    await removeMember(admin, BAKERY, { id: MEMBER, role: "member" }, MEMBER);
    expect(tables.tensor_project_members.map((row) => row.user_id)).toEqual([ADMIN]);
    expect((await listMembers(admin, BAKERY)).map((one) => [one.email, one.role])).toEqual([
      ["owner@example.com", "owner"],
      ["admin@example.com", "admin"],
    ]);
  });
});

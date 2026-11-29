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
  removeMember,
  roleIn,
  teamsOf,
  TeamError,
} from "@/lib/tensor-teams";

const OWNER = "11111111-1111-4111-8111-111111111111";
const ADMIN = "22222222-2222-4222-8222-222222222222";
const MEMBER = "33333333-3333-4333-8333-333333333333";
const STRANGER = "44444444-4444-4444-8444-444444444444";

type Row = Record<string, unknown>;

/** Just enough of the database for the team rules: rows by table, and the filters they use. */
function database(seed: Record<string, Row[]>) {
  const tables: Record<string, Row[]> = { tensor_team_invites: [], tensor_team_members: [], tensor_teams: [], ...seed };
  const query = (table: string) => {
    let rows = () => tables[table];
    const filters: Array<(row: Row) => boolean> = [];
    let counting = false;
    const chain: Record<string, unknown> = {};
    const match = () => rows().filter((row) => filters.every((filter) => filter(row)));
    Object.assign(chain, {
      eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), chain),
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

describe("Teams on Tensor", () => {
  beforeEach(() => {
    Object.assign(emails, { [ADMIN]: "admin@example.com", [MEMBER]: "member@example.com", [OWNER]: "owner@example.com", [STRANGER]: "stranger@example.com" });
  });

  it("gives teams to Max and Ultra only, with their seats, and counts pending invitations as taken", async () => {
    const pro = database({ basecode_billing_accounts: [plan(OWNER, "pro")] });
    await expect(createInvite(pro.admin, { actorRole: "owner", email: "a@x.com", invitedBy: OWNER, role: "member", teamId: OWNER })).rejects.toMatchObject({ status: 402 });

    const max = database({ basecode_billing_accounts: [plan(OWNER, "max")] });
    for (const name of ["a", "b", "c", "d", "e"]) {
      await createInvite(max.admin, { actorRole: "owner", email: `${name}@x.com`, invitedBy: OWNER, role: "member", teamId: OWNER });
    }
    await expect(createInvite(max.admin, { actorRole: "owner", email: "f@x.com", invitedBy: OWNER, role: "member", teamId: OWNER })).rejects.toMatchObject({ status: 409 });
    // Only a hash of the link is kept.
    expect(max.tables.tensor_team_invites.every((row) => typeof row.token_sha256 === "string" && !("token" in row))).toBe(true);
  });

  it("lets admins invite members but not admins, and refuses someone invited twice", async () => {
    const { admin } = database({ basecode_billing_accounts: [plan(OWNER, "ultra")] });
    await expect(createInvite(admin, { actorRole: "admin", email: "a@x.com", invitedBy: ADMIN, role: "admin", teamId: OWNER })).rejects.toMatchObject({ status: 403 });
    await createInvite(admin, { actorRole: "admin", email: "a@x.com", invitedBy: ADMIN, role: "member", teamId: OWNER });
    await expect(createInvite(admin, { actorRole: "owner", email: "A@x.com", invitedBy: OWNER, role: "member", teamId: OWNER })).rejects.toMatchObject({ status: 409 });
    await expect(createInvite(admin, { actorRole: "member", email: "b@x.com", invitedBy: MEMBER, role: "member", teamId: OWNER })).rejects.toBeInstanceOf(TeamError);
  });

  it("lets only the invited address in, once, while the link lasts", async () => {
    const { admin, tables } = database({ basecode_billing_accounts: [plan(OWNER, "max")] });
    const { token } = await createInvite(admin, { actorRole: "owner", email: "member@example.com", invitedBy: OWNER, role: "member", teamId: OWNER });
    await expect(acceptInvite(admin, token, { email: "stranger@example.com", id: STRANGER })).rejects.toMatchObject({ status: 403 });
    await expect(acceptInvite(admin, token, { email: "MEMBER@example.com", id: MEMBER })).resolves.toEqual({ role: "member", teamId: OWNER });
    expect(tables.tensor_team_members).toHaveLength(1);
    await expect(acceptInvite(admin, token, { email: "member@example.com", id: MEMBER })).rejects.toMatchObject({ status: 409 });

    const old = await createInvite(admin, { actorRole: "owner", email: "late@example.com", invitedBy: OWNER, role: "member", teamId: OWNER });
    tables.tensor_team_invites.at(-1)!.expires_at = new Date(Date.now() - 1000).toISOString();
    await expect(acceptInvite(admin, old.token, { email: "late@example.com", id: STRANGER })).rejects.toMatchObject({ status: 410 });
  });

  it("closes a team to its members while its owner is below Max, and opens it again after", async () => {
    const { admin, tables } = database({
      basecode_billing_accounts: [plan(OWNER, "max")],
      tensor_team_members: [{ role: "member", team_id: OWNER, user_id: MEMBER }],
    });
    expect(await roleIn(admin, OWNER, MEMBER)).toBe("member");
    expect((await teamsOf(admin, MEMBER)).map((team) => team.teamId)).toEqual([MEMBER, OWNER]);
    tables.basecode_billing_accounts[0].plan_code = "pro";
    expect(await roleIn(admin, OWNER, MEMBER)).toBeNull();
    expect((await teamsOf(admin, MEMBER)).map((team) => team.teamId)).toEqual([MEMBER]);
    // The owner is always in their own team.
    expect(await roleIn(admin, OWNER, OWNER)).toBe("owner");
  });

  it("lets the owner remove anyone, admins only members, and anyone leave; never the owner", async () => {
    const { admin, tables } = database({
      basecode_billing_accounts: [plan(OWNER, "ultra")],
      tensor_team_members: [
        { role: "admin", team_id: OWNER, user_id: ADMIN },
        { role: "member", team_id: OWNER, user_id: MEMBER },
        { role: "member", team_id: OWNER, user_id: STRANGER },
      ],
    });
    await expect(removeMember(admin, OWNER, { id: MEMBER, role: "member" }, STRANGER)).rejects.toMatchObject({ status: 403 });
    await expect(removeMember(admin, OWNER, { id: ADMIN, role: "admin" }, OWNER)).rejects.toMatchObject({ status: 400 });
    await removeMember(admin, OWNER, { id: ADMIN, role: "admin" }, STRANGER);
    await removeMember(admin, OWNER, { id: MEMBER, role: "member" }, MEMBER);
    expect(tables.tensor_team_members.map((row) => row.user_id)).toEqual([ADMIN]);
    expect((await listMembers(admin, OWNER)).map((person) => [person.email, person.role])).toEqual([
      ["owner@example.com", "owner"],
      ["admin@example.com", "admin"],
    ]);
  });
});

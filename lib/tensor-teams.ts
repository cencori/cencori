import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { adminUsers } from "@/lib/auth/admin-users";
import type { createAdminClient } from "@/lib/supabaseAdmin";
import { effectiveTensorPlan, type TensorPlanCode } from "@/lib/tensor-billing";
import { profileJson, readProfileRow } from "@/lib/tensor-profile";

/**
 * Teams on Tensor (database/brimble/3800_tensor_teams.sql).
 *
 * A team is an account and the people it has let in. The account (the team's owner) owns the
 * team's projects and pays for everything done in them, as it does for its own: so a project's
 * machine, its billing, its published app and its connected services all stay the owner's, and a
 * member's work runs through them. A team's id is its owner's user id.
 *
 * Teams come with the Max and Ultra plans. A member sees the team's projects and their own chats
 * in them. Owners and admins manage the team and a project's settings and services; members
 * build: chat, preview, publish, variables.
 */

type Admin = ReturnType<typeof createAdminClient>;

export type TeamRole = "owner" | "admin" | "member";

const TEAMS = "tensor_teams";
const MEMBERS = "tensor_team_members";
const INVITES = "tensor_team_invites";

/** How many people a team may let in, besides its owner, by the owner's plan. */
export const TEAM_SEATS: Partial<Record<TensorPlanCode, number>> = { max: 5, ultra: 20 };

/** How long an invitation's link works. */
const INVITE_DAYS = 7;

export class TeamError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The plans of these accounts, as they stand now (a plan that has lapsed is the trial). */
async function plansOf(admin: Admin, userIds: string[]): Promise<Map<string, TensorPlanCode>> {
  const plans = new Map<string, TensorPlanCode>();
  if (userIds.length === 0) return plans;
  const { data, error } = await admin
    .from("basecode_billing_accounts")
    .select("user_id, plan_code, status, entitlement_ends_at")
    .in("user_id", userIds);
  if (error) throw error;
  for (const row of (data ?? []) as Array<{ user_id: string; plan_code: TensorPlanCode; status: string; entitlement_ends_at: string | null }>) {
    plans.set(row.user_id, effectiveTensorPlan(row as never));
  }
  return plans;
}

/** How many people this owner's plan lets into a team; zero when it has no teams. */
export async function teamSeats(admin: Admin, ownerId: string): Promise<{ plan: TensorPlanCode; seats: number }> {
  const plan = (await plansOf(admin, [ownerId])).get(ownerId) ?? "free";
  return { plan, seats: TEAM_SEATS[plan] ?? 0 };
}

/**
 * The teams this person may work in: their own, and every team they belong to whose owner's plan
 * still has teams. A team whose owner has dropped below Max is closed to its members until the
 * owner is back on it; nothing is deleted.
 */
export async function teamsOf(admin: Admin, userId: string): Promise<Array<{ teamId: string; role: TeamRole }>> {
  const { data, error } = await admin.from(MEMBERS).select("team_id, role").eq("user_id", userId);
  if (error) throw error;
  const memberships = (data ?? []) as Array<{ team_id: string; role: "admin" | "member" }>;
  const plans = await plansOf(admin, memberships.map((one) => one.team_id));
  const open = memberships.filter((one) => (TEAM_SEATS[plans.get(one.team_id) ?? "free"] ?? 0) > 0);
  return [{ role: "owner", teamId: userId }, ...open.map((one) => ({ role: one.role, teamId: one.team_id }))];
}

/** The accounts whose projects this person may open: their own, and their open teams'. */
export async function projectOwnersFor(admin: Admin, userId: string): Promise<string[]> {
  return (await teamsOf(admin, userId)).map((team) => team.teamId);
}

/** This person's role in a team, or null when they are not in it (or it is closed to them). */
export async function roleIn(admin: Admin, teamId: string, userId: string): Promise<TeamRole | null> {
  if (teamId === userId) return "owner";
  return (await teamsOf(admin, userId)).find((team) => team.teamId === teamId)?.role ?? null;
}

/** Whether a role may manage a team and its projects' settings and services. */
export const canManage = (role: TeamRole | null) => role === "owner" || role === "admin";

/* ---------------------------------------------------------------------------
   Who people are
   --------------------------------------------------------------------------- */

export type TeamPerson = { id: string; email: string | null; name: string; avatarUrl: string | null };

async function person(admin: Admin, userId: string): Promise<TeamPerson> {
  const [{ data }, row] = await Promise.all([adminUsers.getUserById(userId), readProfileRow(admin, userId).catch(() => null)]);
  const user = data.user;
  const profile = user ? profileJson(row, user) : null;
  const name = [profile?.firstName, profile?.lastName].filter(Boolean).join(" ") || user?.email?.split("@")[0] || "Someone";
  return {
    avatarUrl: profile?.avatarUrl && profile.avatarUrl.startsWith("https://") ? profile.avatarUrl : null,
    email: user?.email ?? null,
    id: userId,
    name,
  };
}

export async function teamName(admin: Admin, teamId: string): Promise<string> {
  const { data } = await admin.from(TEAMS).select("name").eq("id", teamId).maybeSingle();
  const named = (data as { name?: string | null } | null)?.name?.trim();
  if (named) return named;
  return `${(await person(admin, teamId)).name}'s team`;
}

export async function renameTeam(admin: Admin, teamId: string, name: string): Promise<string> {
  const clean = name.replace(/\s+/g, " ").trim().slice(0, 60);
  if (!clean) throw new TeamError(400, "Give the team a name.");
  const { error } = await admin.from(TEAMS).upsert({ id: teamId, name: clean, updated_at: new Date().toISOString() }, { onConflict: "id" });
  if (error) throw error;
  return clean;
}

/* ---------------------------------------------------------------------------
   Members
   --------------------------------------------------------------------------- */

export type TeamMember = TeamPerson & { role: TeamRole; joinedAt: string | null };

/** The team's people, owner first. */
export async function listMembers(admin: Admin, teamId: string): Promise<TeamMember[]> {
  const { data, error } = await admin.from(MEMBERS).select("user_id, role, joined_at").eq("team_id", teamId).order("joined_at");
  if (error) throw error;
  const rows = (data ?? []) as Array<{ user_id: string; role: "admin" | "member"; joined_at: string }>;
  const owner = { ...(await person(admin, teamId)), joinedAt: null, role: "owner" as const };
  const members = await Promise.all(rows.map(async (row) => ({ ...(await person(admin, row.user_id)), joinedAt: row.joined_at, role: row.role })));
  return [owner, ...members];
}

async function memberCount(admin: Admin, teamId: string): Promise<number> {
  const { count, error } = await admin.from(MEMBERS).select("user_id", { count: "exact", head: true }).eq("team_id", teamId);
  if (error) throw error;
  return count ?? 0;
}

async function pendingInviteCount(admin: Admin, teamId: string): Promise<number> {
  const { count, error } = await admin
    .from(INVITES)
    .select("id", { count: "exact", head: true })
    .eq("team_id", teamId)
    .is("accepted_at", null)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString());
  if (error) throw error;
  return count ?? 0;
}

/** Changes a member's role. Only the owner may, and the owner's own role never changes. */
export async function setRole(admin: Admin, teamId: string, actorRole: TeamRole, userId: string, role: "admin" | "member") {
  if (actorRole !== "owner") throw new TeamError(403, "Only the team's owner can change roles.");
  const { data, error } = await admin.from(MEMBERS).update({ role }).eq("team_id", teamId).eq("user_id", userId).select("user_id");
  if (error) throw error;
  if (!data?.length) throw new TeamError(404, "That person is not in this team.");
}

/**
 * Takes someone out of the team. The owner may remove anyone; an admin, members only; anyone may
 * leave. Their chats in the team's projects stay, as the project's; they can no longer open them.
 */
export async function removeMember(admin: Admin, teamId: string, actor: { id: string; role: TeamRole }, userId: string) {
  if (userId === teamId) throw new TeamError(400, "The team's owner cannot be removed.");
  const { data } = await admin.from(MEMBERS).select("role").eq("team_id", teamId).eq("user_id", userId).maybeSingle();
  const target = (data as { role: "admin" | "member" } | null)?.role;
  if (!target) throw new TeamError(404, "That person is not in this team.");
  const leaving = actor.id === userId;
  if (!leaving && !(actor.role === "owner" || (actor.role === "admin" && target === "member"))) {
    throw new TeamError(403, actor.role === "admin" ? "Admins can remove members, not other admins." : "Only the team's owner or an admin can remove people.");
  }
  const { error } = await admin.from(MEMBERS).delete().eq("team_id", teamId).eq("user_id", userId);
  if (error) throw error;
}

/* ---------------------------------------------------------------------------
   Invitations
   --------------------------------------------------------------------------- */

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type TeamInvite = { id: string; email: string; role: "admin" | "member"; createdAt: string; expiresAt: string };

export async function listInvites(admin: Admin, teamId: string): Promise<TeamInvite[]> {
  const { data, error } = await admin
    .from(INVITES)
    .select("id, email, role, created_at, expires_at")
    .eq("team_id", teamId)
    .is("accepted_at", null)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false });
  if (error) throw error;
  return ((data ?? []) as Array<{ id: string; email: string; role: "admin" | "member"; created_at: string; expires_at: string }>).map((row) => ({
    createdAt: row.created_at,
    email: row.email,
    expiresAt: row.expires_at,
    id: row.id,
    role: row.role,
  }));
}

/**
 * Invites someone by email. Returns the link's token, which is sent once and never kept (only its
 * hash is). An invitation takes a seat until it is accepted, revoked or expired.
 */
export async function createInvite(
  admin: Admin,
  input: { teamId: string; actorRole: TeamRole; invitedBy: string; email: string; role: "admin" | "member" },
): Promise<{ invite: TeamInvite; token: string }> {
  if (!canManage(input.actorRole)) throw new TeamError(403, "Only the team's owner or an admin can invite people.");
  if (input.role === "admin" && input.actorRole !== "owner") throw new TeamError(403, "Only the team's owner can invite admins.");
  const email = input.email.trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 254) throw new TeamError(400, "That email address does not look right.");

  const { seats, plan } = await teamSeats(admin, input.teamId);
  if (seats === 0) throw new TeamError(402, "Teams come with the Max and Ultra plans.");
  const [members, pending] = await Promise.all([memberCount(admin, input.teamId), pendingInviteCount(admin, input.teamId)]);
  if (members + pending >= seats) {
    throw new TeamError(409, `Your ${plan === "max" ? "Max" : "Ultra"} plan has room for ${seats} people besides you, and they are all taken or invited.`);
  }

  const owner = await person(admin, input.teamId);
  if (owner.email?.toLowerCase() === email) throw new TeamError(409, "That is the team's owner.");
  const current = await listMembers(admin, input.teamId);
  if (current.some((member) => member.email?.toLowerCase() === email)) throw new TeamError(409, "That person is already in the team.");
  const open = await listInvites(admin, input.teamId);
  if (open.some((invite) => invite.email === email)) throw new TeamError(409, "That person has already been invited.");

  const token = randomBytes(32).toString("base64url");
  const { data, error } = await admin
    .from(INVITES)
    .insert({
      email,
      expires_at: new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString(),
      invited_by: input.invitedBy,
      role: input.role,
      team_id: input.teamId,
      token_sha256: hash(token),
    })
    .select("id, email, role, created_at, expires_at")
    .single();
  if (error) throw error;
  const row = data as { id: string; email: string; role: "admin" | "member"; created_at: string; expires_at: string };
  return { invite: { createdAt: row.created_at, email: row.email, expiresAt: row.expires_at, id: row.id, role: row.role }, token };
}

export async function revokeInvite(admin: Admin, teamId: string, actorRole: TeamRole, inviteId: string) {
  if (!canManage(actorRole)) throw new TeamError(403, "Only the team's owner or an admin can cancel invitations.");
  const { error } = await admin
    .from(INVITES)
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", inviteId)
    .eq("team_id", teamId)
    .is("accepted_at", null);
  if (error) throw error;
}

type InviteRow = {
  id: string;
  team_id: string;
  email: string;
  role: "admin" | "member";
  invited_by: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
};

async function inviteByToken(admin: Admin, token: string): Promise<InviteRow | null> {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) return null;
  const { data, error } = await admin.from(INVITES).select("*").eq("token_sha256", hash(token)).maybeSingle();
  if (error) throw error;
  return (data as InviteRow | null) ?? null;
}

export type InvitePreview = {
  teamId: string;
  teamName: string;
  invitedBy: string;
  email: string;
  role: "admin" | "member";
  state: "open" | "accepted" | "expired" | "revoked";
};

/** What an invitation's page shows before it is accepted. */
export async function previewInvite(admin: Admin, token: string): Promise<InvitePreview | null> {
  const invite = await inviteByToken(admin, token);
  if (!invite) return null;
  const state = invite.accepted_at ? "accepted" : invite.revoked_at ? "revoked" : Date.parse(invite.expires_at) < Date.now() ? "expired" : "open";
  const [name, inviter] = await Promise.all([teamName(admin, invite.team_id), person(admin, invite.invited_by)]);
  return { email: invite.email, invitedBy: inviter.name, role: invite.role, state, teamId: invite.team_id, teamName: name };
}

/**
 * Accepts an invitation as the signed-in person, whose email must be the one invited (so a
 * forwarded link lets nobody else in). The team must still have room on its owner's plan.
 */
export async function acceptInvite(admin: Admin, token: string, user: { id: string; email: string | null }): Promise<{ teamId: string; role: "admin" | "member" }> {
  const invite = await inviteByToken(admin, token);
  if (!invite || invite.revoked_at) throw new TeamError(404, "This invitation is no longer valid. Ask for a new one.");
  if (invite.accepted_at) throw new TeamError(409, "This invitation has already been used.");
  if (Date.parse(invite.expires_at) < Date.now()) throw new TeamError(410, "This invitation has expired. Ask for a new one.");
  if (!user.email || user.email.toLowerCase() !== invite.email.toLowerCase()) {
    throw new TeamError(403, `This invitation is for ${invite.email}. Sign in with that address to accept it.`);
  }
  if (user.id === invite.team_id) throw new TeamError(409, "That is your own team.");
  const { seats } = await teamSeats(admin, invite.team_id);
  if (seats === 0) throw new TeamError(402, "This team is not available right now: its owner's plan does not include teams.");
  if ((await memberCount(admin, invite.team_id)) >= seats) throw new TeamError(409, "This team is full. Ask its owner to make room.");

  const { error } = await admin
    .from(MEMBERS)
    .upsert({ invited_by: invite.invited_by, role: invite.role, team_id: invite.team_id, user_id: user.id }, { onConflict: "team_id,user_id" });
  if (error) throw error;
  await admin.from(INVITES).update({ accepted_at: new Date().toISOString(), accepted_by: user.id }).eq("id", invite.id).is("accepted_at", null);
  return { role: invite.role, teamId: invite.team_id };
}

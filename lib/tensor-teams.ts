import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { adminUsers } from "@/lib/auth/admin-users";
import type { createAdminClient } from "@/lib/supabaseAdmin";
import { effectiveTensorPlan, type TensorPlanCode } from "@/lib/tensor-billing";
import { profileJson, readProfileRow } from "@/lib/tensor-profile";

/**
 * People on Tensor projects (database/brimble/3900_tensor_project_people.sql).
 *
 * A project is shared one project at a time: its owner (or an admin on it) invites someone by
 * email, and that person sees that project and nothing else of the owner's. The owner keeps
 * everything that is the project's: its machine, its billing, its published app and its connected
 * services, so a member's work runs through them and is paid for by the owner.
 *
 * Sharing comes with the Max and Ultra plans, whose seats (5 and 20) count each person once across
 * all of the owner's projects. While an owner is below Max their projects are closed to the people
 * they shared them with; nothing is deleted. Owners and admins manage a project's people, settings
 * and services; members build: chat, preview, publish, variables. Each person sees their own chats.
 */

type Admin = ReturnType<typeof createAdminClient>;

export type TeamRole = "owner" | "admin" | "member";

const MEMBERS = "tensor_project_members";
const INVITES = "tensor_project_invites";

/** How many people an owner may share their projects with, by their plan. */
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

/** The project as these rules need it. */
export type SharedTask = { id: string; user_id: string };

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

/** How many people this owner's plan lets them share with; zero when it does not include sharing. */
export async function teamSeats(admin: Admin, ownerId: string): Promise<{ plan: TensorPlanCode; seats: number }> {
  const plan = (await plansOf(admin, [ownerId])).get(ownerId) ?? "free";
  return { plan, seats: TEAM_SEATS[plan] ?? 0 };
}

/** The ids of the projects these are, with their owners. */
async function ownersOf(admin: Admin, taskIds: string[]): Promise<Map<string, string>> {
  const owners = new Map<string, string>();
  if (taskIds.length === 0) return owners;
  const { data, error } = await admin.from("tensor_cloud_tasks").select("id, user_id").in("id", taskIds);
  if (error) throw error;
  for (const row of (data ?? []) as Array<{ id: string; user_id: string }>) owners.set(row.id, row.user_id);
  return owners;
}

/**
 * The projects shared with this person that are open to them now: their owner's plan still
 * includes sharing.
 */
export async function sharedWith(admin: Admin, userId: string): Promise<Array<{ taskId: string; ownerId: string; role: "admin" | "member" }>> {
  const { data, error } = await admin.from(MEMBERS).select("task_id, role").eq("user_id", userId);
  if (error) throw error;
  const rows = (data ?? []) as Array<{ task_id: string; role: "admin" | "member" }>;
  const owners = await ownersOf(admin, rows.map((row) => row.task_id));
  const plans = await plansOf(admin, [...new Set(owners.values())]);
  return rows
    .map((row) => ({ ownerId: owners.get(row.task_id) ?? "", role: row.role, taskId: row.task_id }))
    .filter((row) => row.ownerId && row.ownerId !== userId && (TEAM_SEATS[plans.get(row.ownerId) ?? "free"] ?? 0) > 0);
}

/** This person's role on a project, or null when it is not shared with them (or closed to them). */
export async function projectRole(admin: Admin, task: SharedTask, userId: string): Promise<TeamRole | null> {
  if (task.user_id === userId) return "owner";
  const { data, error } = await admin.from(MEMBERS).select("role").eq("task_id", task.id).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  const role = (data as { role: "admin" | "member" } | null)?.role;
  if (!role) return null;
  return (await teamSeats(admin, task.user_id)).seats > 0 ? role : null;
}

/** Whether a role may manage a project's people, settings and services. */
export const canManage = (role: TeamRole | null) => role === "owner" || role === "admin";

/* ---------------------------------------------------------------------------
   Who people are
   --------------------------------------------------------------------------- */

export type TeamPerson = { id: string; email: string | null; name: string; avatarUrl: string | null };

export async function person(admin: Admin, userId: string): Promise<TeamPerson> {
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

/* ---------------------------------------------------------------------------
   Seats: each person once across all of an owner's projects
   --------------------------------------------------------------------------- */

/**
 * Everyone the owner shares any project with, or only these of the owner's projects when given;
 * an admin on any of them counts as an admin.
 */
export async function peopleOf(
  admin: Admin,
  ownerId: string,
  onlyTasks?: string[],
): Promise<Array<{ userId: string; role: "admin" | "member" }>> {
  const { data: tasks, error: failed } = await admin.from("tensor_cloud_tasks").select("id").eq("user_id", ownerId).neq("status", "deleted");
  if (failed) throw failed;
  const wanted = onlyTasks ? new Set(onlyTasks) : null;
  const ids = ((tasks ?? []) as Array<{ id: string }>).map((task) => task.id).filter((id) => !wanted || wanted.has(id));
  if (ids.length === 0) return [];
  const { data, error } = await admin.from(MEMBERS).select("user_id, role").in("task_id", ids);
  if (error) throw error;
  const people = new Map<string, "admin" | "member">();
  for (const row of (data ?? []) as Array<{ user_id: string; role: "admin" | "member" }>) {
    if (people.get(row.user_id) !== "admin") people.set(row.user_id, row.role);
  }
  return [...people].map(([userId, role]) => ({ role, userId }));
}

type InviteListRow = { id: string; task_id: string; email: string; role: "admin" | "member"; created_at: string; expires_at: string };

async function openInvites(admin: Admin, column: "owner_id" | "task_id", value: string): Promise<InviteListRow[]> {
  const { data, error } = await admin
    .from(INVITES)
    .select("id, task_id, email, role, created_at, expires_at")
    .eq(column, value)
    .is("accepted_at", null)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as InviteListRow[];
}

/**
 * How many of the owner's seats are taken: the people they share with, and the addresses invited
 * that are not one of those people yet. Also every address counted, so an invitation for someone
 * already counted takes no new seat.
 */
export async function seatsTaken(admin: Admin, ownerId: string): Promise<{ taken: number; emails: Set<string> }> {
  const [people, invites] = await Promise.all([peopleOf(admin, ownerId), openInvites(admin, "owner_id", ownerId)]);
  const emails = new Set(
    (await Promise.all(people.map((one) => person(admin, one.userId).catch(() => null))))
      .map((one) => one?.email?.toLowerCase())
      .filter((email): email is string => Boolean(email)),
  );
  const invited = new Set(invites.map((invite) => invite.email.toLowerCase()).filter((email) => !emails.has(email)));
  return { emails: new Set([...emails, ...invited]), taken: people.length + invited.size };
}

/* ---------------------------------------------------------------------------
   A project's people
   --------------------------------------------------------------------------- */

export type TeamMember = TeamPerson & { role: TeamRole; joinedAt: string | null };

/** The project's people, owner first. */
export async function listMembers(admin: Admin, task: SharedTask): Promise<TeamMember[]> {
  const { data, error } = await admin.from(MEMBERS).select("user_id, role, joined_at").eq("task_id", task.id).order("joined_at");
  if (error) throw error;
  const rows = (data ?? []) as Array<{ user_id: string; role: "admin" | "member"; joined_at: string }>;
  const owner = { ...(await person(admin, task.user_id)), joinedAt: null, role: "owner" as const };
  const members = await Promise.all(rows.map(async (row) => ({ ...(await person(admin, row.user_id)), joinedAt: row.joined_at, role: row.role })));
  return [owner, ...members];
}

/** Changes someone's role on the project. Only its owner may. */
export async function setRole(admin: Admin, task: SharedTask, actorRole: TeamRole, userId: string, role: "admin" | "member") {
  if (actorRole !== "owner") throw new TeamError(403, "Only the project's owner can change roles.");
  const { data, error } = await admin.from(MEMBERS).update({ role }).eq("task_id", task.id).eq("user_id", userId).select("user_id");
  if (error) throw error;
  if (!data?.length) throw new TeamError(404, "That person is not on this project.");
}

/**
 * Takes someone off the project. The owner may remove anyone; an admin, members only; anyone may
 * leave. Their chats in it stay, as the project's; they can no longer open them.
 */
export async function removeMember(admin: Admin, task: SharedTask, actor: { id: string; role: TeamRole }, userId: string) {
  if (userId === task.user_id) throw new TeamError(400, "The project's owner cannot be removed.");
  const { data } = await admin.from(MEMBERS).select("role").eq("task_id", task.id).eq("user_id", userId).maybeSingle();
  const target = (data as { role: "admin" | "member" } | null)?.role;
  if (!target) throw new TeamError(404, "That person is not on this project.");
  const leaving = actor.id === userId;
  if (!leaving && !(actor.role === "owner" || (actor.role === "admin" && target === "member"))) {
    throw new TeamError(403, actor.role === "admin" ? "Admins can remove members, not other admins." : "Only the project's owner or an admin can remove people.");
  }
  const { error } = await admin.from(MEMBERS).delete().eq("task_id", task.id).eq("user_id", userId);
  if (error) throw error;
}

/* ---------------------------------------------------------------------------
   Invitations
   --------------------------------------------------------------------------- */

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type TeamInvite = { id: string; email: string; role: "admin" | "member"; createdAt: string; expiresAt: string };

export async function listInvites(admin: Admin, task: SharedTask): Promise<TeamInvite[]> {
  return (await openInvites(admin, "task_id", task.id)).map((row) => ({
    createdAt: row.created_at,
    email: row.email,
    expiresAt: row.expires_at,
    id: row.id,
    role: row.role,
  }));
}

/**
 * Invites someone to a project by email. Returns the link's token, which is sent once and never
 * kept (only its hash is). Someone not yet counted takes one of the owner's seats until the
 * invitation is accepted, revoked or expired.
 */
export async function createInvite(
  admin: Admin,
  input: { task: SharedTask; actorRole: TeamRole; invitedBy: string; email: string; role: "admin" | "member" },
): Promise<{ invite: TeamInvite; token: string }> {
  const { task } = input;
  if (!canManage(input.actorRole)) throw new TeamError(403, "Only the project's owner or an admin can invite people.");
  if (input.role === "admin" && input.actorRole !== "owner") throw new TeamError(403, "Only the project's owner can invite admins.");
  const email = input.email.trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 254) throw new TeamError(400, "That email address does not look right.");

  const { seats, plan } = await teamSeats(admin, task.user_id);
  if (seats === 0) throw new TeamError(402, "Sharing projects comes with the Max and Ultra plans.");

  const current = await listMembers(admin, task);
  if (current[0].email?.toLowerCase() === email) throw new TeamError(409, "That is the project's owner.");
  if (current.some((member) => member.email?.toLowerCase() === email)) throw new TeamError(409, "That person is already on this project.");
  if ((await listInvites(admin, task)).some((invite) => invite.email === email)) throw new TeamError(409, "That person has already been invited.");

  const { taken, emails } = await seatsTaken(admin, task.user_id);
  if (!emails.has(email) && taken >= seats) {
    throw new TeamError(409, `Your ${plan === "max" ? "Max" : "Ultra"} plan lets you share with ${seats} people, and they are all taken or invited.`);
  }

  const token = randomBytes(32).toString("base64url");
  const { data, error } = await admin
    .from(INVITES)
    .insert({
      email,
      expires_at: new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString(),
      invited_by: input.invitedBy,
      owner_id: task.user_id,
      role: input.role,
      task_id: task.id,
      token_sha256: hash(token),
    })
    .select("id, email, role, created_at, expires_at")
    .single();
  if (error) throw error;
  const row = data as { id: string; email: string; role: "admin" | "member"; created_at: string; expires_at: string };
  return { invite: { createdAt: row.created_at, email: row.email, expiresAt: row.expires_at, id: row.id, role: row.role }, token };
}

export async function revokeInvite(admin: Admin, task: SharedTask, actorRole: TeamRole, inviteId: string) {
  if (!canManage(actorRole)) throw new TeamError(403, "Only the project's owner or an admin can cancel invitations.");
  const { error } = await admin
    .from(INVITES)
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", inviteId)
    .eq("task_id", task.id)
    .is("accepted_at", null);
  if (error) throw error;
}

type InviteRow = {
  id: string;
  task_id: string;
  owner_id: string;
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

async function projectName(admin: Admin, taskId: string): Promise<string> {
  const { data } = await admin.from("tensor_cloud_tasks").select("project_name, title").eq("id", taskId).maybeSingle();
  const row = data as { project_name?: string | null; title?: string | null } | null;
  return row?.project_name?.trim() || row?.title?.trim() || "a project";
}

export type InvitePreview = {
  taskId: string;
  projectName: string;
  ownerName: string;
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
  const [name, owner, inviter] = await Promise.all([projectName(admin, invite.task_id), person(admin, invite.owner_id), person(admin, invite.invited_by)]);
  return { email: invite.email, invitedBy: inviter.name, ownerName: owner.name, projectName: name, role: invite.role, state, taskId: invite.task_id };
}

/**
 * Accepts an invitation as the signed-in person, whose email must be the one invited (so a
 * forwarded link lets nobody else in). The owner's plan must still have room for them.
 */
export async function acceptInvite(admin: Admin, token: string, user: { id: string; email: string | null }): Promise<{ taskId: string; role: "admin" | "member" }> {
  const invite = await inviteByToken(admin, token);
  if (!invite || invite.revoked_at) throw new TeamError(404, "This invitation is no longer valid. Ask for a new one.");
  if (invite.accepted_at) throw new TeamError(409, "This invitation has already been used.");
  if (Date.parse(invite.expires_at) < Date.now()) throw new TeamError(410, "This invitation has expired. Ask for a new one.");
  if (!user.email || user.email.toLowerCase() !== invite.email.toLowerCase()) {
    throw new TeamError(403, `This invitation is for ${invite.email}. Sign in with that address to accept it.`);
  }
  if (user.id === invite.owner_id) throw new TeamError(409, "That is your own project.");
  const { seats } = await teamSeats(admin, invite.owner_id);
  if (seats === 0) throw new TeamError(402, "This project is not available right now: its owner's plan does not include sharing.");
  // Their invitation already held their seat; only someone the owner has no room for is refused.
  const people = await peopleOf(admin, invite.owner_id);
  if (!people.some((one) => one.userId === user.id) && people.length >= seats) {
    throw new TeamError(409, "Its owner has shared with as many people as their plan allows. Ask them to make room.");
  }

  const { error } = await admin
    .from(MEMBERS)
    .upsert({ invited_by: invite.invited_by, role: invite.role, task_id: invite.task_id, user_id: user.id }, { onConflict: "task_id,user_id" });
  if (error) throw error;
  await admin.from(INVITES).update({ accepted_at: new Date().toISOString(), accepted_by: user.id }).eq("id", invite.id).is("accepted_at", null);
  return { role: invite.role, taskId: invite.task_id };
}

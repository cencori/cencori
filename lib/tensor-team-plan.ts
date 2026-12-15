import "server-only";

import { createHash, randomBytes, randomUUID } from "node:crypto";

import { createCheckoutSession, type BachsCollectionData } from "@/lib/bachsClient";
import type { createAdminClient } from "@/lib/supabaseAdmin";
import {
  getOrCreateTensorBillingAccount,
  getTensorPlan,
  type TensorCurrency,
  type TensorPaidPlanCode,
  type TensorPlanRow,
} from "@/lib/tensor-billing";
import { REFILL_LIMITS_MINOR } from "@/lib/tensor-refills";
import { person, TeamError, type TeamPerson } from "@/lib/tensor-teams";

/**
 * Tensor Business, once called Tensor Team (database/brimble/8910_tensor_team_plans.sql, 8920_tensor_team_seat_types.sql,
 * 9120_tensor_team_seat_plans.sql): one person pays for a team's seats, and everyone on a seat has a
 * plan on their own account, with their own projects and their own allowance. A seat is Tensor
 * Builder, Pro, Max or Ultra, at that plan's price; a team mixes them as it likes. The owner holds
 * a seat. A month is paid for every seat at once; seats added during a month cost what is left of it.
 *
 * The kinds keep the names the data has had since there were two: "standard" is a Max seat and
 * "premium" an Ultra seat. People only ever see the plan's name.
 *
 * Errors meant for the person are TeamErrors, which the routes answer with as they are
 * (lib/tensor-teams-http.ts).
 */

type Admin = ReturnType<typeof createAdminClient>;

const TEAMS = "tensor_team_plans";
const SEATS = "tensor_team_plan_seats";
const INVITES = "tensor_team_plan_invites";
const PAYMENTS = "tensor_team_plan_payments";

/** The fewest seats a team plan starts with, and the most it may have. */
export const TEAM_PLAN_MIN_SEATS = 2;
export const TEAM_PLAN_MAX_SEATS = 200;

export type SeatType = "builder" | "pro" | "standard" | "premium";
/** Cheapest first. */
export const SEAT_TYPES: readonly SeatType[] = ["builder", "pro", "standard", "premium"];
/** The plan each kind of seat puts on its person's account (database/brimble 9120, tensor_team_seat_plan). */
export const SEAT_PLAN: Record<SeatType, TensorPaidPlanCode> = { builder: "builder", premium: "ultra", pro: "pro", standard: "max" };
/** What a kind of seat is called where people read it: its plan's name. */
export const SEAT_NAME: Record<SeatType, string> = { builder: "Builder", premium: "Ultra", pro: "Pro", standard: "Max" };
export type SeatCounts = Record<SeatType, number>;
export const isSeatType = (value: unknown): value is SeatType => typeof value === "string" && (SEAT_TYPES as readonly string[]).includes(value);
const noSeats = (): SeatCounts => ({ builder: 0, premium: 0, pro: 0, standard: 0 });
const INVITE_DAYS = 7;
const CHECKOUT_MINUTES = 30;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type TeamPlanRow = {
  id: string;
  owner_id: string;
  name: string | null;
  builder_seats: number;
  pro_seats: number;
  standard_seats: number;
  premium_seats: number;
  period_starts_at: string | null;
  period_ends_at: string | null;
};

type SeatRow = { team_id: string; user_id: string; role: "owner" | "member"; seat_type: SeatType; joined_at: string };
type InviteRow = {
  id: string;
  team_id: string;
  email: string;
  seat_type: SeatType;
  invited_by: string;
  created_at: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
};

export function teamRunning(team: Pick<TeamPlanRow, "period_ends_at">, now = Date.now()): boolean {
  return Boolean(team.period_ends_at && Date.parse(team.period_ends_at) > now);
}

export const seatTotal = (counts: SeatCounts) => SEAT_TYPES.reduce((sum, type) => sum + counts[type], 0);
const countsOf = (team: Pick<TeamPlanRow, "builder_seats" | "pro_seats" | "standard_seats" | "premium_seats">): SeatCounts => ({
  builder: team.builder_seats ?? 0,
  premium: team.premium_seats ?? 0,
  pro: team.pro_seats ?? 0,
  standard: team.standard_seats ?? 0,
});

/* ---------------------------------------------------------------------------
   Prices
   --------------------------------------------------------------------------- */

type Priced = Pick<TensorPlanRow, "price_ngn_minor" | "price_usd_minor" | "billing_period_days">;

const seatPrice = (plan: Priced, currency: TensorCurrency) => {
  const price = currency === "NGN" ? plan.price_ngn_minor : plan.price_usd_minor;
  return typeof price === "number" && price > 0 ? price : null;
};

/** The plans behind each kind of seat, as their prices need them. */
export type SeatPlans = Record<SeatType, Priced>;

/** A month for these seats: each at its plan's price. Null when either is not sold in the currency. */
export function periodPriceMinor(plans: SeatPlans, counts: SeatCounts, currency: TensorCurrency): number | null {
  let total = 0;
  for (const type of SEAT_TYPES) {
    if (counts[type] === 0) continue;
    const price = seatPrice(plans[type], currency);
    if (price === null) return null;
    total += price * counts[type];
  }
  return total;
}

/**
 * These seats added for what is left of the month that ends at `endsAt`: each seat's price for the
 * share of the month remaining, rounded up, and never below the smallest charge Bachs takes.
 */
export function addedSeatsPriceMinor(plans: SeatPlans, counts: SeatCounts, currency: TensorCurrency, endsAt: string, now = Date.now()): number | null {
  const month = plans.standard.billing_period_days * 86_400_000;
  const left = Math.min(Math.max(Date.parse(endsAt) - now, 0), month);
  const whole = periodPriceMinor(plans, counts, currency);
  if (whole === null) return null;
  return Math.max(Math.ceil((whole * left) / month), REFILL_LIMITS_MINOR[currency].min);
}

/** The Builder, Pro, Max and Ultra plans, which price the seats. */
export async function seatPlans(admin: Admin): Promise<SeatPlans> {
  const [builder, pro, standard, premium] = await Promise.all(SEAT_TYPES.map((type) => getTensorPlan(admin, SEAT_PLAN[type])));
  return { builder, premium, pro, standard };
}

export function teamPlanReference(id: string): string {
  return `team-${id.replaceAll("-", "")}`;
}

/* ---------------------------------------------------------------------------
   Reading a team
   --------------------------------------------------------------------------- */

const TEAM_COLUMNS = "id, owner_id, name, builder_seats, pro_seats, standard_seats, premium_seats, period_starts_at, period_ends_at";

async function teamById(admin: Admin, id: string): Promise<TeamPlanRow | null> {
  const { data, error } = await admin.from(TEAMS).select(TEAM_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw error;
  return (data as TeamPlanRow | null) ?? null;
}

/** The team this person owns or holds a seat on, if any, and which. */
export async function teamOf(admin: Admin, userId: string): Promise<{ team: TeamPlanRow; role: "owner" | "member" } | null> {
  const { data: seat, error } = await admin.from(SEATS).select("team_id, role").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  if (seat) {
    const team = await teamById(admin, (seat as { team_id: string }).team_id);
    if (team) return { role: team.owner_id === userId ? "owner" : "member", team };
  }
  const { data: owned, error: ownedError } = await admin.from(TEAMS).select(TEAM_COLUMNS).eq("owner_id", userId).maybeSingle();
  if (ownedError) throw ownedError;
  return owned ? { role: "owner", team: owned as TeamPlanRow } : null;
}

async function seatsOf(admin: Admin, teamId: string): Promise<SeatRow[]> {
  const { data, error } = await admin.from(SEATS).select("team_id, user_id, role, seat_type, joined_at").eq("team_id", teamId).order("joined_at");
  if (error) throw error;
  return (data ?? []) as SeatRow[];
}

async function openInvites(admin: Admin, teamId: string): Promise<InviteRow[]> {
  const { data, error } = await admin
    .from(INVITES)
    .select("*")
    .eq("team_id", teamId)
    .is("accepted_at", null)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as InviteRow[];
}

/** Seats in use, by kind: everyone on one, and every invitation still open. */
export async function seatsTaken(admin: Admin, teamId: string): Promise<SeatCounts> {
  const [seats, invites] = await Promise.all([seatsOf(admin, teamId), openInvites(admin, teamId)]);
  return takenOf(seats, invites);
}

function takenOf(seats: Array<{ seat_type: SeatType }>, invites: Array<{ seat_type: SeatType }>): SeatCounts {
  const taken = noSeats();
  for (const one of [...seats, ...invites]) taken[isSeatType(one.seat_type) ? one.seat_type : "standard"] += 1;
  return taken;
}

export type TeamPlanMember = TeamPerson & {
  role: "owner" | "member";
  seatType: SeatType;
  joinedAt: string;
  /** Set while this person is on a plan of their own, which they keep until it ends. */
  ownPlanUntil: string | null;
};

export type TeamPlanView = {
  id: string;
  name: string;
  role: "owner" | "member";
  /** Seats paid for, and those in use (people and open invitations), by kind. */
  seats: SeatCounts;
  taken: SeatCounts;
  /** The viewer's own seat. */
  seatType: SeatType | null;
  periodEndsAt: string | null;
  running: boolean;
  members: TeamPlanMember[];
  /** Only for the owner. */
  invites: Array<{ id: string; email: string; seatType: SeatType; createdAt: string; expiresAt: string }>;
};

/** Each seated person's account, for whether the team's plan is on it yet. */
async function accountsOf(admin: Admin, userIds: string[]) {
  const accounts = new Map<string, { plan_code: string; status: string; entitlement_ends_at: string | null; team_plan_id: string | null }>();
  if (userIds.length === 0) return accounts;
  const { data, error } = await admin
    .from("basecode_billing_accounts")
    .select("user_id, plan_code, status, entitlement_ends_at, team_plan_id")
    .in("user_id", userIds);
  if (error) throw error;
  for (const row of (data ?? []) as Array<{ user_id: string; plan_code: string; status: string; entitlement_ends_at: string | null; team_plan_id: string | null }>) {
    accounts.set(row.user_id, row);
  }
  return accounts;
}

export async function teamPlanView(admin: Admin, team: TeamPlanRow, viewerId: string): Promise<TeamPlanView> {
  const owner = team.owner_id === viewerId;
  const [seats, invites] = await Promise.all([seatsOf(admin, team.id), openInvites(admin, team.id)]);
  const [people, accounts] = await Promise.all([
    Promise.all(seats.map((seat) => person(admin, seat.user_id))),
    accountsOf(admin, seats.map((seat) => seat.user_id)),
  ]);
  const members = seats.map((seat, index): TeamPlanMember => {
    const account = accounts.get(seat.user_id);
    const own =
      account &&
      account.team_plan_id !== team.id &&
      account.plan_code !== "free" &&
      account.status === "active" &&
      account.entitlement_ends_at &&
      Date.parse(account.entitlement_ends_at) > Date.now()
        ? account.entitlement_ends_at
        : null;
    const who = people[index];
    return {
      ...who,
      email: owner || seat.user_id === viewerId ? who.email : null,
      joinedAt: seat.joined_at,
      ownPlanUntil: own,
      role: seat.role,
      seatType: isSeatType(seat.seat_type) ? seat.seat_type : "standard",
    };
  });
  const ownerName = members.find((member) => member.role === "owner")?.name ?? "Your";
  return {
    id: team.id,
    invites: owner
      ? invites.map((invite) => ({ createdAt: invite.created_at, email: invite.email, expiresAt: invite.expires_at, id: invite.id, seatType: invite.seat_type }))
      : [],
    members,
    name: team.name?.trim() || `${ownerName}'s team`,
    periodEndsAt: team.period_ends_at,
    role: owner ? "owner" : "member",
    running: teamRunning(team),
    seatType: members.find((member) => member.id === viewerId)?.seatType ?? null,
    seats: countsOf(team),
    taken: takenOf(seats, invites),
  };
}

/* ---------------------------------------------------------------------------
   Paying
   --------------------------------------------------------------------------- */

export type TeamCheckoutInput = {
  kind: "period" | "seats";
  /** How many of each kind of seat: a month's whole team, or the seats being added. */
  counts: Partial<Record<SeatType, unknown>>;
  /** Which kind of seat the owner holds, when the payment makes the team. */
  ownerSeat?: unknown;
  currency: TensorCurrency;
  returnUrl: string;
  name?: unknown;
};

function readCounts(given: Partial<Record<SeatType, unknown>>): SeatCounts {
  const counts = noSeats();
  for (const type of SEAT_TYPES) {
    const value = Number(given[type] ?? 0);
    if (!Number.isInteger(value) || value < 0) throw new TeamError(400, "Choose how many seats of each kind.");
    counts[type] = value;
  }
  return counts;
}

/**
 * Opens a Bachs checkout for a team's month (`period`: how many seats of each kind) or for
 * seats added to the month running (`seats`). The first month makes the team, with its owner on
 * a seat. Nothing is granted until the payment is verified (applyTeamPlanCharge).
 */
export async function startTeamCheckout(
  admin: Admin,
  user: { id: string; email: string; name: string },
  input: TeamCheckoutInput,
): Promise<{ paymentId: string; checkoutUrl: string; amountMinor: number; currency: TensorCurrency }> {
  const counts = readCounts(input.counts);
  const found = await teamOf(admin, user.id);
  if (found && found.role === "member") {
    throw new TeamError(409, "You're on someone else's team. Leave it before starting your own.");
  }
  let team = found?.team ?? null;
  const plans = await seatPlans(admin);
  const ownerSeat: SeatType = isSeatType(input.ownerSeat) ? input.ownerSeat : (SEAT_TYPES.find((type) => counts[type] > 0) ?? "standard");

  let amount: { NGN: number | null; USD: number | null };
  if (input.kind === "period") {
    const total = seatTotal(counts);
    if (total < TEAM_PLAN_MIN_SEATS || total > TEAM_PLAN_MAX_SEATS) {
      throw new TeamError(400, `A team has ${TEAM_PLAN_MIN_SEATS} to ${TEAM_PLAN_MAX_SEATS} seats.`);
    }
    if (team && teamRunning(team)) {
      const now = countsOf(team);
      if (SEAT_TYPES.some((type) => counts[type] > now[type])) {
        throw new TeamError(409, "Add seats first: they're priced for what's left of this month. Then renew.");
      }
    }
    if (team) {
      const taken = await seatsTaken(admin, team.id);
      const short = SEAT_TYPES.find((type) => counts[type] < taken[type]);
      if (short) {
        throw new TeamError(409, `Your team uses ${taken[short]} ${SEAT_NAME[short]} seats. Take people off, or cancel invitations, to pay for fewer.`);
      }
    } else if (counts[ownerSeat] < 1) {
      throw new TeamError(400, "Your own seat is one of them: include it.");
    }
    amount = { NGN: periodPriceMinor(plans, counts, "NGN"), USD: periodPriceMinor(plans, counts, "USD") };
  } else {
    if (!team || !teamRunning(team) || !team.period_ends_at) {
      throw new TeamError(409, "Seats are added to a team that's running. Start one first.");
    }
    if (seatTotal(counts) < 1) throw new TeamError(400, "Choose how many seats to add.");
    if (seatTotal(countsOf(team)) + seatTotal(counts) > TEAM_PLAN_MAX_SEATS) {
      throw new TeamError(400, `A team has at most ${TEAM_PLAN_MAX_SEATS} seats.`);
    }
    const endsAt = team.period_ends_at;
    amount = { NGN: addedSeatsPriceMinor(plans, counts, "NGN", endsAt), USD: addedSeatsPriceMinor(plans, counts, "USD", endsAt) };
  }
  const expected = amount[input.currency];
  if (!expected) throw new TeamError(409, "Tensor Business can't be paid for in this currency.");

  if (!team) {
    const name = typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 80) : null;
    const { data, error } = await admin.from(TEAMS).insert({ name, owner_id: user.id }).select(TEAM_COLUMNS).single();
    if (error || !data) throw error ?? new Error("Could not create the team.");
    team = data as TeamPlanRow;
    const { error: seatError } = await admin.from(SEATS).insert({ role: "owner", seat_type: ownerSeat, team_id: team.id, user_id: user.id });
    if (seatError) throw seatError;
  }
  await getOrCreateTensorBillingAccount(admin, user.id);

  const paymentId = randomUUID();
  const reference = teamPlanReference(paymentId);
  const { error: insertError } = await admin.from(PAYMENTS).insert({
    currency: input.currency,
    expected_ngn_minor: amount.NGN,
    builder_seats: counts.builder,
    expected_usd_minor: amount.USD,
    expires_at: new Date(Date.now() + CHECKOUT_MINUTES * 60_000).toISOString(),
    id: paymentId,
    kind: input.kind,
    paid_by: user.id,
    premium_seats: counts.premium,
    pro_seats: counts.pro,
    reference,
    standard_seats: counts.standard,
    team_id: team.id,
  });
  if (insertError) throw insertError;

  try {
    const checkout = await createCheckoutSession({
      success_url: `${input.returnUrl}?billing_return=team`,
      cancel_url: `${input.returnUrl}?billing_cancelled=1`,
      reference,
      expires_in_minutes: CHECKOUT_MINUTES,
      pricing: { currency: input.currency, price_type: "fixed", amount: (expected / 100).toFixed(2) },
      billing_currency: input.currency,
      customer: { email: user.email, name: user.name },
      metadata: {
        purchase_type: "tensor_team_plan",
        team_payment_id: paymentId,
        team_id: team.id,
        user_id: user.id,
      },
    });
    const { error: updateError } = await admin.from(PAYMENTS).update({ provider_checkout_id: checkout.checkout_id }).eq("id", paymentId);
    if (updateError) throw updateError;
    return { amountMinor: expected, checkoutUrl: checkout.checkout_url, currency: input.currency, paymentId };
  } catch (error) {
    await admin.from(PAYMENTS).update({ status: "failed" }).eq("id", paymentId).eq("status", "pending");
    throw error;
  }
}

/** The team payment a paid charge is for: by the id we put in its metadata, its reference, or Bachs's checkout id. */
async function findPayment(
  admin: Admin,
  charge: { reference?: string | null; checkout_id?: string | null; metadata?: Record<string, string> | null },
  data: Pick<BachsCollectionData, "reference" | "checkout_id" | "metadata">,
): Promise<{ id: string } | null> {
  const ours = charge.metadata?.team_payment_id ?? data.metadata?.team_payment_id;
  const lookups: Array<[string, string | null | undefined]> = [
    ["id", ours],
    ["reference", charge.reference || data.reference],
    ["provider_checkout_id", charge.checkout_id ?? data.checkout_id],
  ];
  for (const [column, value] of lookups) {
    if (!value) continue;
    const { data: row, error } = await admin.from(PAYMENTS).select("id").eq(column, value).maybeSingle();
    if (error) throw error;
    if (row) return row as { id: string };
  }
  return null;
}

/**
 * A team payment, verified with Bachs by the caller: the month or the seats it paid for go on the
 * team, and the team's plan on its people's accounts. Thrown errors make Bachs try again.
 */
export async function applyTeamPlanCharge(
  admin: Admin,
  payment: {
    charge: { charge_id: string; reference?: string | null; checkout_id?: string | null; metadata?: Record<string, string> | null };
    amountMinor: number;
    currency: TensorCurrency;
  },
  data: Pick<BachsCollectionData, "reference" | "checkout_id" | "metadata">,
): Promise<void> {
  const row = await findPayment(admin, payment.charge, data);
  if (!row) throw new Error("Tensor team payment not found for this charge.");
  const { error } = await admin.rpc("tensor_team_plan_apply_payment", {
    p_amount_minor: payment.amountMinor,
    p_currency: payment.currency,
    p_payment_id: row.id,
    p_transaction_id: payment.charge.charge_id,
  });
  if (error) throw new Error(`Could not apply the team payment: ${error.message}`);
}

/** Puts every running team's plan on the accounts that may have it now (daily, and after changes). */
export async function syncTeamPlans(admin: Admin): Promise<{ teams: number; accounts: number; failed: number }> {
  const { data, error } = await admin.from(TEAMS).select("id").gt("period_ends_at", new Date().toISOString());
  if (error) throw error;
  const totals = { accounts: 0, failed: 0, teams: 0 };
  for (const { id } of (data ?? []) as Array<{ id: string }>) {
    const { data: changed, error: syncError } = await admin.rpc("tensor_team_plan_sync", { p_team_id: id });
    if (syncError) {
      totals.failed += 1;
      console.error(`[Tensor Team Plans] Syncing team ${id} failed`, syncError);
      continue;
    }
    totals.teams += 1;
    totals.accounts += Number(changed ?? 0) || 0;
  }
  return totals;
}

/* ---------------------------------------------------------------------------
   People
   --------------------------------------------------------------------------- */

function ownerOnly(found: { team: TeamPlanRow; role: "owner" | "member" } | null): TeamPlanRow {
  if (!found) throw new TeamError(404, "You don't have a team.");
  if (found.role !== "owner") throw new TeamError(403, "Only the team's owner can do that.");
  return found.team;
}

export async function renameTeam(admin: Admin, userId: string, name: unknown): Promise<void> {
  const team = ownerOnly(await teamOf(admin, userId));
  const value = typeof name === "string" ? name.trim().slice(0, 80) : "";
  const { error } = await admin.from(TEAMS).update({ name: value || null, updated_at: new Date().toISOString() }).eq("id", team.id);
  if (error) throw error;
}

/** Invites someone to a seat by email. Returns the link's token, which is sent once and never kept. */
export async function inviteToTeam(
  admin: Admin,
  ownerId: string,
  rawEmail: unknown,
  rawSeat: unknown,
): Promise<{ invite: TeamPlanView["invites"][number]; token: string; team: TeamPlanRow }> {
  const team = ownerOnly(await teamOf(admin, ownerId));
  if (!teamRunning(team)) throw new TeamError(409, "Your team isn't running. Renew it to invite people.");
  const seatType: SeatType = isSeatType(rawSeat) ? rawSeat : "standard";
  const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
  if (!EMAIL.test(email) || email.length > 254) throw new TeamError(400, "That email address doesn't look right.");

  const [seats, invites] = await Promise.all([seatsOf(admin, team.id), openInvites(admin, team.id)]);
  if (invites.some((invite) => invite.email === email)) throw new TeamError(409, "That person has already been invited.");
  const seated = await Promise.all(seats.map((seat) => person(admin, seat.user_id)));
  if (seated.some((one) => one.email?.toLowerCase() === email)) throw new TeamError(409, "That person is already on your team.");
  if (takenOf(seats, invites)[seatType] >= countsOf(team)[seatType]) {
    throw new TeamError(409, `Every ${SEAT_NAME[seatType]} seat is taken. Add one, or take someone off, to invite more people.`);
  }

  const token = randomBytes(32).toString("base64url");
  const { data, error } = await admin
    .from(INVITES)
    .insert({
      email,
      expires_at: new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString(),
      invited_by: ownerId,
      seat_type: seatType,
      team_id: team.id,
      token_sha256: hash(token),
    })
    .select("id, email, seat_type, created_at, expires_at")
    .single();
  if (error || !data) throw error ?? new Error("Could not create the invitation.");
  const row = data as { id: string; email: string; seat_type: SeatType; created_at: string; expires_at: string };
  return { invite: { createdAt: row.created_at, email: row.email, expiresAt: row.expires_at, id: row.id, seatType: row.seat_type }, team, token };
}

/**
 * Moves someone (the owner included) to another kind of seat, when one is free. Their plan
 * changes at once and its month starts again; the team's month is not changed.
 */
export async function setSeatType(admin: Admin, ownerId: string, userId: string, rawSeat: unknown): Promise<void> {
  const team = ownerOnly(await teamOf(admin, ownerId));
  if (!isSeatType(rawSeat)) throw new TeamError(400, "Choose a seat: Builder, Pro, Max or Ultra.");
  const [seats, invites] = await Promise.all([seatsOf(admin, team.id), openInvites(admin, team.id)]);
  const seat = seats.find((one) => one.user_id === userId);
  if (!seat) throw new TeamError(404, "That person isn't on your team.");
  if (seat.seat_type === rawSeat) return;
  if (takenOf(seats, invites)[rawSeat] >= countsOf(team)[rawSeat]) {
    throw new TeamError(409, `Every ${SEAT_NAME[rawSeat]} seat is taken. Add one first.`);
  }
  const { error } = await admin.from(SEATS).update({ seat_type: rawSeat }).eq("team_id", team.id).eq("user_id", userId);
  if (error) throw error;
  const { error: syncError } = await admin.rpc("tensor_team_plan_sync", { p_team_id: team.id });
  if (syncError) throw syncError;
}

export async function cancelTeamInvite(admin: Admin, ownerId: string, inviteId: string): Promise<boolean> {
  const team = ownerOnly(await teamOf(admin, ownerId));
  const { data, error } = await admin
    .from(INVITES)
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", inviteId)
    .eq("team_id", team.id)
    .is("accepted_at", null)
    .is("revoked_at", null)
    .select("id");
  if (error) throw error;
  return Boolean(data?.length);
}

/** Takes someone off the team; with their own id, a member leaves. The owner can't leave their own team. */
export async function removeFromTeam(admin: Admin, actorId: string, userId: string): Promise<void> {
  const found = await teamOf(admin, actorId);
  if (!found) throw new TeamError(404, "You don't have a team.");
  const { team, role } = found;
  if (userId === team.owner_id) throw new TeamError(409, "The owner keeps their seat. A team can't be left by its owner.");
  if (role !== "owner" && userId !== actorId) throw new TeamError(403, "Only the team's owner can take people off it.");
  const { error } = await admin.rpc("tensor_team_plan_release", { p_team_id: team.id, p_user_id: userId });
  if (error) throw error;
}

async function inviteByToken(admin: Admin, token: string): Promise<InviteRow | null> {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) return null;
  const { data, error } = await admin.from(INVITES).select("*").eq("token_sha256", hash(token)).maybeSingle();
  if (error) throw error;
  return (data as InviteRow | null) ?? null;
}

export type TeamInvitePreview = {
  teamName: string;
  ownerName: string;
  seatType: SeatType;
  /** The plan the seat puts on their account. */
  plan: TensorPaidPlanCode;
  email: string;
  state: "open" | "accepted" | "expired" | "revoked";
};

export async function previewTeamInvite(admin: Admin, token: string): Promise<TeamInvitePreview | null> {
  const invite = await inviteByToken(admin, token);
  if (!invite) return null;
  const team = await teamById(admin, invite.team_id);
  if (!team) return null;
  const owner = await person(admin, team.owner_id);
  const state = invite.accepted_at ? "accepted" : invite.revoked_at ? "revoked" : Date.parse(invite.expires_at) < Date.now() ? "expired" : "open";
  const seatType: SeatType = isSeatType(invite.seat_type) ? invite.seat_type : "standard";
  return { email: invite.email, ownerName: owner.name, plan: SEAT_PLAN[seatType], seatType, state, teamName: team.name?.trim() || `${owner.name}'s team` };
}

/**
 * Takes a seat as the signed-in person, whose email must be the one invited. Someone who pays for
 * Tensor by card has to cancel that first, so they're never charged twice; someone on a month of
 * their own keeps it, and gets the team's plan when it ends.
 */
export async function acceptTeamInvite(admin: Admin, token: string, user: { id: string; email: string | null }): Promise<{ teamId: string }> {
  const invite = await inviteByToken(admin, token);
  if (!invite || invite.revoked_at) throw new TeamError(404, "This invitation is no longer valid. Ask for a new one.");
  if (invite.accepted_at) throw new TeamError(409, "This invitation has already been used.");
  if (Date.parse(invite.expires_at) < Date.now()) throw new TeamError(410, "This invitation has expired. Ask for a new one.");
  if (!user.email || user.email.toLowerCase() !== invite.email.toLowerCase()) {
    throw new TeamError(403, `This invitation is for ${invite.email}. Sign in with that address to accept it.`);
  }
  const team = await teamById(admin, invite.team_id);
  if (!team || !teamRunning(team)) throw new TeamError(409, "This team isn't running right now. Ask its owner to renew it.");

  const mine = await teamOf(admin, user.id);
  if (mine?.team.id === team.id) throw new TeamError(409, "You're already on this team.");
  if (mine) {
    throw new TeamError(
      409,
      mine.role === "owner" ? "You have Tensor Business of your own. A person can be on one team at a time." : "You're on another team. Leave it before joining this one.",
    );
  }

  const account = await getOrCreateTensorBillingAccount(admin, user.id);
  const { data: subscription, error: subscriptionError } = await admin
    .from("basecode_subscriptions")
    .select("status, cancel_at_period_end")
    .eq("account_id", account.id)
    .maybeSingle();
  if (subscriptionError) throw subscriptionError;
  if (
    subscription &&
    ["active", "trialing", "past_due"].includes(String(subscription.status)) &&
    !subscription.cancel_at_period_end
  ) {
    throw new TeamError(409, "You pay for Tensor yourself by card. Cancel that subscription in Billing first, then join the team.");
  }

  // The invitation held this seat, so only a team that has since lost seats can be full.
  const seatType: SeatType = isSeatType(invite.seat_type) ? invite.seat_type : "standard";
  const seats = await seatsOf(admin, team.id);
  if (seats.filter((seat) => seat.seat_type === seatType).length >= countsOf(team)[seatType]) {
    throw new TeamError(409, "Every seat of this kind on the team is taken. Ask its owner to add one.");
  }

  const { error } = await admin.from(SEATS).insert({ invited_by: invite.invited_by, role: "member", seat_type: seatType, team_id: team.id, user_id: user.id });
  if (error) throw error;
  await admin.from(INVITES).update({ accepted_at: new Date().toISOString(), accepted_by: user.id }).eq("id", invite.id).is("accepted_at", null);
  const { error: syncError } = await admin.rpc("tensor_team_plan_sync", { p_team_id: team.id });
  if (syncError) throw syncError;
  return { teamId: team.id };
}

/** For the personal checkout: whether a team pays for this account's plan right now. */
export async function paidByTeam(admin: Admin, account: { team_plan_id?: string | null; entitlement_ends_at: string | null; status: string }): Promise<boolean> {
  if (!account.team_plan_id || account.status !== "active") return false;
  if (!account.entitlement_ends_at || Date.parse(account.entitlement_ends_at) <= Date.now()) return false;
  const team = await teamById(admin, account.team_plan_id);
  return Boolean(team && teamRunning(team));
}

/** Where a team invitation's link takes the person: Tensor's own site. */
export function teamPlanInviteUrl(token: string): string {
  const origin = (process.env.TENSOR_WEB_ORIGIN?.trim() || "https://tensorade.app").replace(/\/+$/, "");
  return `${origin}/team/join/${encodeURIComponent(token)}`;
}

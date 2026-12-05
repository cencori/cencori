import "server-only";

import { randomBytes } from "crypto";
import type { createAdminClient } from "@/lib/supabaseAdmin";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * What a business is owed, and what it quoted: a carpenter's quote and its deposit, a school's
 * term fees, a clinic's bill, a shop customer's credit. One row is a quote until it is agreed, then
 * an invoice that payments build up against until it is paid. Each has a public link to the
 * document as it stands (/d/<token>): the quote, the invoice with what is left, or the receipt.
 *
 * Payments are never held by Cencori: a bank transfer into the business's own account, asked for
 * with a reference (DUE-<id> as its order) and confirmed by the owner (lib/embedded/transfers.ts
 * confirmTransfer), or cash the owner says they took.
 */

const TABLE = "studio_dues";
const MAX_AMOUNT = 1_000_000_000;

export type DueKind = "quote" | "invoice";
export type DueStatus = "quote" | "declined" | "open" | "paid" | "cancelled";
export type DueItem = { name: string; quantity: number; unit_price: number };
export type DuePayment = { amount: number; at: string; via: "transfer" | "cash" | "other"; reference: string | null; note: string | null };

export type Due = {
  id: string;
  project_id: string;
  kind: DueKind;
  number: string;
  quote_number: string | null;
  person_name: string;
  person_phone: string | null;
  title: string;
  items: DueItem[];
  total: number;
  currency: string;
  paid: number;
  payments: DuePayment[];
  due_on: string | null;
  status: DueStatus;
  notes: string | null;
  share_token: string;
  created_at: string;
  updated_at: string;
  accepted_at: string | null;
};

const money = (value: unknown) => Math.round(Number(value) * 100) / 100;

function readRow(row: Record<string, unknown>): Due {
  return { ...(row as unknown as Due), total: money(row.total), paid: money(row.paid) };
}

/** What is still owed on it. */
export const balanceOf = (due: Pick<Due, "total" | "paid">) => Math.max(0, money(due.total - due.paid));

/** Items as given, made safe; and their total. */
export function readItems(raw: unknown): { items: DueItem[]; total: number } | { error: string } {
  if (raw === undefined || raw === null) return { items: [], total: 0 };
  if (!Array.isArray(raw)) return { error: "items is a list of {name, quantity, unit_price}." };
  const items: DueItem[] = [];
  for (const entry of raw.slice(0, 50)) {
    const item = (entry ?? {}) as Record<string, unknown>;
    const name = typeof item.name === "string" ? item.name.replace(/\s+/g, " ").trim().slice(0, 120) : "";
    const quantity = item.quantity === undefined ? 1 : Number(item.quantity);
    const unit = Number(item.unit_price ?? item.price);
    if (!name) return { error: "Each item needs a name." };
    if (!(quantity > 0 && quantity <= 100_000)) return { error: `${name}: the quantity is not valid.` };
    if (!(unit >= 0 && unit <= MAX_AMOUNT)) return { error: `${name}: the price is not valid.` };
    items.push({ name, quantity, unit_price: money(unit) });
  }
  return { items, total: money(items.reduce((sum, item) => sum + item.quantity * item.unit_price, 0)) };
}

async function nextNumber(db: Admin, projectId: string, kind: DueKind): Promise<string> {
  const prefix = kind === "quote" ? "QT" : "INV";
  const column = kind === "quote" ? "quote_number" : "number";
  const { data } = await db.from(TABLE).select(column).eq("project_id", projectId).like(column, `${prefix}-%`).order(column, { ascending: false }).limit(1).maybeSingle();
  const last = Number(String((data as Record<string, unknown> | null)?.[column] ?? "").split("-")[1] ?? 0) || 0;
  return `${prefix}-${String(last + 1).padStart(4, "0")}`;
}

export async function createDue(
  db: Admin,
  input: {
    projectId: string;
    kind: DueKind;
    personName: string;
    personPhone?: string | null;
    title: string;
    items?: unknown;
    total?: number | null;
    currency?: string;
    dueOn?: string | null;
    notes?: string | null;
    createdBy?: string | null;
  },
): Promise<{ ok: true; due: Due } | { ok: false; message: string }> {
  const personName = input.personName.replace(/\s+/g, " ").trim().slice(0, 120);
  const title = input.title.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!personName) return { ok: false, message: "Who is it for?" };
  if (!title) return { ok: false, message: "What is it for?" };
  const read = readItems(input.items);
  if ("error" in read) return { ok: false, message: read.error };
  const total = read.items.length ? read.total : money(input.total ?? 0);
  if (!(total > 0 && total <= MAX_AMOUNT)) return { ok: false, message: "Give the items with their prices, or the total." };
  const dueOn = input.dueOn && /^\d{4}-\d{2}-\d{2}$/.test(input.dueOn) ? input.dueOn : null;
  const { phoneDigits } = await import("@/lib/studio/schedule");
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const number = await nextNumber(db, input.projectId, input.kind);
    const { data, error } = await db
      .from(TABLE)
      .insert({
        project_id: input.projectId,
        kind: input.kind,
        number,
        quote_number: input.kind === "quote" ? number : null,
        person_name: personName,
        person_phone: phoneDigits(input.personPhone ?? null),
        title,
        items: read.items,
        total,
        currency: (input.currency ?? "NGN").toUpperCase().slice(0, 3),
        due_on: dueOn,
        status: input.kind === "quote" ? "quote" : "open",
        notes: input.notes?.trim().slice(0, 1000) || null,
        share_token: randomBytes(18).toString("base64url"),
        created_by: input.createdBy ?? null,
      })
      .select("*")
      .single();
    if (!error && data) {
      const due = readRow(data);
      if (due.person_phone) {
        await import("@/lib/studio/people")
          .then(({ notePerson }) => notePerson(db, input.projectId, { phone: due.person_phone, name: due.person_name, source: "invoice" }))
          .catch(() => undefined);
      }
      return { ok: true, due };
    }
    // Two made at once took the same number: the next one is free.
    if (error?.code !== "23505") return { ok: false, message: "It could not be saved just now." };
  }
  return { ok: false, message: "It could not be saved just now." };
}

export async function readDue(db: Admin, projectId: string, idOrNumber: string): Promise<Due | null> {
  const wanted = idOrNumber.trim();
  const query = db.from(TABLE).select("*").eq("project_id", projectId);
  const { data } = /^[0-9a-f-]{36}$/i.test(wanted)
    ? await query.eq("id", wanted).maybeSingle()
    : await query.or(`number.eq.${wanted.toUpperCase().replace(/[^A-Z0-9-]/g, "")},quote_number.eq.${wanted.toUpperCase().replace(/[^A-Z0-9-]/g, "")}`).maybeSingle();
  return data ? readRow(data) : null;
}

export async function readDueByToken(db: Admin, token: string): Promise<Due | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const { data } = await db.from(TABLE).select("*").eq("share_token", token).maybeSingle();
  return data ? readRow(data) : null;
}

export async function listDues(
  db: Admin,
  projectId: string,
  filter: { status?: DueStatus | "owed"; person?: string } = {},
): Promise<Due[]> {
  let query = db.from(TABLE).select("*").eq("project_id", projectId).order("created_at", { ascending: false }).limit(200);
  if (filter.status === "owed") query = query.eq("status", "open");
  else if (filter.status) query = query.eq("status", filter.status);
  const { data } = await query;
  const rows = (data ?? []).map(readRow);
  const person = filter.person?.trim().toLowerCase();
  if (!person) return rows;
  const digits = person.replace(/\D/g, "");
  return rows.filter((due) => due.person_name.toLowerCase().includes(person) || (digits.length >= 7 && (due.person_phone ?? "").endsWith(digits.slice(-10))));
}

async function save(db: Admin, due: Due, patch: Partial<Due>): Promise<Due | null> {
  const { data } = await db
    .from(TABLE)
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", due.id)
    .eq("updated_at", due.updated_at)
    .select("*")
    .maybeSingle();
  return data ? readRow(data) : null;
}

/** A payment against it: a confirmed transfer, or cash the owner took. Paid in full closes it. */
export async function recordPayment(
  db: Admin,
  due: Due,
  payment: { amount: number; via: DuePayment["via"]; reference?: string | null; note?: string | null },
): Promise<{ ok: true; due: Due } | { ok: false; message: string }> {
  const amount = money(payment.amount);
  if (!(amount > 0 && amount <= MAX_AMOUNT)) return { ok: false, message: "The amount is not valid." };
  if (due.status === "cancelled" || due.status === "declined") return { ok: false, message: `${due.number} was ${due.status}.` };
  if (payment.reference && due.payments.some((existing) => existing.reference === payment.reference)) return { ok: true, due };
  // A payment on a quote means it was agreed: it becomes an invoice.
  const agreed = due.kind === "quote" ? await accept(db, due) : due;
  if (!agreed) return { ok: false, message: "It changed meanwhile; try again." };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = attempt === 0 ? agreed : await readDue(db, due.project_id, due.id);
    if (!current) break;
    const paid = money(current.paid + amount);
    const saved = await save(db, current, {
      paid,
      payments: [...current.payments, { amount, at: new Date().toISOString(), via: payment.via, reference: payment.reference ?? null, note: payment.note?.slice(0, 300) ?? null }],
      status: paid >= current.total ? "paid" : "open",
    });
    if (saved) return { ok: true, due: saved };
  }
  return { ok: false, message: "It could not be saved just now." };
}

async function accept(db: Admin, due: Due): Promise<Due | null> {
  if (due.kind !== "quote") return due;
  const number = await nextNumber(db, due.project_id, "invoice");
  return save(db, due, { kind: "invoice", number, status: "open", accepted_at: new Date().toISOString() });
}

/** The person said yes to the quote: it is owed now, as an invoice. */
export async function acceptQuote(db: Admin, due: Due): Promise<{ ok: true; due: Due } | { ok: false; message: string }> {
  if (due.kind !== "quote" || due.status !== "quote") return { ok: false, message: `${due.number} is not a quote waiting for an answer.` };
  const accepted = await accept(db, due);
  return accepted ? { ok: true, due: accepted } : { ok: false, message: "It changed meanwhile; try again." };
}

export async function closeDue(db: Admin, due: Due, as: "declined" | "cancelled"): Promise<{ ok: true; due: Due } | { ok: false; message: string }> {
  if (as === "declined" && due.status !== "quote") return { ok: false, message: `${due.number} is not a quote waiting for an answer.` };
  if (as === "cancelled" && (due.status === "paid" || due.status === "cancelled")) return { ok: false, message: `${due.number} is already ${due.status}.` };
  const saved = await save(db, due, { status: as });
  return saved ? { ok: true, due: saved } : { ok: false, message: "It changed meanwhile; try again." };
}

/** Every invoice that has had a payment, however old (for the month's figures). */
export async function duesWithPayments(db: Admin, projectId: string): Promise<Due[]> {
  const { data } = await db.from(TABLE).select("*").eq("project_id", projectId).gt("paid", 0).limit(5000);
  return (data ?? []).map(readRow);
}

/** Owed in total, and by how many, in the business's money; overdue by the business's own day. */
export async function owedSummary(db: Admin, projectId: string, timeZone?: string): Promise<{ owed: number; invoices: number; overdue: number; currency: string }> {
  const { data } = await db.from(TABLE).select("*").eq("project_id", projectId).eq("status", "open").limit(5000);
  const open = (data ?? []).map(readRow);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return {
    owed: money(open.reduce((sum, due) => sum + balanceOf(due), 0)),
    invoices: open.length,
    overdue: open.filter((due) => due.due_on && due.due_on < today).length,
    currency: open[0]?.currency ?? "NGN",
  };
}

/** The document's public address. */
export async function dueLink(due: Pick<Due, "share_token">): Promise<string> {
  const { getMainSiteUrl } = await import("@/lib/main-site-url");
  return `${new URL(getMainSiteUrl("/")).origin}/d/${due.share_token}`;
}

/** A confirmed transfer that pays toward a due (its order is DUE-<id>): recorded against it. */
export async function payDueByTransfer(db: Admin, projectId: string, orderId: string, transfer: { amount: number; reference: string }): Promise<void> {
  const id = orderId.slice(4);
  const due = await readDue(db, projectId, id);
  if (!due) return;
  await recordPayment(db, due, { amount: transfer.amount, via: "transfer", reference: transfer.reference });
}

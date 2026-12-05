import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * What a business spends, and its month: what came in (confirmed payments only, as Studio's Money
 * counts them, plus cash recorded against invoices), what went out, what is left, and what it is
 * still owed. In the business's own time zone and money.
 */

const TABLE = "studio_expenses";
const MAX_AMOUNT = 1_000_000_000;
export const EXPENSE_CATEGORIES = ["stock", "rent", "wages", "transport", "utilities", "data and airtime", "equipment", "marketing", "fees", "tax", "other"] as const;

export type Expense = { id: string; amount: number; currency: string; title: string; category: string; spent_on: string; via: string; note: string | null; created_at: string };

const money = (value: unknown) => Math.round(Number(value) * 100) / 100;

export function readCategory(value: unknown): string {
  const said = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (EXPENSE_CATEGORIES as readonly string[]).includes(said) ? said : "other";
}

export async function addExpense(
  db: Admin,
  input: { projectId: string; amount: number; title: string; category?: unknown; spentOn?: string | null; via?: unknown; note?: string | null; currency?: string; createdBy?: string | null; today: string },
): Promise<{ ok: true; expense: Expense } | { ok: false; message: string }> {
  const amount = money(input.amount);
  if (!(amount > 0 && amount <= MAX_AMOUNT)) return { ok: false, message: "The amount is not valid." };
  const title = input.title.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!title) return { ok: false, message: "What was it for?" };
  const spentOn = input.spentOn && /^\d{4}-\d{2}-\d{2}$/.test(input.spentOn) ? input.spentOn : input.today;
  const via = input.via === "transfer" || input.via === "card" || input.via === "other" ? input.via : "cash";
  const { data, error } = await db
    .from(TABLE)
    .insert({
      project_id: input.projectId,
      amount,
      currency: (input.currency ?? "NGN").toUpperCase().slice(0, 3),
      title,
      category: readCategory(input.category),
      spent_on: spentOn,
      via,
      note: input.note?.trim().slice(0, 500) || null,
      created_by: input.createdBy ?? null,
    })
    .select("*")
    .single();
  if (error || !data) return { ok: false, message: "It could not be saved just now." };
  return { ok: true, expense: { ...(data as Expense), amount: money(data.amount) } };
}

export async function listExpenses(db: Admin, projectId: string, from: string, to: string): Promise<Expense[]> {
  const { data } = await db.from(TABLE).select("*").eq("project_id", projectId).gte("spent_on", from).lt("spent_on", to).order("spent_on", { ascending: false }).limit(1000);
  return ((data ?? []) as Expense[]).map((row) => ({ ...row, amount: money(row.amount) }));
}

export async function removeExpense(db: Admin, projectId: string, id: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  const { data } = await db.from(TABLE).delete().eq("project_id", projectId).eq("id", id).select("id");
  return Boolean(data?.length);
}

/** "2026-12" → its first day and the next month's, as dates. */
export function monthRange(month: string): { from: string; to: string } | null {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return null;
  const year = Number(match[1]);
  const index = Number(match[2]);
  if (index < 1 || index > 12) return null;
  const next = index === 12 ? `${year + 1}-01` : `${year}-${String(index + 1).padStart(2, "0")}`;
  return { from: `${month}-01`, to: `${next}-01` };
}

/** The month: in (confirmed only), out, what is left, and what is still owed, in the business's zone. */
export async function monthPicture(db: Admin, projectId: string, month: string) {
  const range = monthRange(month);
  if (!range) return null;
  const [{ paidThroughAssistant }, { businessTimeZone }, { localMidnight }, dues] = await Promise.all([
    import("@/lib/studio/earned"),
    import("@/lib/studio/business-zone"),
    import("@/lib/studio/time"),
    import("@/lib/studio/dues"),
  ]);
  const zone = await businessTimeZone(db, projectId);
  const [fromYear, fromMonth] = range.from.split("-").map(Number) as [number, number];
  const [toYear, toMonth] = range.to.split("-").map(Number) as [number, number];
  const start = localMidnight(zone, fromYear, fromMonth, 1).getTime();
  const end = localMidnight(zone, toYear, toMonth, 1).getTime();
  const within = (at: string) => {
    const time = Date.parse(at);
    return time >= start && time < end;
  };
  const [paid, invoices, allExpenses, owed] = await Promise.all([
    paidThroughAssistant(db, projectId),
    dues.duesWithPayments(db, projectId),
    listExpenses(db, projectId, range.from, range.to),
    dues.owedSummary(db, projectId, zone),
  ]);
  const expenses = allExpenses.filter((expense) => expense.currency === paid.currency);
  const confirmed = paid.paid.filter((entry) => within(entry.at));
  // Payments recorded on invoices, except transfers confirmed by their reference (counted above).
  const recorded = invoices
    .filter((due) => due.currency === paid.currency)
    .flatMap((due) => due.payments.filter((payment) => !(payment.via === "transfer" && payment.reference) && within(payment.at)).map((payment) => payment.amount));
  const moneyIn = money(confirmed.reduce((sum, entry) => sum + entry.amount, 0) + recorded.reduce((sum, amount) => sum + amount, 0));
  const moneyOut = money(expenses.reduce((sum, expense) => sum + expense.amount, 0));
  const byCategory = new Map<string, number>();
  for (const expense of expenses) byCategory.set(expense.category, money((byCategory.get(expense.category) ?? 0) + expense.amount));
  return {
    month,
    time_zone: zone,
    currency: paid.currency,
    money_in: moneyIn,
    payments: confirmed.length + recorded.length,
    money_out: moneyOut,
    left: money(moneyIn - moneyOut),
    spent_on: [...byCategory.entries()].sort((a, b) => b[1] - a[1]).map(([category, amount]) => ({ category, amount })),
    still_owed: owed,
    note: "In counts only payments confirmed by the owner (and cash they recorded), never what customers only said they sent.",
  };
}

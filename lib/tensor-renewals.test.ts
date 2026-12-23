import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ checkout: vi.fn(), charge: vi.fn(), getCharge: vi.fn(), getPayment: vi.fn(), email: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabaseAdmin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/tensor-billing-email", () => ({ sendTensorBillingEmail: m.email }));
vi.mock("@/lib/bachsClient", () => ({
  createCheckoutSession: m.checkout, chargeSavedCard: m.charge, getCharge: m.getCharge, getPayment: m.getPayment,
  createCustomer: vi.fn(), removePaymentMethod: vi.fn(),
}));

import { createSavingCheckout, handleBalanceTopup, handleRenewalCollection, handleTensorCardSaved, renewsBy, runRenewals, type RenewalRow } from "./tensor-renewals";

const NOW = Date.parse("2026-12-24T09:00:00Z");
const END = "2026-12-25T06:00:00.123456+00:00";
const plan = { code: "starter", name: "Starter", price_ngn_minor: 200_000, price_usd_minor: 200 };
const card: RenewalRow = {
  account_id: "acc", auto_renew: true, consented_at: "2026-11-25T00:00:00Z", customer_id: "cus", payment_method_id: "pm",
  card_brand: "visa", card_last4: "4242", card_currency: "NGN", noticed_for: null, noticed_at: null,
};
const none = { NGN: 0, USD: 0 };

/** The tables as given; every update and rpc is kept. */
function database(tables: Record<string, unknown[]>, rpcs: Record<string, unknown> = {}) {
  const updates: Array<{ table: string; values: Record<string, unknown> }> = [];
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const from = (table: string) => {
    const answer = { data: tables[table] ?? [], error: null, count: (tables[table] ?? []).length };
    const query: Record<string, unknown> = {};
    for (const step of ["select", "eq", "neq", "in", "is", "lt", "gte", "lte", "limit"]) query[step] = () => query;
    query.update = (values: Record<string, unknown>) => (updates.push({ table, values }), query);
    query.maybeSingle = async () => ({ data: answer.data[0] ?? null, error: null });
    query.then = (done: (value: unknown) => unknown) => Promise.resolve(answer).then(done);
    return query;
  };
  const rpc = async (name: string, args: Record<string, unknown>) => (calls.push({ name, args }), { data: rpcs[name] ?? null, error: null });
  return { admin: { from, rpc } as never, updates, calls };
}
const due = (row: Partial<RenewalRow> = {}, end = END) => ({
  tensor_renewals: [{ ...card, ...row }],
  basecode_billing_accounts: [{ id: "acc", user_id: "u", plan_code: "starter", entitlement_ends_at: end, team_plan_id: null }],
  basecode_plans: [plan],
});
const begun = { tensor_renewal_begin: { id: "r-1", plan: "starter", amount_minor: 200_000, currency: "NGN", customer_id: "cus", payment_method_id: "pm" }, tensor_renewal_settle: { changed: true, account_id: "acc" } };

describe("what a plan renews by", () => {
  it("takes the balance first, then the card, and neither once turned off", () => {
    expect(renewsBy(card, { NGN: 200_000, USD: 0 }, plan)).toMatchObject({ by: "balance", currency: "NGN" });
    expect(renewsBy(card, { NGN: 199_999, USD: 0 }, plan)).toMatchObject({ by: "card", last4: "4242", priceMinor: 200_000 });
    expect(renewsBy({ ...card, auto_renew: false }, { NGN: 900_000, USD: 0 }, plan)).toBeNull();
    expect(renewsBy({ ...card, payment_method_id: null }, none, plan)).toBeNull();
  });

  it("gives a card up after three tries, or one that no try will fix", () => {
    const failed = (code: string) => ({ for_end: END, status: "failed", failure_code: code });
    expect(renewsBy(card, none, plan, [failed("insufficient_funds")])).not.toBeNull();
    expect(renewsBy(card, none, plan, Array(3).fill(failed("insufficient_funds")))).toBeNull();
    expect(renewsBy(card, none, plan, [failed("expired_card")])).toBeNull();
    expect(renewsBy(card, none, plan, [failed("off_session_not_supported")])).toBeNull();
  });
});

describe("the hourly job", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    m.email.mockResolvedValue(true);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("says so three days before and charges nothing yet", async () => {
    const { admin, updates, calls } = database(due({}, "2026-12-27T06:00:00+00:00"), begun);
    const done = await runRenewals(admin, NOW);
    expect(m.email).toHaveBeenCalledWith("u", expect.objectContaining({ title: "Your Tensor Starter plan renews on 27 December", body: expect.stringContaining("₦2,000, plus the card fee, to your card ending 4242") }));
    expect(updates).toContainEqual({ table: "tensor_renewals", values: expect.objectContaining({ noticed_for: "2026-12-27T06:00:00+00:00" }) });
    expect(calls.map((call) => call.name)).not.toContain("tensor_renewal_begin");
    expect(done.handled.has("acc")).toBe(true);
  });

  it("charges the kept card on the last day, for the plan's price", async () => {
    m.charge.mockResolvedValue({ payment_id: "pay", status: "succeeded", amount: "2040.00", currency: "NGN" });
    const { admin, calls } = database(due({ noticed_for: END, noticed_at: "2026-12-22T06:00:00Z" }), begun);
    expect(await runRenewals(admin, NOW)).toMatchObject({ renewed: 1, failed: 0 });
    expect(m.charge).toHaveBeenCalledWith(expect.objectContaining({ customer: "cus", payment_method: "pm", amount: "2000.00", currency: "NGN" }));
    expect(calls).toContainEqual({ name: "tensor_renewal_settle", args: expect.objectContaining({ p_paid: true, p_amount_minor: 204_000 }) });
    expect(m.email).not.toHaveBeenCalled();
  });

  it("fails one Bachs refused, and leaves one it did not answer to be settled later", async () => {
    const tables = due({ noticed_for: END, noticed_at: "2026-12-22T06:00:00Z" });
    m.charge.mockRejectedValueOnce(new Error('Bachs API error 400: {"error_code":"OFF_SESSION_NOT_SUPPORTED"}'));
    const refused = database(tables, begun);
    expect(await runRenewals(refused.admin, NOW)).toMatchObject({ failed: 1 });
    expect(refused.calls).toContainEqual({ name: "tensor_renewal_settle", args: expect.objectContaining({ p_paid: false, p_failure_code: "off_session_not_supported" }) });
    for (const message of ["Bachs API error 502", "fetch failed"]) {
      m.charge.mockRejectedValueOnce(new Error(message));
      const unknown = database(tables, begun);
      expect(await runRenewals(unknown.admin, NOW)).toMatchObject({ renewed: 0, failed: 0 });
      expect(unknown.calls.map((call) => call.name)).not.toContain("tensor_renewal_settle");
    }
  });

  it("renews from the balance without touching the card", async () => {
    const { admin } = database(due({ noticed_for: END }), { tensor_plan_balance: 200_000, tensor_renew_from_balance: { renewed: true } });
    expect(await runRenewals(admin, NOW)).toMatchObject({ renewed: 1 });
    expect(m.charge).not.toHaveBeenCalled();
  });
});

describe("payments", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("opens the checkout without keeping a card when Bachs can't keep one, and only then", async () => {
    m.checkout.mockRejectedValueOnce(new Error('Bachs API error 400: {"error_code":"CHECKOUT_CANNOT_SAVE_PAYMENT_METHOD"}')).mockResolvedValueOnce({ checkout_id: "c" });
    await expect(createSavingCheckout({ success_url: "s" } as never)).resolves.toEqual({ checkout_id: "c" });
    expect(m.checkout.mock.calls[1][0]).not.toHaveProperty("save_payment_method");
    m.checkout.mockRejectedValueOnce(new Error("Bachs API error 500"));
    await expect(createSavingCheckout({} as never)).rejects.toThrow("500");
  });

  it("uses a saved card only from someone who was told", async () => {
    const saved = { customer_id: "cus", payment_method_id: "pm", card_last4: "4242" };
    const told = database({ basecode_billing_accounts: [{ id: "acc" }], tensor_renewals: [{ consented_at: "2026-12-24T00:00:00Z", consent_currency: "NGN" }] });
    expect(await handleTensorCardSaved(saved, told.admin)).toBe(true);
    expect(told.updates[0].values).toMatchObject({ auto_renew: true, payment_method_id: "pm", card_currency: "NGN" });
    const off = database({ basecode_billing_accounts: [{ id: "acc" }], tensor_renewals: [{ consented_at: "2026-12-24T00:00:00Z", consent_currency: "NGN", auto_renew: false, payment_method_id: "old" }] });
    await handleTensorCardSaved(saved, off.admin);
    expect(off.updates[0].values).toMatchObject({ auto_renew: false, payment_method_id: "pm" });
    const untold = database({ basecode_billing_accounts: [{ id: "acc" }] });
    expect(await handleTensorCardSaved(saved, untold.admin)).toBe(true);
    expect(untold.updates).toEqual([]);
  });

  it("adds to the balance only what Bachs says was paid in full", async () => {
    const topup = { id: "t", account_id: "acc", amount_minor: 600_000, currency: "NGN", status: "pending" };
    const event = { charge_id: "ch", metadata: { topup_id: "t" } } as never;
    m.getCharge.mockResolvedValueOnce({ charge_id: "ch", status: "succeeded", amount: "5000.00", currency: "NGN" });
    const short = database({ tensor_balance_topups: [topup] });
    await expect(handleBalanceTopup(event, short.admin)).rejects.toThrow("did not verify");
    expect(short.calls).toEqual([]);
    m.getCharge.mockResolvedValueOnce({ charge_id: "ch", status: "succeeded", amount: "6090.00", currency: "NGN" });
    const full = database({ tensor_balance_topups: [topup] });
    await handleBalanceTopup(event, full.admin);
    expect(full.calls).toEqual([{ name: "tensor_balance_topup_paid", args: { p_topup_id: "t", p_transaction_id: "ch" } }]);
  });

  it("leaves other payments alone, and grants a renewal only once Bachs confirms it", async () => {
    const db = database({ tensor_renewal_charges: [{ id: "r-1", amount_minor: 200_000, currency: "NGN", provider_payment_id: null }] }, begun);
    expect(await handleRenewalCollection({ metadata: { purchase_type: "tensor_pass" } } as never, true, db.admin)).toBe(false);
    const event = { charge_id: "ch", metadata: { purchase_type: "tensor_renewal", renewal_id: "r-1" } } as never;
    m.getCharge.mockResolvedValueOnce({ charge_id: "ch", status: "open" });
    await expect(handleRenewalCollection(event, true, db.admin)).rejects.toThrow("did not verify");
    expect(db.calls).toEqual([]);
  });
});

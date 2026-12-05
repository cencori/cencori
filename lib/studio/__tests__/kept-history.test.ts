import { describe, expect, it } from "vitest";
import { keepTransfers, type TransferEntry } from "@/lib/embedded/transfers";
import { stopOrStart } from "@/lib/studio/people";

const now = Date.parse("2026-12-05T12:00:00Z");
const day = 86_400_000;
const entry = (status: TransferEntry["status"], daysOld: number, n: number): TransferEntry => ({
  reference: `TRF-${n}`,
  amount: 1000,
  currency: "NGN",
  description: "x",
  agent_id: "a",
  conversation_id: null,
  customer: null,
  order_id: null,
  status,
  created_at: new Date(now - daysOld * day).toISOString(),
  claimed_at: null,
  paid_at: status === "paid" ? new Date(now - daysOld * day).toISOString() : null,
});

describe("the transfers kept", () => {
  it("lets a flood of fresh asks push out nothing that matters: a waiting claim and this year's payments stay", () => {
    const real = [entry("claimed", 3, 0), entry("paid", 20, 1)];
    const flood = Array.from({ length: 400 }, (_, n) => entry("awaiting", 10, n + 2));
    const kept = keepTransfers([...real, ...flood], now);
    expect(kept.length).toBe(300);
    expect(kept.map((item) => item.reference)).toEqual(expect.arrayContaining(["TRF-0", "TRF-1"]));
  });

  it("never drops a claim or a recent ask, even when that leaves more than it keeps", () => {
    const list = Array.from({ length: 310 }, (_, n) => entry(n % 2 ? "claimed" : "awaiting", 1, n));
    expect(keepTransfers(list, now).length).toBe(310);
  });

  it("drops cancelled ones first", () => {
    const list = [...Array.from({ length: 10 }, (_, n) => entry("cancelled", 1, n)), ...Array.from({ length: 300 }, (_, n) => entry("paid", 1, n + 10))];
    const kept = keepTransfers(list, now);
    expect(kept.length).toBe(300);
    expect(kept.every((item) => item.status === "paid")).toBe(true);
  });
});

describe("STOP, however it is written", () => {
  const stops = (text: string) => stopOrStart(text) === "stop";
  it("on its own", () => {
    for (const said of ["STOP", "Stop.", "stop!", "Stop please", "UNSUBSCRIBE"]) expect(stops(said)).toBe(true);
  });
  it("never inside a sentence", () => {
    for (const said of ["Don't stop the booking", "stop by on Friday?", "Can I stop by"]) expect(stops(said)).toBe(false);
  });
});

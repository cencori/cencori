// @vitest-environment node
import { describe, expect, it } from "vitest";

import { computeSheets, shownValue, type Sheet } from "@/lib/tensor-sheet-calc";
import { afterWriting, withLinks } from "@/lib/tensor-sheets";

const trial: Sheet = { name: "Trial balance", rows: [["Account", "Group", "Amount"], ["Sales", "Income", "83250000"], ["Rent", "Costs", "4120000"], ["Diesel", "Costs", "1233500"], ["Invoice no", "x", "10422"]] };
const link = (added: Sheet, before: Sheet[] = [trial]) => withLinks([...before, added], before);
const cells = (added: Sheet, before?: Sheet[]) => link(added, before).sheets.at(-1)!.rows;

describe("figures typed though the spreadsheet has them", () => {
  it("are linked to where the customer has them, by what the row says", () => {
    expect(cells({ name: "Income", rows: [["Sales", "83250000"], ["Less rent", "-4120000"], ["Profit", "=B1+B2"]] })).toEqual([["Sales", "='Trial balance'!C2"], ["Less rent", "=-'Trial balance'!C3"], ["Profit", "=B1+B2"]]);
  });
  it("are linked when they are a total worked out in the head", () => {
    expect(cells({ name: "Income", rows: [["Running costs", "5353500"]] })[0]![1]).toBe(`=SUMIFS('Trial balance'!$C$2:$C$5,'Trial balance'!$B$2:$B$5,"Costs")`);
    expect(cells({ name: "List", rows: [["One", "120.5"], ["Two", "300"], ["Total", "420.5"]] }, [])[2]![1]).toBe("=SUM(B1:B2)");
  });
  it("are looked up by name in a copied list, so sorting the first sheet moves nothing", () => {
    const invoices: Sheet = { name: "Invoices", rows: [["Invoice", "Customer", "Amount"], ...Array.from({ length: 9 }, (_, at) => [`INV-${at + 1}`, at % 2 ? "Ada" : "Musa", String(395_000 + at * 1_111)])] };
    const copied: Sheet = { name: "Unpaid", rows: [["Invoice", "Amount"], ...invoices.rows.slice(2, 9).map((row) => [row[0]!, row[2]!])] };
    const made = link(copied, [invoices]);
    expect(made.linked).toBe(7);
    expect(made.sheets[1]!.rows[1]).toEqual(["INV-2", "=INDEX(Invoices!$C$2:$C$10,MATCH($A2,Invoices!$A$2:$A$10,0))"]);
    const sorted = [{ ...invoices, rows: [invoices.rows[0]!, ...invoices.rows.slice(1).reverse()] }, made.sheets[1]!];
    expect(shownValue(computeSheets(sorted)[1]![1]![1])).toBe("396111");
    // Nothing in the rows to look them up by: left as a list is, typed.
    const unnamed: Sheet = { name: "Unpaid", rows: [["Customer", "Amount"], ...invoices.rows.slice(1, 9).map((row) => [row[1]!, row[2]!])] };
    expect(link(unnamed, [invoices]).linked).toBe(0);
  });
  it("stay typed when they feed the formula, are the same by chance, or were there already", () => {
    expect(link({ name: "Order", rows: [["Item", "Qty", "Price", "Total"], ["Rice", "1", "45250", "=B2*C2"], ["Beans", "2", "22625", "=B3*C3"]] }, []).linked).toBe(0);
    expect(link({ name: "Plan", rows: [["Year", "2026"], ["Budget for tables", "5000000"], ["Next", "=B2*1.1"], ["Ones", "100"], ["Twos", "200"], ["Threes", "300"]] }, [{ name: "Old", rows: [["Loan", "Sum"], ["Bank", "5000000"]] }]).linked).toBe(0);
    const mine = { name: "Mine", rows: [["Sales", "83250000"]] };
    expect(withLinks([trial, { name: "Mine", rows: [["Sales", "83250000"], ["Twice", "=B1*2"]] }], [trial, mine]).linked).toBe(0);
  });
  it("never add up a sheet into itself", () => {
    const own: Sheet = { name: "Own", rows: [["Item", "Group", "Sum"], ["a", "x", "1001.5"], ["b", "x", "2002.5"], ["c", "y", "77"]] };
    const made = withLinks([{ ...own, rows: [...own.rows, ["d", "z", "3081"]] }], [own]);
    expect(made.sheets[0]!.rows[4]![2]).toBe("3081");
  });
  it("inside a formula are told to the one who wrote it", () => {
    const added = { name: "Income", rows: [["Sales less rent", "=83250000-4120000"]] };
    expect((afterWriting([trial, added], [trial]) as { typed_in_formulas: string[] }).typed_in_formulas).toEqual(["Income!B1 has 83250000 typed in its formula, which is 'Trial balance'!C2", "Income!B1 has 4120000 typed in its formula, which is 'Trial balance'!C3"]);
  });
});

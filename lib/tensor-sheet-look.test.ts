// @vitest-environment node
import { describe, expect, it } from "vitest";

import { sheetLook } from "@/lib/tensor-sheet-look";
import { computeSheets } from "@/lib/tensor-sheet-calc";

const formatOf = (rows: string[][], cell: string) => {
  const sheet = { name: "Assets", rows };
  return sheetLook(sheet, computeSheets([sheet])[0]!, "₦").cells.get(cell)?.format ?? "";
};

describe("what a figure is shown as", () => {
  const rows = [["Asset", "Method", "Months", "Charge (₦)"], ["Van", "Reducing balance", "12", "250000"], ["Desk", "Straight line", "7", "9000"]];
  it("counts months, whatever the words beside them", () => {
    expect(formatOf(rows, "1:2")).not.toContain("₦");
    expect(formatOf(rows, "1:3")).toContain("₦");
  });
});

describe("a formula over a whole column held still", () => {
  it("is worked out, on the sheet it names", () => {
    const sheets = [
      { name: "Ledger", rows: [["Account", "Debit"], ["Sales", "5"], ["Rent", "7"], ["Sales", "11"]] },
      { name: "Totals", rows: [["Sales", "=SUMIF(Ledger!$A:$A,$A1,Ledger!$B:$B)", "=COUNTIF(Ledger!$A:$A,$A1)"]] },
    ];
    expect(computeSheets(sheets)[1]![0]!.slice(1)).toEqual([{ value: 16 }, { value: 2 }]);
  });
});

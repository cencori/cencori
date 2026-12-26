import ExcelJS from "exceljs";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabaseAdmin", () => ({ createAdminClient: vi.fn() }));

import { computeSheets, shownValue } from "@/lib/tensor-sheet-calc";
import { readCsv, readExcel, workbookWords } from "@/lib/tensor-sheet-import";
import { applyChanges, startedFrom } from "@/lib/tensor-sheets";

async function file(make: (book: ExcelJS.Workbook) => void): Promise<Uint8Array> {
  const book = new ExcelJS.Workbook();
  make(book);
  return new Uint8Array((await book.xlsx.writeBuffer()) as ArrayBuffer);
}

describe("an Excel file they sent", () => {
  it("opens with every sheet, its formulas, dates, percentages and words as they are", async () => {
    const bytes = await file((book) => {
      const sales = book.addWorksheet("Sales");
      sales.addRow(["Date", "Item", "Qty", "Price", "Total", "Code"]);
      sales.addRow([new Date(Date.UTC(2026, 2, 5)), "Rice", 2, 52000, { formula: "C2*D2", result: 104000 }, "007"]);
      sales.addRow([new Date(Date.UTC(2026, 2, 6)), { richText: [{ text: "Palm " }, { text: "oil" }] }, 3, 9500.5, { formula: "C3*D3", result: 28501.5 }, "=note"]);
      const sum = book.addWorksheet("Summary");
      sum.addRow(["Total", { formula: "SUM(Sales!E2:E3)", result: 132501.5 }]);
      sum.addRow(["VAT", 0.075]);
      sum.getCell("B2").numFmt = "0.0%";
      sum.addRow([]);
      sum.addRow(["Best", { formula: "_xlfn.XLOOKUP(MAX(Sales!E2:E3),Sales!E2:E3,Sales!B2:B3)", result: "Rice" }]);
    });
    const { sheets, fixed } = await readExcel(bytes);
    expect(fixed).toBe(0);
    expect(sheets[0]).toEqual({
      name: "Sales",
      rows: [["Date", "Item", "Qty", "Price", "Total", "Code"], ["2026-03-05", "Rice", "2", "52000", "=C2*D2", "'007"], ["2026-03-06", "Palm oil", "3", "9500.5", "=C3*D3", "'=note"]],
    });
    expect(sheets[1]!.rows).toEqual([["Total", "=SUM(Sales!E2:E3)"], ["VAT", "7.5%"], [], ["Best", "=XLOOKUP(MAX(Sales!E2:E3),Sales!E2:E3,Sales!B2:B3)"]]);
    expect(shownValue(computeSheets(sheets)[1]![3]![1])).toBe("Rice");
  });

  it("keeps Excel's figure where Tensor would come to another, and leaves what uses it a formula", async () => {
    const bytes = await file((book) => {
      const page = book.addWorksheet("S");
      page.addRow([{ formula: "BESSELNOPE(1)", result: 12 }, { formula: "A1*2", result: 24 }, { formula: "[1]Other!A1", result: 5 }, { formula: "B1+C1", result: 29 }]);
    });
    const { sheets, fixed } = await readExcel(bytes);
    expect(sheets[0]!.rows[0]).toEqual(["12", "=A1*2", "5", "=B1+C1"]);
    expect(fixed).toBe(2);
    expect(computeSheets(sheets)[0]![0]!.map(shownValue)).toEqual(["12", "24", "5", "29"]);
  });

  it("says so when it cannot be opened", async () => {
    await expect(readExcel(new TextEncoder().encode("not a workbook at all, only words"))).rejects.toThrow(/not an Excel file/);
  });

  it("reads to Tensor with a long sheet's totals over all its rows", async () => {
    const rows = [["Item", "Amount"], ...Array.from({ length: 5_000 }, (_, i) => [`Sale ${i + 1}`, String(i + 1)])];
    const words = workbookWords([{ name: "Sales", rows }], 6_000);
    expect(words.length).toBeLessThanOrEqual(6_000);
    expect(words).toContain('Sheet "Sales": 5001 rows');
    expect(words).toContain("B (Amount): 5000 figures, sum 12502500, average 2500.5, lowest 1, highest 5000");
    expect(words).toContain("5001: Sale 5000 | 5000");
  });

  it("is added to, and never written over", () => {
    const sent = [{ name: "Sales", rows: [["Rice", "2"], ["Oil", "3"]] }];
    const made = startedFrom(sent, [{ name: "Summary", rows: [["Total", "=SUM(Sales!B1:B2)"]] }], [{ sheet: "Sales", cell: "B1", value: "5" }]);
    expect(made.map((sheet) => sheet.name)).toEqual(["Sales", "Summary"]);
    expect(shownValue(computeSheets(made)[1]![0]![1])).toBe("8");
    // A change that does not say where, with two sheets, never lands on theirs.
    expect(() => applyChanges(made, [{ cell: "B1", value: "9" }])).toThrow(/Nothing was changed.*must name its sheet/);
    expect(applyChanges(sent, [{ cell: "B1", value: "9" }])[0]!.rows[0]).toEqual(["Rice", "9"]);
    expect(() => startedFrom(sent, [{ name: "sales", rows: [["x"]] }], undefined)).toThrow(/already has a sheet/);
  });
});

describe("a CSV they sent", () => {
  it("is values only, with quotes, separators and leading noughts kept", () => {
    const read = readCsv('\uFEFFName;Phone;Paid\r\n"Ada; ""A""";0803;1,500\r\n=1+1;+234;\r\n', "people.csv");
    expect(read.sheets).toEqual([{ name: "people", rows: [["Name", "Phone", "Paid"], ['Ada; "A"', "'0803", "1,500"], ["'=1+1", "+234", ""]] }]);
  });
});

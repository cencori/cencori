import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { cellName, columnName, computeSheets, literal, parseCell, shownValue, type Sheet } from "@/lib/tensor-sheet-calc";
import {
  applyChanges,
  cleanSheetName,
  cleanSheets,
  formulaProblems,
  sheetCsv,
  SheetError,
  spreadsheetForBot,
  spreadsheetJson,
  spreadsheetsLine,
  spreadsheetXlsx,
  type TensorSpreadsheet,
} from "@/lib/tensor-sheets";

const shown = (sheets: Sheet[]) => computeSheets(sheets).map((rows) => rows.map((row) => row.map(shownValue)));

const book = (sheets: Sheet[]): TensorSpreadsheet => ({
  id: "6f1c1f9e-1111-4c4c-8888-000000000001",
  user_id: "u",
  bot_id: null,
  chat_id: null,
  title: "Shop budget",
  sheets,
  created_at: "2026-12-14T00:00:00Z",
  updated_at: "2026-12-14T00:00:00Z",
});

describe("cells", () => {
  it("names columns and cells as a spreadsheet does", () => {
    expect([0, 25, 26, 51].map(columnName)).toEqual(["A", "Z", "AA", "AZ"]);
    expect(cellName(1, 2)).toBe("C2");
    expect(parseCell("c2")).toEqual({ row: 1, col: 2 });
    expect(parseCell("AZ10")).toEqual({ row: 9, col: 51 });
    expect(parseCell("B0")).toBeNull();
    expect(parseCell("2B")).toBeNull();
  });

  it("reads what was typed as a number, TRUE/FALSE or words", () => {
    expect(literal("")).toBeNull();
    expect(literal("1500")).toBe(1500);
    expect(literal("1,200.5")).toBe(1200.5);
    expect(literal("-3")).toBe(-3);
    expect(literal("15%")).toBe(0.15);
    expect(literal("true")).toBe(true);
    expect(literal("'007")).toBe("007");
    expect(literal("12 bags")).toBe("12 bags");
    expect(literal("1,20")).toBe("1,20");
    expect(literal("₦500")).toBe("₦500");
  });
});

describe("formulas", () => {
  it("works out totals, other sheets and whole columns", () => {
    const sheets: Sheet[] = [
      { name: "Sales", rows: [["Item", "Qty", "Price", "Total"], ["Rice", "2", "15000", "=B2*C2"], ["Oil", "3", "4,500", "=B3*C3"], ["", "", "Sum", "=SUM(D2:D3)"]] },
      { name: "My Costs", rows: [["Rent", "20000"], ["Net", "=Sales!D4-B1"], ["All", "=SUM(Sales!D:D)"]] },
    ];
    const out = shown(sheets);
    expect(out[0]![1]![3]).toBe("30000");
    expect(out[0]![3]![3]).toBe("43500");
    expect(out[1]![1]![1]).toBe("23500");
    expect(out[1]![2]![1]).toBe("87000");
  });

  it("says what went wrong as a spreadsheet does", () => {
    const out = shown([{ name: "S", rows: [["=1/0", "=A1+1", "=C1+1", "=XLOOKUP(1,A1,A1)", "=SUM(A1", "=IFERROR(A1,0)", "=Nope!A1"]] }]);
    expect(out[0]![0]).toEqual(["#DIV/0!", "#DIV/0!", "#REF!", "#NAME?", "#ERROR!", "0", "#REF!"]);
  });

  it("shows numbers without float noise, and words as typed", () => {
    expect(shown([{ name: "S", rows: [["=0.1+0.2", "=\"a\"&\"b\"", "=1>0", "=A9"]] }])[0]![0]).toEqual(["0.3", "ab", "TRUE", "0"]);
  });

  it("follows a long running balance without running out of stack", () => {
    const rows = Array.from({ length: 2000 }, (_, r) => ["1", r === 0 ? "=A1" : `=B${r}+A${r + 1}`]);
    expect(shown([{ name: "S", rows }])[0]![1999]![1]).toBe("2000");
  });
});

describe("spreadsheets", () => {
  it("keeps sheets tidy: typed cells, no empty ends, unique Excel names", () => {
    const sheets = cleanSheets([
      { name: "Sales: 2026", rows: [[1, true, null, ""], [], ["", ""]] },
      { name: "sales  2026", rows: [] },
      { rows: [["x"]] },
    ]);
    expect(sheets).toEqual([
      { name: "Sales 2026", rows: [["1", "TRUE"]] },
      { name: "sales 2026 (2)", rows: [] },
      { name: "Sheet3", rows: [["x"]] },
    ]);
    expect(cleanSheetName("a/b?c", "S")).toBe("a b c");
    expect(cleanSheetName("x".repeat(40), "S")).toHaveLength(31);
  });

  it("refuses what is beyond a spreadsheet's limits, saying which", () => {
    expect(() => cleanSheets([])).toThrow(SheetError);
    expect(() => cleanSheets(Array.from({ length: 11 }, () => ({ rows: [] })))).toThrow(/at most 10 sheets/);
    expect(() => cleanSheets([{ name: "S", rows: Array.from({ length: 2001 }, () => []) }])).toThrow(/2,000 rows/);
    expect(() => cleanSheets([{ name: "S", rows: [Array.from({ length: 53 }, () => "x")] }])).toThrow(/A to AZ/);
    expect(() => cleanSheets([{ name: "S", rows: [[{ a: 1 }]] }])).toThrow(/S!A1/);
  });

  it("changes a few cells, adding a sheet named that is not there yet", () => {
    const before = cleanSheets([{ name: "Sales", rows: [["a", "b"]] }]);
    const after = applyChanges(before, [
      { cell: "b1", value: "B" },
      { cell: "C3", value: "=1+1" },
      { sheet: "Notes", cell: "A1", value: "hi" },
    ]);
    expect(after).toEqual([
      { name: "Sales", rows: [["a", "B"], [], ["", "", "=1+1"]] },
      { name: "Notes", rows: [["hi"]] },
    ]);
    expect(before[0]!.rows[0]).toEqual(["a", "b"]);
    expect(() => applyChanges(before, [{ cell: "ZZZ1", value: "x" }])).toThrow(/is not a cell/);
    expect(() => applyChanges(before, [{ cell: "BA1", value: "x" }])).toThrow(/beyond/);
  });

  it("tells the bot which formulas came to errors, and what each came to when it reads", () => {
    const sheet = book([{ name: "S", rows: [["4", "0", "=A1/B1", "=A1*2"]] }]);
    expect(formulaProblems(sheet.sheets)).toEqual(["S!C1 =A1/B1 is #DIV/0!"]);
    expect(spreadsheetForBot(sheet).sheets[0]).toEqual({ name: "S", rows: [["4", "0", "=A1/B1", "=A1*2"]], formula_results: { C1: "#DIV/0!", D1: "8" } });
    expect(spreadsheetJson(sheet).values).toEqual([[["4", "0", "#DIV/0!", "8"]]]);
    expect(spreadsheetsLine([sheet])).toContain('"Shop budget" (spreadsheet 6f1c1f9e-1111-4c4c-8888-000000000001)');
  });

  it("writes one sheet as CSV, as shown, quoted where needed and safe to open", () => {
    const csv = sheetCsv(book([{ name: "S", rows: [["Item", "Note", "Total"], ["Rice, long", "=cmd|' /C calc'!A0", "=2*3"], ["'=HYPERLINK(1)", 'say "hi"', "-4"]] }]), 0);
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv.slice(1).split("\r\n")).toEqual(["Item,Note,Total", '"Rice, long",#ERROR!,6', `'=HYPERLINK(1),"say ""hi""",-4`, ""]);
    expect(() => sheetCsv(book([{ name: "S", rows: [] }]), 3)).toThrow(SheetError);
  });

  it("writes an Excel file that keeps formulas, with their results", async () => {
    const file = await spreadsheetXlsx(book([
      { name: "Sales", rows: [["Item", "Total"], ["Rice", "30000"], ["Share", "15%"], ["Sum", "=SUM(B2:B2)"]] },
      { name: "Other", rows: [["=Sales!B4*2"]] },
    ]));
    const read = new ExcelJS.Workbook();
    await read.xlsx.load(file as unknown as ArrayBuffer);
    const sales = read.getWorksheet("Sales")!;
    expect(sales.getCell("B2").value).toBe(30000);
    expect(sales.getCell("B3").value).toBe(0.15);
    expect(sales.getCell("B3").numFmt).toBe("0.##%");
    expect(sales.getCell("B4").value).toMatchObject({ formula: "SUM(B2:B2)", result: 30000 });
    expect(read.getWorksheet("Other")!.getCell("A1").value).toMatchObject({ formula: "Sales!B4*2", result: 60000 });
  });
});

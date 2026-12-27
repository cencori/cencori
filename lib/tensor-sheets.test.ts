import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { cellName, columnName, computeSheets, literal, parseCell, shownValue, type Sheet } from "@/lib/tensor-sheet-calc";
import {
  afterWriting,
  emptyCellsUsed,
  excelFormula,
  workedOut,
  applyChanges,
  cellsWritten,
  filled,
  movedFormula,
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
    const out = shown([{ name: "S", rows: [["=1/0", "=A1+1", "=C1+1", "=MADEUP(1,A1)", "=SUM(A1", "=IFERROR(A1,0)", "=Nope!A1"]] }]);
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

describe("formulas as Excel has them", () => {
  const data = [
    ["Item", "Month", "Qty", "Price"],
    ["Rice", "Jan", "10", "5"],
    ["Oil", "Jan", "20", "7.5"],
    ["Rice", "Feb", "30", "5"],
    ["Beans", "Feb", "", "2"],
  ];
  const of = (formula: string) => shownValue(computeSheets([{ name: "D", rows: data }, { name: "S", rows: [[formula]] }])[1]![0]![0]);
  it.each([
    ["=MAX(D!C2:C5)", "30"],
    ["=MIN(D!C2:C5)", "10"],
    ["=MEDIAN(D!C2:C5)", "20"],
    ["=LARGE(D!C2:C5,2)", "20"],
    ["=SMALL(D!C2:C5,1)", "10"],
    ["=RANK(20,D!C2:C5)", "2"],
    ["=COUNT(D!C2:C5)", "3"],
    ["=COUNTA(D!A1:A5)", "5"],
    ["=COUNTBLANK(D!C2:C5)", "1"],
    ["=COUNTIF(D!A2:A5,\"rice\")", "2"],
    ["=COUNTIF(D!A2:A5,\"*i*\")", "3"],
    ["=COUNTIF(D!C2:C5,\">=20\")", "2"],
    ["=COUNTIFS(D!A2:A5,\"Rice\",D!B2:B5,\"Feb\")", "1"],
    ["=SUMIF(D!A2:A5,\"Rice\",D!C2:C5)", "40"],
    ["=SUMIFS(D!C2:C5,D!A2:A5,\"Rice\",D!B2:B5,\"Jan\")", "10"],
    ["=SUMIFS(D!C2:C5,D!A2:A5,\"<>Rice\")", "20"],
    ["=AVERAGEIFS(D!C2:C5,D!A2:A5,\"Rice\")", "20"],
    ["=MAXIFS(D!C2:C5,D!B2:B5,\"Jan\")", "20"],
    ["=SUMPRODUCT(D!C2:C5,D!D2:D5)", "350"],
    ["=SUBTOTAL(9,D!C2:C5)", "60"],
    ["=INDEX(D!A2:A5,MATCH(MAX(D!C2:C5),D!C2:C5,0))", "Rice"],
    ["=MATCH(25,D!C2:C4,1)", "2"],
    ["=XLOOKUP(\"Oil\",D!A2:A5,D!D2:D5)", "7.5"],
    ["=XLOOKUP(\"Yam\",D!A2:A5,D!D2:D5,\"none\")", "none"],
    ["=VLOOKUP(\"oil\",D!A2:D5,4,FALSE)", "7.5"],
    ["=VLOOKUP(\"Yam\",D!A2:D5,4,FALSE)", "#N/A"],
    ["=IFERROR(VLOOKUP(\"Yam\",D!A2:D5,4,FALSE),\"-\")", "-"],
    ["=CHOOSE(2,\"a\",\"b\")", "b"],
    ["=SWITCH(2,1,\"one\",2,\"two\",\"other\")", "two"],
    ["=SUBSTITUTE(\"a-b-c\",\"-\",\"+\",2)", "a-b+c"],
    ["=TEXTJOIN(\", \",TRUE,D!A2:A4)", "Rice, Oil, Rice"],
    ["=ROUND(STDEV(2,4,4,4,5,5,7,9),4)", "2.1381"],
    ["=STDEV.P(2,4,4,4,5,5,7,9)", "2"],
    ["=PERCENTILE(D!C2:C4,0.25)", "15"],
    ["=INDEX(D!A2:D5,2,1)", "Oil"],
    ["=INDEX(D!A1:D1,3)", "Qty"],
    ["=SUM(INDEX(D!A2:D5,0,3))", "60"],
    ["=IF(D!A2=\"rice\",\"same\",\"not\")", "same"],
    ["=IF(D!C5>5,1,D!C3)", "20"],
    ["=IF(FALSE,1)", "FALSE"],
    ["=SUM(IF(D!A2:A5=\"Rice\",D!C2:C5,0))", "40"],
    ["=SUMPRODUCT((D!A2:A5=\"Rice\")*(D!B2:B5=\"Feb\")*D!C2:C5)", "30"],
    ["=SUMPRODUCT(--(D!A2:A5=\"Rice\"),D!C2:C5)", "40"],
    ["=SUM(D!C2:C4*D!D2:D4)", "350"],
    ["=\"2026-03-05\"-\"2026-03-01\"", "4"],
    ["=IF(\"2026-03-05\">DATE(2026,3,1),\"later\",\"before\")", "later"],
    ["=UPPER(\"ab\")&VALUE(\"1,200\")&TRIM(\" a  b \")", "AB1200a b"],
    // Money: Excel's own documented examples.
    ["=ROUND(PMT(0.08/12,10,10000),2)", "-1037.03"],
    ["=ROUND(PMT(0.02,12,-5000000),2)", "472797.98"],
    ["=ROUND(IPMT(0.1/12,1,36,8000),2)", "-66.67"],
    ["=ROUND(PPMT(0.1/12,1,24,2000),2)", "-75.62"],
    ["=ROUND(FV(0.06/12,10,-200,-500,1),2)", "2581.4"],
    ["=ROUND(PV(0.08/12,240,500),2)", "-59777.15"],
    ["=ROUND(NPER(0.01,-100,-1000,10000,1),2)", "59.67"],
    ["=ROUND(RATE(48,-200,8000),4)", "0.0077"],
    ["=ROUND(NPV(0.1,-10000,3000,4200,6800),2)", "1188.44"],
    ["=SLN(30000,7500,10)", "2250"],
  ])("%s is %s", (formula, wanted) => expect(of(formula)).toBe(wanted));

  it("finds a rate of return", () => {
    const rows = [["-70000"], ["12000"], ["15000"], ["18000"], ["21000"], ["26000"], ["=ROUND(IRR(A1:A6),4)"]];
    expect(shownValue(computeSheets([{ name: "S", rows }])[0]![6]![0])).toBe("0.0866");
  });

  it("counts dates typed as 2026-03-05 from a day", () => {
    const rows = [["2026-02-27", "1"], ["2026-03-05", "2"], ["2026-03-09", "4"], ['=SUMIFS(B1:B3,A1:A3,">="&DATE(2026,3,1))', '=COUNTIF(A1:A3,"<2026-03-06")']];
    expect(computeSheets([{ name: "S", rows }])[0]![3]!.map(shownValue)).toEqual(["6", "2"]);
  });

  it("names newer functions as Excel's files do, and leaves words alone", () => {
    expect(excelFormula('=IFERROR(XLOOKUP(A1,B:B,C:C),"IFS(x)")&MAXIFS(A1:A2,B1:B2,1)&SUMIFS(A1:A2,B1:B2,1)')).toBe('IFERROR(_xlfn.XLOOKUP(A1,B:B,C:C),"IFS(x)")&_xlfn.MAXIFS(A1:A2,B1:B2,1)&SUMIFS(A1:A2,B1:B2,1)');
  });

  it("tells its writer of a formula on an empty cell, and what each row came to", () => {
    const rows = [["Rate", "0.15"], [], ["Now", "=100/(1+B2)", '="B2 "&SUM(B1:B2)', "=SUM(C9:C10)"]];
    expect(emptyCellsUsed([{ name: "S", rows }])).toEqual(["S!B3 =100/(1+B2) uses B2, which is empty"]);
    expect(emptyCellsUsed([{ name: "S", rows: [["='My Plan'!$C$4"]] }, { name: "My Plan", rows: [] }])).toEqual(["S!A1 ='My Plan'!$C$4 uses My Plan!C4, which is empty"]);
    expect(workedOut([{ name: "S", rows }])).toContain("3: Now | 100 | B2 0.15 | 0");
    expect(afterWriting([{ name: "S", rows: [["only words"]] }])).toEqual({});
  });

  it("does not hide a broken cell in a total", () => {
    const rows = [["1"], ["=1/0"], ["=SUM(A1:A2)"], ["=MAX(A1:A2)"], ["=IFERROR(A3,0)"]];
    expect(computeSheets([{ name: "S", rows }])[0]!.map((row) => shownValue(row[0]))).toEqual(["1", "#DIV/0!", "#DIV/0!", "#DIV/0!", "0"]);
  });
});

describe("cells worked out in any order", () => {
  const column = (rows: string[][]) => computeSheets([{ name: "S", rows }])[0]!.map((row) => shownValue(row[0]));
  it("adds up formulas further down, and on later sheets", () => {
    expect(column([["=SUM(B1:B3)", "=1*1"], ["=A1*2", "=2*1"], ["", "=3*1"]]).slice(0, 2)).toEqual(["6", "12"]);
    const done = computeSheets([{ name: "Summary", rows: [["=SUM(Data!C1:C2)"], ["=IFERROR(A1/2,0)"]] }, { name: "Data", rows: [["2", "3", "=A1*B1"], ["4", "5", "=A2*B2"]] }]);
    expect(done[0]!.map((row) => shownValue(row[0]))).toEqual(["26", "13"]);
  });
  it("follows a long balance written from the bottom up", () => {
    expect(column([...Array.from({ length: 1_999 }, (_, r) => [`=A${r + 2}+1`]), ["1"]])[0]).toBe("2000");
  });
  it("is quick with a full sheet totalled from its first cell", () => {
    const rows = [["=SUM(A2:T2000)"], ...Array.from({ length: 1_999 }, () => Array.from({ length: 20 }, () => "=1+1"))];
    const started = Date.now();
    expect(column(rows)[0]).toBe("79960");
    expect(Date.now() - started).toBeLessThan(15_000);
  });
  it("says a circle is one, and only for its own cells", () => {
    expect(column([["=A2"], ["=A1"], ["=1+1"], ["=A4"]])).toEqual(["#REF!", "#REF!", "2", "#REF!"]);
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
    expect(() => cleanSheets(Array.from({ length: 31 }, () => ({ rows: [] })))).toThrow(/at most 30 sheets/);
    expect(() => cleanSheets([{ name: "S", rows: Array.from({ length: 25_001 }, () => []) }])).toThrow(/25,000 rows/);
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
    expect(spreadsheetForBot(sheet).sheets[0]).toEqual({ name: "S", rows_in_all: 1, rows: [["4", "0", "=A1/B1", "=A1*2"]], formula_results: { C1: "#DIV/0!", D1: "8" } });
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
    expect(sales.getCell("B3").numFmt).toBe("0%");
    expect(sales.getCell("B4").value).toMatchObject({ formula: "SUM(B2:B2)", result: 30000 });
    expect(read.getWorksheet("Other")!.getCell("A1").value).toMatchObject({ formula: "Sales!B4*2", result: 60000 });
  });
});

describe("a range through a function of one value", () => {
  const orders: Sheet = { name: "Orders", rows: [["Date", "Who", "Total"], ["2026-01-05", "Ada", "100"], ["2026-02-07", "Musa", "50"], ["2026-01-20", "ada", "25"]] };
  const comes = (formula: string) => shownValue(computeSheets([orders, { name: "S", rows: [[formula]] }])[1]![0]![0]);
  it("adds up by month, year and words, as Excel does", () => {
    expect(comes("=SUMPRODUCT((MONTH(Orders!A2:A4)=1)*Orders!C2:C4)")).toBe("125");
    expect(comes("=SUMPRODUCT(--(MONTH(Orders!$A$2:$A$4)=1))")).toBe("2");
    expect(comes("=SUMPRODUCT((YEAR(Orders!A2:A4)=2026)*(MONTH(Orders!A2:A4)=2)*Orders!C2:C4)")).toBe("50");
    expect(comes('=SUMPRODUCT(--(TEXT(Orders!A2:A4,"yyyy-mm")="2026-01"))')).toBe("2");
    expect(comes('=SUMPRODUCT((LEFT(TEXT(Orders!$A$2:$A$4,"yyyy-mm-dd"),7)="2026-01")*Orders!$C$2:$C$4)')).toBe("125");
    expect(comes("=SUMPRODUCT(1/COUNTIF(Orders!B2:B4,Orders!B2:B4))")).toBe("2");
    expect(comes("=SUMPRODUCT(ROUND(Orders!C2:C4/3,0))")).toBe("58");
    expect(comes('=TEXT(Orders!A2,"mmm yyyy")')).toBe("Jan 2026");
    expect(comes("=MONTH(Orders!A3)")).toBe("2");
  });
});

describe("filling across and down", () => {
  it("moves a formula's cells, except what $ holds, and leaves words, sheets and functions alone", () => {
    expect(movedFormula("=B4*$B$1+C$2-$D5", 1, 2)).toBe("=D5*$B$1+E$2-$D6");
    expect(movedFormula("=SUM(A1:B2)&\"A1\"&'Q1 A1'!B2&Q1!C3&LOG10(A1)", 1, 1)).toBe("=SUM(B2:C3)&\"A1\"&'Q1 A1'!C3&Q1!D4&LOG10(B2)");
    expect(movedFormula("=SUMIFS(Orders!C:C,Orders!$A:$A,A2)", 1, 1)).toBe("=SUMIFS(Orders!D:D,Orders!$A:$A,B3)");
    expect(movedFormula("=A1", -1, 0)).toBe("=#REF!");
  });
  it("writes a balance once and carries it on", () => {
    const [sheet] = filled([{ name: "Loan", rows: [["Rate", "0.1"], ["Month", "Balance"], ["1", "1000"], ["=A3+1", "=B3*(1+$B$1)"]] }], [{ from: "A4:B4", to: "A5:B14" }]);
    expect(sheet!.rows[13]).toEqual(["=A13+1", "=B13*(1+$B$1)"]);
    expect(shownValue(computeSheets([sheet!])[0]![13]![1])).toBe(String(Number((1000 * 1.1 ** 11).toPrecision(12))));
  });
  it("repeats a block, and keeps its source when the range takes it in", () => {
    expect(filled([{ name: "S", rows: [["1", "=A1*2"]] }], [{ from: "A1:B1", to: "A1:B3" }])[0]!.rows).toEqual([["1", "=A1*2"], ["1", "=A2*2"], ["1", "=A3*2"]]);
    expect(filled([{ name: "S", rows: [["=B1"], ["=B2+1"]] }], [{ from: "A1:A2", to: "A3:A6" }])[0]!.rows.map((row) => row[0])).toEqual(["=B1", "=B2+1", "=B3", "=B4+1", "=B5", "=B6+1"]);
  });
  it("never writes over a figure, and says what it needs", () => {
    const two: Sheet[] = [{ name: "Orders", rows: [["=B1", "5"], ["7"]] }, { name: "S", rows: [["x"]] }];
    expect(() => filled(two, [{ sheet: "Orders", from: "A1", to: "A2:A3" }])).toThrow(/Orders!A2 already holds "7"/);
    expect(() => filled(two, [{ from: "A1", to: "A3" }])).toThrow(/must name its sheet/);
    expect(() => filled(two, [{ sheet: "Orders", from: "D1", to: "D2" }])).toThrow(/nothing to fill from/);
    expect(() => filled(two, [{ sheet: "Orders", from: "A1", to: "A2:A30000" }])).toThrow(/beyond/);
    expect(two[0]!.rows).toEqual([["=B1", "5"], ["7"]]);
  });
});

it("quotes a sheet's name where a formula needs it", () => {
  const rows = [["=Loan terms!$B$1*2", "='Loan terms'!B1", "=\"Loan terms!B1\"", "=SUM(Loan terms!B1:B2)+Q1!A1", "Loan terms!B1"]];
  const [, sheet] = cleanSheets([{ name: "Loan terms", rows: [["x", "5"]] }, { name: "S", rows }, { name: "Q1", rows: [["1"]] }]);
  expect(sheet!.rows[0]).toEqual(["='Loan terms'!$B$1*2", "='Loan terms'!B1", "=\"Loan terms!B1\"", "=SUM('Loan terms'!B1:B2)+Q1!A1", "Loan terms!B1"]);
});

it("moves a total written under the first row to under the list, only on a sheet being written", () => {
  const made: Sheet[] = [{ name: "Loan", rows: [["Month", "Paid"], ["1", "5"], ["=A2+1", "=B2"], ["Total", "=SUM(B2:B6)"]] }];
  const fill = [{ from: "A3:B3", to: "A4:B6" }];
  const [sheet] = filled(made, fill, () => true);
  expect(computeSheets([sheet!])[0]!.map((row) => row.map(shownValue))).toEqual([["Month", "Paid"], ["1", "5"], ["2", "5"], ["3", "5"], ["4", "5"], ["5", "5"], ["Total", "25"]]);
  expect(() => filled(made, fill)).toThrow(/already holds "Total"/);
  const beside: Sheet[] = [{ name: "Loan", rows: [...made[0]!.rows.slice(0, 3), ["Total", "=SUM(B2:B6)", "", "Rate", "5"]] }];
  expect(() => filled(beside, fill, () => true)).toThrow(/already holds "Total"/);
});

it("names the cells a write changed, for the page to show them landing", () => {
  const before: Sheet[] = [{ name: "Orders", rows: [["a", "1"], ["b"]] }];
  expect(cellsWritten(before, [{ name: "Orders", rows: [["a", "2"], ["b"]] }, { name: "Summary", rows: [["x", "", "y"]] }])).toBe("0:0:1,1:0:0,1:0:2");
  expect(cellsWritten(before, before)).toBe("none");
});

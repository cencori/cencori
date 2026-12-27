// @vitest-environment node
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

import { dressed } from "@/lib/tensor-sheet-dress";
import { readExcel } from "@/lib/tensor-sheet-import";
import { spreadsheetXlsx, type TensorSpreadsheet } from "@/lib/tensor-sheets";

const made = async () =>
  new Uint8Array(
    await spreadsheetXlsx({
      id: "x", user_id: "u", bot_id: null, chat_id: null, title: "Sales (₦)", created_at: "", updated_at: "", source: null,
      sheets: [
        { name: "Sales", rows: [["Month", "Lagos", "Abuja"], ["Jan", "400", "650"], ["Feb", "900", "610"], ["Mar", "580", "570"], ["Total", "=SUM(B2:B4)", "=SUM(C2:C4)"]] },
        { name: "Notes", rows: [["Item"], ["Rice"]] },
      ],
    } as TensorSpreadsheet),
  );
const open = async (bytes: Uint8Array) => {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as never);
  return book;
};

describe("how a spreadsheet looks", () => {
  it("is changed in the file Tensor made, and the cells stay", async () => {
    const before = await made();
    const { bytes, charts, done, problems } = await dressed(before, [
      { do: "look", sheet: "Sales", cells: "A2:C2", bold: true, fill: "light green", color: "#f00", format: '"₦"#,##0.00' },
      { do: "freeze", sheet: "sales", rows: 1, columns: 1 },
      { do: "chart", sheet: "Sales", cells: "A1:C4", chart: "column", title: "Sales by city" },
      { do: "chart", sheet: "Sales", cells: "A1:B4", chart: "pie", title: "Lagos" },
      { do: "remove_chart", sheet: "Sales", title: "lagos" },
      { do: "filter", sheet: "Notes", cells: "A1" },
    ]);
    expect({ charts, done, problems }).toEqual({ charts: [{ sheet: "Sales", title: "Sales by city" }], done: 6, problems: [] });
    expect((await readExcel(bytes)).sheets).toEqual((await readExcel(before)).sheets);
    const page = (await open(bytes)).getWorksheet("Sales")!;
    expect(page.getCell("B2").font).toMatchObject({ bold: true, color: { argb: "FFFF0000" } });
    expect(page.getCell("B2").numFmt).toBe('"₦"#,##0.00');
    expect(page.views[0]).toMatchObject({ state: "frozen", xSplit: 1, ySplit: 1 });
  });

  it("sorts, and puts rows in with the formulas following", async () => {
    const { bytes, problems } = await dressed(await made(), [
      { do: "sort", sheet: "Sales", cells: "A1:C4", by: "B", descending: true },
      { do: "insert_rows", sheet: "Sales", cells: "2:3" },
    ]);
    expect(problems).toEqual([]);
    const { sheets } = await readExcel(bytes);
    expect(sheets[0]!.rows.map((row) => row.slice(0, 2))).toEqual([["Month", "Lagos"], [], [], ["Feb", "900"], ["Mar", "580"], ["Jan", "400"], ["Total", "=SUM(B4:B6)"]]);
  });

  it("says which could not be done, and does the rest", async () => {
    const { done, problems } = await dressed(await made(), [
      { do: "look", cells: "A1", bold: true },
      { do: "look", sheet: "Sales", cells: "A1", fill: "mauve" },
      { do: "chart", sheet: "Notes", cells: "A1:A2", chart: "line" },
      { do: "chart", sheet: "Sales", cells: "A1:C4", chart: "radar" },
      { do: "sing", sheet: "Sales" },
      { do: "width", sheet: "Sales", cells: "A:C" },
    ]);
    expect(done).toBe(1);
    expect(problems).toEqual([
      "1: Say which sheet.",
      "2: mauve is not a colour known here: give it as #RRGGBB.",
      "3: Choose cells with figures in them to make a chart.",
      "4: chart is one of area, bar, column, doughnut, line, pie, scatter.",
      "5: sing is not something that can be done to a spreadsheet's look.",
    ]);
  });
});

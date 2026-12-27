import { gzipSync } from "node:zlib";


import ExcelJS from "exceljs";
import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabaseAdmin", () => ({ createAdminClient: vi.fn() }));

import { intoTheirFile } from "@/lib/tensor-sheet-download";
import { readExcel } from "@/lib/tensor-sheet-import";
import { applyChanges, cleanSheets, spreadsheetXlsx, type TensorSpreadsheet } from "@/lib/tensor-sheets";

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** A file as a customer keeps one: dressed by hand, with a table, a dropdown, colour rules, formulas kept once, and a chart. */
export async function theirFile(): Promise<Uint8Array> {
  const book = new ExcelJS.Workbook();
  const page = book.addWorksheet("Orders", { views: [{ state: "frozen", ySplit: 1 }] });
  page.addRow(["Date", "Customer", "Qty", "Price", "Total", "Paid?"]);
  for (let i = 0; i < 6; i += 1) {
    page.addRow([new Date(Date.UTC(2026, 0, 5 + i)), ["Ada & Sons", "Musa", "Kola"][i % 3], i + 1, 1000 * (i + 1)]);
    page.getCell(`A${i + 2}`).numFmt = "dd/mm/yyyy";
    for (const col of ["D", "E"]) page.getCell(`${col}${i + 2}`).numFmt = '"₦"#,##0';
    page.getCell(`F${i + 2}`).value = i % 2 ? "Yes" : "No";
    page.getCell(`F${i + 2}`).dataValidation = { type: "list", allowBlank: true, formulae: ['"Yes,No"'] };
  }
  page.getCell("E2").value = { formula: "C2*D2", result: 1000, shareType: "shared", ref: "E2:E7" } as never;
  for (let r = 3; r <= 7; r += 1) page.getCell(`E${r}`).value = { sharedFormula: "E2", result: (r - 1) ** 2 * 1000 } as never;
  page.getRow(1).eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1B7F3B" } };
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, name: "Georgia", size: 12 };
  });
  page.getColumn(2).width = 27;
  page.getCell("E9").value = { formula: "SUM(E2:E7)", result: 91000 };
  page.getCell("E9").font = { bold: true, color: { argb: "FFC00000" } };
  page.addConditionalFormatting({ ref: "F2:F7", rules: [{ type: "cellIs", operator: "equal", priority: 1, formulae: ['"No"'], style: { font: { color: { argb: "FFFF0000" } } } }] });
  const stock = book.addWorksheet("Stock list");
  stock.addTable({ name: "Stock", ref: "A1", headerRow: true, columns: [{ name: "Item" }, { name: "Left" }], rows: [["Rice", 4], ["Beans", 9]] });
  const zip = await JSZip.loadAsync((await book.xlsx.writeBuffer()) as ArrayBuffer);
  const add = async (path: string, from: string, to: string) => zip.file(path, (await zip.file(path)!.async("string")).replace(from, to));
  zip.file("xl/charts/chart1.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:order val="0"/><c:cat><c:strRef><c:f>Orders!$B$2:$B$7</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Orders!$E$2:$E$7</c:f></c:numRef></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:crossAx val="1"/></c:valAx></c:plotArea></c:chart></c:chartSpace>`);
  zip.file("xl/drawings/drawing1.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:twoCellAnchor><xdr:from><xdr:col>7</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>13</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>14</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${REL}" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`);
  zip.file("xl/drawings/_rels/drawing1.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/chart" Target="../charts/chart1.xml"/></Relationships>`);
  zip.file("xl/worksheets/_rels/sheet1.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="${REL}/drawing" Target="../drawings/drawing1.xml"/></Relationships>`);
  await add("xl/worksheets/sheet1.xml", "</worksheet>", '<drawing r:id="rId9"/></worksheet>');
  await add("[Content_Types].xml", "</Types>", '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/><Override PartName="/xl/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/></Types>');
  return zip.generateAsync({ type: "uint8array" });
}

const open = async (bytes: Uint8Array | Buffer) => {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as never);
  return book;
};
const parts = async (bytes: Uint8Array | Buffer) => {
  const zip = await JSZip.loadAsync(bytes);
  return Object.fromEntries(await Promise.all(Object.keys(zip.files).filter((path) => !zip.files[path]!.dir).map(async (path) => [path, await zip.file(path)!.async("string")] as const)));
};

describe("a download of their own file", () => {
  it("opens on the sheet Tensor added, the only one chosen", async () => {
    const bytes = await theirFile();
    const sheets = cleanSheets((await readExcel(bytes)).sheets);
    const added = { name: "Summary", rows: [["Total"], ["=SUM(Orders!E2:E7)"]] };
    const chosen = async (file: Uint8Array) => {
      const now = await parts(file);
      const marked = Object.entries(now).filter(([path, xml]) => path.startsWith("xl/worksheets/sheet") && /tabSelected="1"/.test(xml));
      return { front: /activeTab="(\d+)"/.exec(now["xl/workbook.xml"]!)?.[1], marked: marked.map(([path]) => path) };
    };
    expect(await chosen((await intoTheirFile(bytes, "Orders", [...sheets, added]))!)).toEqual({ front: "2", marked: ["xl/worksheets/sheet3.xml"] });
    // As Excel saves one: the first sheet marked chosen, and one that never said how it was looked at.
    const zip = await JSZip.loadAsync(bytes);
    zip.file("xl/worksheets/sheet1.xml", (await zip.file("xl/worksheets/sheet1.xml")!.async("string")).replace("<sheetView ", '<sheetView tabSelected="1" '));
    zip.file("xl/workbook.xml", (await zip.file("xl/workbook.xml")!.async("string")).replace(/<bookViews>.*?<\/bookViews>/, ""));
    const saved = await zip.generateAsync({ type: "uint8array" });
    const file = (await intoTheirFile(saved, "Orders", [...sheets, added]))!;
    expect(await chosen(file)).toEqual({ front: "2", marked: ["xl/worksheets/sheet3.xml"] });
    expect((await open(file)).getWorksheet("Orders")!.getCell("B2").value).toBe("Ada & Sons");
    // Nothing added: left on the sheet they left it on.
    const same = await parts((await intoTheirFile(saved, "Orders", sheets))!);
    expect(same["xl/worksheets/sheet1.xml"]).toContain('tabSelected="1"');
  });

  it("changes only the cells that changed, and keeps all else as they sent it", async () => {
    const bytes = await theirFile();
    const sheets = cleanSheets((await readExcel(bytes)).sheets);
    const next = applyChanges([...sheets, { name: "Summary", rows: [["Sales summary (₦)"], [], ["Customer", "Sales"], ["Ada & Sons", "=SUMIFS(Orders!E2:E7,Orders!B2:B7,A4)"], ["Total", "=SUM(B4:B4)"]] }], [
      { sheet: "Orders", cell: "C2", value: "10" },
      { sheet: "Orders", cell: "E2", value: "=C2*D2*2" },
      { sheet: "Orders", cell: "A8", value: "2026-02-01" },
      { sheet: "Orders", cell: "D8", value: "7500" },
      { sheet: "Orders", cell: "G1", value: "Balance" },
      { sheet: "Orders", cell: "G2", value: '=IF(F2="No",E2,0)' },
      { sheet: "Stock list", cell: "B1", value: "In stock" },
    ]);
    const file = (await intoTheirFile(bytes, "Orders", next))!;
    expect(file).not.toBeNull();
    const [old, now] = await Promise.all([parts(bytes), parts(file)]);
    for (const path of ["xl/charts/chart1.xml", "xl/drawings/drawing1.xml", "xl/drawings/_rels/drawing1.xml.rels", "xl/worksheets/_rels/sheet1.xml.rels", "xl/theme/theme1.xml"]) expect(now[path]).toBe(old[path]);
    const after = (xml: string) => xml.slice(xml.indexOf("</sheetData>"));
    expect(after(now["xl/worksheets/sheet1.xml"]!)).toBe(after(old["xl/worksheets/sheet1.xml"]!));
    expect(now["xl/tables/table1.xml"]).toContain('name="In stock"');

    const orders = (await open(file)).getWorksheet("Orders")!;
    expect(orders.getCell("A1").fill).toMatchObject({ fgColor: { argb: "FF1B7F3B" } });
    expect(orders.getColumn(2).width).toBe(27);
    expect(orders.getCell("C2").value).toBe(10);
    expect(orders.getCell("E2").formula).toBe("C2*D2*2");
    // Kept once for the column until its first cell changed: each still works out its own row.
    expect(orders.getCell("E5").formula).toBe("C5*D5");
    expect(orders.getCell("E2").result).toBe(20000);
    expect(orders.getCell("E9").result).toBe(110000);
    // New cells are dressed as those around them.
    expect(orders.getCell("A8").value).toEqual(new Date(Date.UTC(2026, 1, 1)));
    expect(orders.getCell("A8").numFmt).toBe("dd/mm/yyyy");
    expect(orders.getCell("D8").numFmt).toBe('"₦"#,##0');
    expect(orders.getCell("G1").fill).toMatchObject({ fgColor: { argb: "FF1B7F3B" } });
    expect(orders.getCell("G2").font?.bold).toBeFalsy();
    expect(orders.getCell("F3").dataValidation).toMatchObject({ type: "list" });

    const summary = (await open(file)).getWorksheet("Summary")!;
    expect(summary.getCell("A1").font).toMatchObject({ bold: true, size: 14 });
    expect(summary.getCell("B4").numFmt).toBe('"₦"#,##0;-"₦"#,##0');
    expect(summary.getCell("B4").result).toBe(36000);
    expect(summary.getCell("B5").font?.bold).toBe(true);
    // And it opens here again as what it was saved from.
    expect(cleanSheets((await readExcel(file)).sheets)).toEqual(next);
  });

  it("is the very same sheets when nothing changed", async () => {
    const bytes = await theirFile();
    const file = (await intoTheirFile(bytes, "Orders", cleanSheets((await readExcel(bytes)).sheets)))!;
    const [old, now] = await Promise.all([parts(bytes), parts(file)]);
    for (const path of Object.keys(old).filter((one) => /worksheets|charts|drawings|tables|styles/.test(one))) expect(now[path]).toBe(old[path]);
  });

  it("follows a sheet renamed or taken out", async () => {
    const bytes = await theirFile();
    const [orders] = cleanSheets((await readExcel(bytes)).sheets);
    const file = (await intoTheirFile(bytes, "Orders", [{ ...orders!, name: "Sales 2026" }]))!;
    const now = await parts(file);
    expect((await open(file)).worksheets.map((page) => page.name)).toEqual(["Sales 2026"]);
    expect(now["xl/charts/chart1.xml"]).toContain("'Sales 2026'!$E$2:$E$7");
    expect(now["xl/worksheets/sheet2.xml"]).toBeUndefined();
    expect(now["[Content_Types].xml"]).not.toContain("sheet2.xml");
  });

  it("gives nothing for a file it cannot write into, so a new one is made", async () => {
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    expect(await intoTheirFile(new TextEncoder().encode("not a zip"), "x", [{ name: "S", rows: [["1"]] }])).toBeNull();
  });
});

describe("a spreadsheet Tensor made", () => {
  const made = async (title: string, rows: string[][]) => {
    const file = await spreadsheetXlsx({ title, sheets: [{ name: "Sheet", rows }] } as TensorSpreadsheet);
    return (await open(file)).getWorksheet("Sheet")!;
  };
  it("has money with its sign, percentages, real dates, headings and totals", async () => {
    const page = await made("Shop sales", [["Date", "Item", "Qty", "Price (₦)", "Sales", "% of total"], ["2026-03-05", "Rice", "2", "52000", "=C2*D2", "=E2/E4"], ["2026-03-06", "Beans", "1200", "38000", "=C3*D3", "=E3/E4"], ["Total", "", "=SUM(C2:C3)", "", "=SUM(E2:E3)", "=E4/E4"]]);
    expect(page.getCell("A2").value).toEqual(new Date(Date.UTC(2026, 2, 5)));
    expect(page.getCell("A2").numFmt).toBe("d mmm yyyy");
    expect(page.getCell("D2").numFmt).toBe('"₦"#,##0;-"₦"#,##0');
    expect(page.getCell("E4").numFmt).toBe('"₦"#,##0;-"₦"#,##0');
    expect(page.getCell("C2").numFmt).toBeFalsy();
    expect(page.getCell("C3").numFmt).toBe("#,##0");
    expect(page.getCell("F2").numFmt).toMatch(/^0(\.0+)?%$/);
    expect(page.getCell("A1").font?.bold).toBe(true);
    expect(page.getCell("E4").font?.bold).toBe(true);
    expect(page.getCell("D1").alignment?.horizontal).toBe("right");
  });
  it("leaves phone numbers, years, months and rates already in hundreds alone", async () => {
    const page = await made("Loan in naira", [["Phone", "Year", "Month", "Amount", "% paid"], ["8031419230", "2026", "12", "5000.5", "39.4"], ["8031419231", "2027", "13", "70", "=D3/D2*100"], ["Annual interest rate", "", "", "0.24"]]);
    expect(["A2", "B2", "C2"].map((cell) => page.getCell(cell).numFmt || "")).toEqual(["", "", ""]);
    expect(page.getCell("D2").numFmt).toBe('"₦"#,##0.00;-"₦"#,##0.00');
    expect(page.getCell("E2").numFmt).toBe("#,##0.00");
    expect(page.getCell("D4").numFmt).toBe("0%");
  });
  it("keeps dates as words where a formula takes them apart as words", async () => {
    const page = await made("x", [["Date", "Month"], ["2026-03-05", "=LEFT(A2,7)"]]);
    expect(page.getCell("A2").value).toBe("2026-03-05");
  });
});

describe("a long file with little changed in it", () => {
  const Ledger = [["Item", "Cost"], ...Array.from({ length: 50 }, (_, at) => [`Item ${at}`, String(at)])];
  const start = async () =>
    new Uint8Array(await spreadsheetXlsx({ id: "x", user_id: "u", bot_id: null, chat_id: null, title: "x", created_at: "", updated_at: "", source: null, sheets: [{ name: "Ledger", rows: Ledger }, { name: "Joe's sums", rows: [["Total", "=SUM(Ledger!B2:B51)"]] }, { name: "Notes", rows: [["Total twice", "='Joe''s sums'!B1*2"]] }] } as TensorSpreadsheet));

  it("leaves the sheets nothing changed in as they are, and gives the new one its figures", async () => {
    const bytes = await start();
    const { sheets } = await readExcel(bytes);
    const made = (await intoTheirFile(bytes, "x", cleanSheets([...sheets, { name: "New", rows: [["=Notes!B1+1"]] }])))!;
    const [was, now] = [await parts(bytes), await parts(made)];
    for (const n of [1, 2, 3]) expect(now[`xl/worksheets/sheet${n}.xml`]).toBe(was[`xl/worksheets/sheet${n}.xml`]);
    expect(now["xl/worksheets/sheet4.xml"]).toContain("<v>2451</v>");
  });

  it("gives every sheet that leads to a changed cell its new figure", async () => {
    const bytes = await start();
    const { sheets } = await readExcel(bytes);
    const packed = new Uint8Array(gzipSync(JSON.stringify({ sheets })));
    const next = applyChanges(cleanSheets(sheets), [{ sheet: "Ledger", cell: "B2", value: "1000" }]);
    for (const read of [undefined, packed]) {
      const book = await open((await intoTheirFile(bytes, "x", next, read))!);
      expect(book.getWorksheet("Joe's sums")!.getCell("B1").result).toBe(2225);
      expect(book.getWorksheet("Notes")!.getCell("B1").result).toBe(4450);
    }
  });

  it("reads the file itself when what was kept beside it is not of it", async () => {
    const bytes = await start();
    const { sheets } = await readExcel(bytes);
    const other = new Uint8Array(gzipSync(JSON.stringify({ sheets: [{ name: "Another", rows: [["1"]] }] })));
    for (const read of [other, new Uint8Array([1, 2, 3])]) {
      const book = await open((await intoTheirFile(bytes, "x", applyChanges(cleanSheets(sheets), [{ sheet: "Notes", cell: "A1", value: "Twice" }]), read))!);
      expect(book.worksheets.map((one) => one.name)).toEqual(["Ledger", "Joe's sums", "Notes"]);
      expect(book.getWorksheet("Notes")!.getCell("A1").text).toBe("Twice");
    }
  });
});

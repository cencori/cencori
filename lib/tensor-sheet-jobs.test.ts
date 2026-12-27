// @vitest-environment node
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sheetJob } from "@/lib/tensor-sheet-jobs";
import { cleanSheets, packed, SheetError, spreadsheetForBot, unpacked, type TensorSpreadsheet } from "@/lib/tensor-sheets";

const ROWS = 25_000 - 1;
const rows = [["Ref", "Account", "Amount", "Balance"], ...Array.from({ length: ROWS }, (_, n) => [`TRX${n + 1}`, n % 4 ? "Sales" : "Rent", String(n + 1), n ? `=D${n + 1}+C${n + 2}` : "=C2"])];
const sheets = [{ name: "Ledger", rows }, { name: "Summary", rows: [["Sales", "=SUMIF(Ledger!B:B,A1,Ledger!C:C)"]] }];
const book = { id: "x", title: "Ledger", sheets, user_id: "u", bot_id: null, chat_id: null, created_at: "", updated_at: "" } as TensorSpreadsheet;
const hadOne = existsSync(".sheet-worker/worker.mjs");
const sales = Array.from({ length: ROWS }, (_, n) => (n % 4 ? n + 1 : 0)).reduce((a, b) => a + b, 0);

beforeAll(() => {
  execFileSync("node", ["scripts/build-sheet-worker.mjs"]);
});
afterAll(() => {
  if (!hadOne) rmSync(".sheet-worker", { force: true, recursive: true });
});

describe("a long spreadsheet", () => {
  it("tells the bot only of what it wrote itself", async () => {
    const checked = await sheetJob("check", [...sheets, { name: "Totals", rows: [["All", "=SUM(Ledger!C:C)"], ["Gap", "=Ledger!Z9+1"]] }], sheets);
    expect(checked.came_to).toContain("[Totals]");
    expect(checked.came_to).not.toContain("[Ledger]");
    expect(checked.empty_cells_used).toEqual(["Totals!B2 =Ledger!Z9+1 uses Ledger!Z9, which is empty"]);
    // A row of a ledger with nothing in its credit column is as it should be.
    expect(await sheetJob("check", sheets, sheets)).not.toHaveProperty("empty_cells_used");
  });

  it("is kept packed, small enough for the table, and comes back as it was", async () => {
    const kept = await packed(cleanSheets(sheets));
    expect(JSON.stringify(kept).length).toBeLessThan(1_000_000);
    expect(Object.keys(kept[0] as object)).toEqual(["packed"]);
    expect(await unpacked(kept)).toEqual(sheets);
    // A short one stays as it always was.
    const short = [{ name: "S", rows: [["1"]] }];
    expect(await packed(short)).toEqual(short);
    expect(await unpacked(short)).toEqual(short);
  });

  it("is made, read, checked and formatted on its own thread, leaving the server free", async () => {
    let longest = 0;
    let before = performance.now();
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - before);
      before = performance.now();
    }, 10);
    const bytes = new Uint8Array(await sheetJob("make", book));
    const read = await sheetJob("read", "Ledger.xlsx", "", bytes);
    const checked = await sheetJob("check", sheets);
    const look = await sheetJob("dress", bytes, [{ do: "look", sheet: "Ledger", cells: "A1:D1", bold: true }]);
    clearInterval(beat);
    expect(read!.sheets[0]!.rows).toHaveLength(ROWS + 1);
    expect(read!.sheets[0]!.rows[ROWS]).toEqual(rows[ROWS]);
    expect(String(checked.came_to)).toContain(String(sales));
    expect(look.done).toBe(1);
    expect(longest).toBeLessThan(1_000);
  }, 60_000);

  it("takes changes into their own file", async () => {
    const theirs = new ExcelJS.Workbook();
    const page = theirs.addWorksheet("Ledger");
    for (const row of rows) page.addRow([row[0], row[1], row[2] === "Amount" ? "Amount" : Number(row[2])]);
    const bytes = new Uint8Array(await theirs.xlsx.writeBuffer());
    const read = await sheetJob("read", "a.xlsx", "", bytes);
    read!.sheets[0]!.rows[ROWS]![2] = "77";
    const out = await sheetJob("into", bytes, "a", read!.sheets);
    const again = await sheetJob("read", "a.xlsx", "", new Uint8Array(out!));
    expect(again!.sheets[0]!.rows[ROWS]).toEqual([`TRX${ROWS}`, rows[ROWS]![1], "77"]);
    expect(again!.sheets[0]!.rows).toHaveLength(ROWS + 1);
  }, 60_000);

  it("says what is wrong as it would without the thread", async () => {
    await expect(sheetJob("read", "a.xlsx", "", new Uint8Array(300_000))).rejects.toBeInstanceOf(SheetError);
    await expect(sheetJob("look", book, { sheet: "Nope" })).rejects.toThrow(/Its sheets: Ledger, Summary/);
  });

  it("is read a part at a time, by its real row numbers", () => {
    const [first] = spreadsheetForBot(book, { sheet: "ledger" }).sheets;
    expect(first).toMatchObject({ name: "Ledger", rows_in_all: ROWS + 1 });
    expect(first!.rows).toHaveLength(300);
    expect(first!.note).toContain("up to row 300");
    const [part] = spreadsheetForBot(book, { sheet: "Ledger", from: 15_000, to: 15_001 }).sheets;
    expect(part).toMatchObject({ headings: rows[0], rows: { 15000: rows[14_999], 15001: rows[15_000] } });
    expect(part).not.toHaveProperty("note");
    const [hit] = spreadsheetForBot(book, { sheet: "Ledger", find: "trx19998" }).sheets;
    expect(hit).toMatchObject({ rows: { 19999: rows[19_998] }, rows_found: 1 });
  });
});

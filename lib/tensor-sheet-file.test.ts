import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const files = new Map<string, Uint8Array>();
vi.mock("@/lib/storage/files", () => ({
  getFile: vi.fn(async (_bucket: string, key: string) => (files.has(key) ? new Response(files.get(key) as BodyInit) : null)),
  putFile: vi.fn(async (_bucket: string, key: string, bytes: Uint8Array) => {
    files.set(key, bytes);
    return { error: null };
  }),
  removeFiles: vi.fn(async (_bucket: string, keys: string[]) => keys.forEach((key) => files.delete(key))),
}));

import { keepSpreadsheetFile, makeAhead, openSpreadsheetFile } from "@/lib/tensor-sheet-file";
import { SheetMoved, spreadsheetFile, updateSpreadsheet, type TensorSpreadsheet } from "@/lib/tensor-sheets";

const ID = "6f1c1f9e-1111-4c4c-8888-000000000001";
let row: TensorSpreadsheet;
/** The one row, as the database would change it: only when every condition holds. */
const admin = {
  from: (table: string) => {
    if (table !== "tensor_sheets") throw new Error(`There is no table ${table}.`);
    let patch: Record<string, unknown> | null = null;
    const wanted: [string, unknown][] = [];
    const query = {
      select: () => query,
      update: (given: Record<string, unknown>) => {
        patch = given;
        return query;
      },
      eq: (column: string, value: unknown) => {
        wanted.push([column, value]);
        return query;
      },
      is: () => query,
      maybeSingle: async () => {
        if (!wanted.every(([column, value]) => (row as unknown as Record<string, unknown>)[column] === value)) return { data: null, error: null };
        if (patch) row = { ...row, ...patch };
        return { data: row, error: null };
      },
    };
    return query;
  },
} as never;

async function file(cells: Record<string, string | number>, bold = false): Promise<Uint8Array> {
  const book = new ExcelJS.Workbook();
  const page = book.addWorksheet("Shop");
  for (const [name, value] of Object.entries(cells)) page.getCell(name).value = value;
  if (bold) page.getCell("A1").font = { bold: true };
  return new Uint8Array(await book.xlsx.writeBuffer());
}
const open = async (bytes: Uint8Array | Buffer) => {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as never);
  return book.getWorksheet("Shop")!;
};

beforeEach(() => {
  files.clear();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-27T10:00:00Z") });
  row = { id: ID, user_id: "u", bot_id: null, chat_id: null, title: "Shop", sheets: [{ name: "Shop", rows: [["Item", "Cost"], ["Rice", "5"]] }], source: null, created_at: "2026-12-27T09:00:00Z", updated_at: "2026-12-27T09:00:00Z" } as TensorSpreadsheet;
});
const later = () => vi.setSystemTime(Date.now() + 1000);

describe("a spreadsheet kept as its Excel file", () => {
  it("is the editor's file from then on, with its cells for Tensor and Tensor's in it", async () => {
    const kept = await keepSpreadsheetFile(admin, "u", row, await file({ A1: "Item", B1: "Cost", A2: "Beans", B2: 7 }, true), row.updated_at);
    expect(kept.sheets).toEqual([{ name: "Shop", rows: [["Item", "Cost"], ["Beans", "7"]] }]);
    later();
    await updateSpreadsheet(admin, "u", ID, { sheets: [{ name: "Shop", rows: [["Item", "Cost"], ["Beans", "9"]] }] }, kept.updated_at);
    const page = await open((await spreadsheetFile(row)).bytes);
    expect(page.getCell("B2").value).toBe(9);
    expect(page.getCell("A1").font?.bold).toBe(true);
  });

  it("is refused when it was made from an older one, and keeps nothing of it", async () => {
    const was = row.updated_at;
    later();
    await updateSpreadsheet(admin, "u", ID, { sheets: [{ name: "Shop", rows: [["Tensor's"]] }] });
    await expect(keepSpreadsheetFile(admin, "u", row, await file({ A1: "Mine" }), was)).rejects.toBeInstanceOf(SheetMoved);
    // Changed between its being read and being kept.
    await expect(keepSpreadsheetFile(admin, "u", { ...row, updated_at: was }, await file({ A1: "Mine" }), was)).rejects.toBeInstanceOf(SheetMoved);
    expect(files.size).toBe(0);
    expect(row.sheets[0]!.rows).toEqual([["Tensor's"]]);
  });

  it("takes the place of its own last copy, never of the file they sent", async () => {
    files.set("chat/1/theirs.xlsx", await file({ A1: "Sent" }));
    row = { ...row, source: { key: "chat/1/theirs.xlsx", name: "theirs.xlsx" } };
    const first = await keepSpreadsheetFile(admin, "u", row, await file({ A1: "One" }), row.updated_at);
    later();
    await keepSpreadsheetFile(admin, "u", first, await file({ A1: "Two" }), first.updated_at);
    expect([...files.keys()].filter((key) => key.startsWith("sheets/"))).toEqual([row.source!.key]);
    expect(files.has("chat/1/theirs.xlsx")).toBe(true);
  });

  it("makes a long file Tensor changed once, for everybody who opens it", async () => {
    files.set("chat/1/theirs.xlsx", await file({ A1: "Sent" }, true));
    const rows = Array.from({ length: 2_100 }, (_, at) => [`Item ${at}`, String(at)]);
    row = { ...row, source: { key: "chat/1/theirs.xlsx", name: "theirs.xlsx" }, sheets: [{ name: "Shop", rows }] };
    const was = row.updated_at;
    const [one, two] = await Promise.all([openSpreadsheetFile(admin, row), openSpreadsheetFile(admin, row)]);
    expect(one).toBe(two);
    await vi.waitFor(() => expect(row.source!.key).toMatch(/^sheets\//));
    expect(row.updated_at).toBe(was);
    expect(files.has("chat/1/theirs.xlsx")).toBe(true);
    // Opened again: the very file, not another made the same.
    expect(Buffer.compare((await openSpreadsheetFile(admin, row)).bytes, Buffer.from(files.get(row.source!.key)!))).toBe(0);
    // Changed by Tensor again while it is being made: what was made of the old one is not kept.
    later();
    await updateSpreadsheet(admin, "u", ID, { sheets: [{ name: "Shop", rows: [...rows, ["More", "1"]] }] });
    const old = row;
    const making = openSpreadsheetFile(admin, old);
    later();
    await updateSpreadsheet(admin, "u", ID, { sheets: [{ name: "Shop", rows: [...rows, ["More", "2"]] }] });
    await making;
    await vi.waitFor(() => expect([...files.keys()].filter((key) => key.startsWith("sheets/"))).toEqual([old.source!.key, `${old.source!.key}.sheets.gz`]));
    expect((await open((await openSpreadsheetFile(admin, row)).bytes)).getCell("B2101").value).toBe(2);
  });

  it("is made ahead once Tensor has stopped changing it, not at every change", async () => {
    const { putFile } = await import("@/lib/storage/files");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: new Date("2026-12-27T10:00:00Z") });
    vi.mocked(putFile).mockClear();
    const rows = Array.from({ length: 2_100 }, (_, at) => [`Item ${at}`, String(at)]);
    for (const last of ["1", "2", "3"]) {
      row = { ...row, updated_at: new Date().toISOString(), sheets: [{ name: "Shop", rows: [...rows, ["Last", last]] }] };
      makeAhead(admin, row);
      vi.advanceTimersByTime(3_000);
    }
    expect(putFile).not.toHaveBeenCalled();
    vi.advanceTimersByTime(8_000);
    vi.useFakeTimers({ toFake: ["Date"] });
    await vi.waitFor(() => expect(row.source?.key).toMatch(/^sheets\//), 5_000);
    // One file, and what it holds beside it.
    expect(putFile).toHaveBeenCalledTimes(2);
    expect((await open(files.get(row.source!.key)!)).getCell("B2101").value).toBe(3);
  });

  it("goes on taking changes under a new name", async () => {
    const was = row.updated_at;
    later();
    await updateSpreadsheet(admin, "u", ID, { title: "Shop 2027" });
    expect(row.updated_at).toBe(was);
    await keepSpreadsheetFile(admin, "u", row, await file({ A1: "Mine" }), was);
    expect(row.title).toBe("Shop 2027");
  });

  it("is not made again without its looks when its file cannot be read", async () => {
    await keepSpreadsheetFile(admin, "u", row, await file({ A1: "Mine" }), row.updated_at);
    files.clear();
    await expect(spreadsheetFile(row)).rejects.toThrow("Try again shortly");
    await expect(keepSpreadsheetFile(admin, "u", row, new Uint8Array([1, 2, 3]), row.updated_at)).rejects.toThrow("not an Excel file");
  });

  it("is given out as it was kept while nothing changed, and with the change in it once something did", async () => {
    const kept = await keepSpreadsheetFile(admin, "u", row, await file({ A1: "Item", B1: 7 }, true), row.updated_at);
    const stored = files.get(row.source!.key)!;
    expect(Buffer.compare((await spreadsheetFile(row)).bytes, Buffer.from(stored))).toBe(0);
    // As the database says the same moment.
    row = { ...row, updated_at: row.updated_at.replace("Z", "+00:00") };
    expect(Buffer.compare((await spreadsheetFile(row)).bytes, Buffer.from(stored))).toBe(0);
    row = { ...row, updated_at: kept.updated_at };
    vi.setSystemTime(new Date("2026-12-27T10:05:00Z"));
    await updateSpreadsheet(admin, "u", ID, { sheets: [{ name: "Shop", rows: [["Item", "8"]] }] }, row.updated_at);
    const page = await open((await spreadsheetFile(row)).bytes);
    expect([page.getCell("B1").value, page.getCell("A1").font?.bold]).toEqual([8, true]);
  });
});

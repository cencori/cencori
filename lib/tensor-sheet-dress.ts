/**
 * What Tensor does to a spreadsheet besides its cells: how it looks, its charts, its order, its rows
 * and columns. Done inside the Excel file by the editor's own code (lib/tensor-workbook, copied from
 * the desktop app), so it is what a person's own click on the toolbar would have done, and all else
 * in the file stays.
 */
import type { createAdminClient } from "@/lib/supabaseAdmin";
import { keepSpreadsheetFile } from "@/lib/tensor-sheet-file";
import { sheetJob } from "@/lib/tensor-sheet-jobs";
import { readSpreadsheet, SheetError, SheetMoved, spreadsheetFile, type TensorSpreadsheet } from "@/lib/tensor-sheets";
import type { Sheet } from "@/lib/tensor-sheet-calc";
import type { Change } from "@/lib/tensor-workbook/change";
import type { Chart } from "@/lib/tensor-workbook/drawings";
import type { Workbook, WorkbookSheet } from "@/lib/tensor-workbook/workbook";

type Admin = ReturnType<typeof createAdminClient>;
type Engine = typeof import("@/lib/tensor-workbook/change");

export const MAX_DRESSINGS = 60;
const CHARTS = ["area", "bar", "column", "doughnut", "line", "pie", "scatter"] as const;
const BORDERS = ["all", "outside", "top", "bottom", "left", "right", "none"] as const;
/** The colours of the editor's own palette, by the names a model gives them. */
const COLORS: Record<string, string> = {
  black: "#000000", white: "#FFFFFF", grey: "#D9D9D9", gray: "#D9D9D9", red: "#C00000", orange: "#ED7D31", yellow: "#FFD966", green: "#548235", blue: "#2F5597", navy: "#1F3864",
  purple: "#7030A0", pink: "#F4B6C2", brown: "#833C0B", teal: "#1F7A7A", "light red": "#F8CBAD", "light orange": "#FCE4D6", "light yellow": "#FFF2CC", "light green": "#E2EFDA", "light blue": "#DDEBF7", "light grey": "#F2F2F2", "light gray": "#F2F2F2",
};

const oneOf = <T extends string>(value: unknown, list: readonly T[], what: string): T => {
  const wanted = String(value ?? "").trim().toLowerCase();
  const found = list.find((one) => one === wanted);
  if (!found) throw new SheetError(`${what} is one of ${list.join(", ")}.`);
  return found;
};
/** A colour, or null for none; undefined when it was not given. */
function colorOf(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const wanted = String(value).trim().toLowerCase();
  if (wanted === "none") return null;
  if (/^#[0-9a-f]{6}$/.test(wanted)) return wanted.toUpperCase();
  if (/^#[0-9a-f]{3}$/.test(wanted)) return `#${[...wanted.slice(1)].map((one) => one + one).join("")}`.toUpperCase();
  const named = COLORS[wanted];
  if (!named) throw new SheetError(`${String(value)} is not a colour known here: give it as #RRGGBB.`);
  return named;
}
const yes = (value: unknown): boolean | undefined => (value === undefined || value === null || value === "" ? undefined : value === true || value === "true");
const whole = (value: unknown, least: number, most: number): number | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  const count = Number(value);
  if (!Number.isFinite(count) || count < least || count > most) throw new SheetError(`${String(value)} is not a number from ${least} to ${most}.`);
  return count;
};
/** Only what was given: a look left out is left as it is. */
const given = <T extends object>(look: T): T => Object.fromEntries(Object.entries(look).filter(([, value]) => value !== undefined)) as T;

const chartsOf = (sheet: WorkbookSheet) => sheet.drawings.flatMap((one) => (one.kind === "chart" ? [one] : []));
const nameOf = ({ chart }: { chart: Chart }, at: number): string => String(chart.title?.kept?.[0] ?? "").trim() || `Chart ${at + 1}`;

/** One of the things asked for, as the editor makes it. */
function changeOf(engine: Engine, sheet: WorkbookSheet, ask: Record<string, unknown>): Change {
  const kind = String(ask.do ?? "").trim();
  const area = () => {
    const ref = String(ask.cells ?? "").trim().replace(/^.*!/, "").replaceAll("$", "").toUpperCase();
    const found = ref ? engine.areaOf(ref) : null;
    if (!found) throw new SheetError(`${kind} needs its cells, like A1:D1.`);
    return found;
  };
  const lines = (of: "columns" | "rows") => {
    const { bottom, left, right, top } = area();
    return of === "rows" ? { from: top, to: bottom } : { from: left, to: right };
  };
  switch (kind) {
    case "look": {
      const align = ask.align === undefined ? undefined : oneOf(ask.align, ["left", "center", "right"] as const, "align");
      const look = given({
        align,
        bold: yes(ask.bold),
        color: colorOf(ask.color),
        fill: colorOf(ask.fill),
        font: typeof ask.font === "string" && ask.font.trim() ? ask.font.trim().slice(0, 60) : undefined,
        format: typeof ask.format === "string" && ask.format.trim() ? ask.format.trim().slice(0, 120) : undefined,
        italic: yes(ask.italic),
        size: whole(ask.size, 1, 200),
        strike: yes(ask.strike),
        underline: yes(ask.underline),
        wrap: yes(ask.wrap),
      });
      if (!Object.keys(look).length) throw new SheetError("look needs something to change: bold, fill, color, size, align, format and so on.");
      return { area: area(), kind: "look", look };
    }
    case "borders":
      return { area: area(), color: colorOf(ask.color) ?? null, kind: "borders", line: "thin", which: ask.which === undefined ? "all" : oneOf(ask.which, BORDERS, "which") };
    case "clear_look":
      return { area: area(), kind: "clear", what: "look" };
    case "merge":
    case "unmerge":
      return { area: area(), kind };
    case "chart":
      return {
        area: area(),
        chart: oneOf(ask.chart, CHARTS, "chart"),
        kind: "chart",
        ...(yes(ask.stacked) ? { stack: "stacked" as const } : {}),
        ...(typeof ask.title === "string" && ask.title.trim() ? { title: ask.title.trim().slice(0, 200) } : {}),
      };
    case "remove_chart": {
      const wanted = String(ask.title ?? "").trim().toLowerCase();
      const charts = chartsOf(sheet);
      const found = charts.find((one, at) => nameOf(one, at).toLowerCase() === wanted) ?? (charts.length === 1 && !wanted ? charts[0] : undefined);
      if (!found?.pin) throw new SheetError(charts.length ? `There is no such chart there. There are: ${charts.map(nameOf).join(", ")}.` : "There is no chart on that sheet.");
      return { change: { as: "delete" }, kind: "drawing", pin: found.pin };
    }
    case "freeze":
      return { columns: whole(ask.columns, 0, 20) ?? 0, kind: "freeze", rows: whole(ask.rows, 0, 50) ?? 0 };
    case "filter":
      return { area: ask.cells === "none" ? null : engine.listOf(sheet, area()), kind: "filter" };
    case "sort": {
      const list = engine.listOf(sheet, area());
      const by = engine.areaOf(`${String(ask.by ?? "").trim().toUpperCase()}1`);
      if (!by || by.left < list.left || by.left > list.right) throw new SheetError("sort needs by: the letter of one of the columns it sorts.");
      return { area: list, by: [{ column: by.left, isDown: yes(ask.descending) ?? false }], hasHeading: engine.hasHeading(sheet, list), kind: "sort" };
    }
    case "width":
      return { ...lines("columns"), kind: "size", of: "columns", size: whole(ask.width, 10, 800) ?? "fit" };
    case "insert_rows":
    case "delete_rows":
    case "insert_columns":
    case "delete_columns": {
      const of = kind.endsWith("rows") ? "rows" : "columns";
      const { from, to } = lines(of);
      return { kind: "shift", shift: { at: from, count: to - from + 1, isGone: kind.startsWith("delete"), of } };
    }
    default:
      throw new SheetError(`${kind || "That"} is not something that can be done to a spreadsheet's look.`);
  }
}

export type Dressed = { bytes: Uint8Array; charts: { sheet: string; title: string }[]; problems: string[]; done: number; sheets: Sheet[] };

/** A file with each thing asked for done to it in turn; what could not be is said, and the rest goes on. */
export async function dressed(bytes: Uint8Array, asked: unknown): Promise<Dressed> {
  if (!Array.isArray(asked) || !asked.length) throw new SheetError("Give the format as a list of things to do.");
  if (asked.length > MAX_DRESSINGS) throw new SheetError(`At most ${MAX_DRESSINGS} things at once: take whole ranges (A1:F1), not cells one by one.`);
  const [engine, { formatOf, readWorkbook }, { sheetsOfBook }] = await Promise.all([import("@/lib/tensor-workbook/change"), import("@/lib/tensor-workbook/workbook"), import("@/lib/tensor-sheet-import")]);
  const problems: string[] = [];
  let done = 0;
  // Packed once, at the end: a long file is seconds to pack and read again after each.
  const now = engine.inOneGo((packed) => {
    let now: { book: Workbook; bytes: Uint8Array } = { book: readWorkbook(bytes), bytes };
    for (const [at, one] of asked.entries()) {
      try {
        const ask = (one ?? {}) as Record<string, unknown>;
        const name = String(ask.sheet ?? "").trim().toLowerCase();
        const sheet = name ? now.book.all.find((each) => each.name.toLowerCase() === name) : now.book.sheets.length === 1 ? now.book.sheets[0] : undefined;
        if (!sheet) throw new SheetError(name ? `There is no sheet called ${String(ask.sheet)}.` : "Say which sheet.");
        now = engine.changeWorkbook(now.bytes, now.book, sheet.name, changeOf(engine, sheet, ask));
        done += 1;
      } catch (error) {
        const isTold = error instanceof SheetError || (error instanceof Error && error.name === "EditError");
        if (!isTold) console.error("[Tensor Sheets] A change to a spreadsheet's look failed", error);
        problems.push(`${at + 1}: ${isTold ? (error as Error).message : "This could not be done to this spreadsheet."}`);
      }
    }
    return { book: now.book, bytes: packed(now.bytes) };
  });
  return { bytes: now.bytes, charts: now.book.sheets.flatMap((sheet) => chartsOf(sheet).map((one, at) => ({ sheet: sheet.name, title: nameOf(one, at) }))), done, problems, sheets: done ? sheetsOfBook(now.book, formatOf).sheets : [] };
}

/** Does it to a spreadsheet of theirs, over whatever they change in it meanwhile. */
export async function dressSpreadsheet(admin: Admin, userId: string, sheet: TensorSpreadsheet, asked: unknown): Promise<Omit<Dressed, "bytes" | "sheets"> & { sheet: TensorSpreadsheet }> {
  for (let one = sheet, tries = 0; ; tries += 1) {
    const { bytes, sheets, ...rest } = await sheetJob("dress", new Uint8Array((await spreadsheetFile(one)).bytes), asked);
    if (!rest.done) return { ...rest, sheet: one };
    try {
      return { ...rest, sheet: await keepSpreadsheetFile(admin, userId, one, bytes, one.updated_at, sheets) };
    } catch (error) {
      if (!(error instanceof SheetMoved) || tries >= 3) throw error;
      const now = await readSpreadsheet(admin, userId, one.id);
      if (!now) throw error;
      one = now;
    }
  }
}

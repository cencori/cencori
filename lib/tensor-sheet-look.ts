/**
 * How a spreadsheet Tensor made looks in Excel: its headings and totals, money with its sign,
 * percentages, real dates and columns wide enough to read. Worked out from what the cells say, so
 * every spreadsheet has it whatever the model wrote.
 */
import { isFormula, literal, parseCell, shownValue, type Computed, type Sheet } from "@/lib/tensor-sheet-calc";
import { dayOf } from "@/lib/tensor-workbook/functions";

export type CellLook = { role?: "title" | "heading" | "total"; format?: string; right?: boolean };
export type SheetLook = { cells: Map<string, CellLook>; widths: number[]; frozen: number };

export const DATE_FORMAT = "d mmm yyyy";
const DATE_TIME_FORMAT = "d mmm yyyy hh:mm";

/** What a cell that is not a formula holds in an Excel file: a date typed as 2026-03-05 is a real one there. */
export function fileValue(raw: string, realDates = true): { value: number | string | boolean | null; format?: string } {
  if (realDates && !raw.startsWith("'")) {
    const [, date, hours, minutes] = /^\s*(\d{4}-\d{1,2}-\d{1,2})(?: (\d{2}):(\d{2}))?\s*$/.exec(raw) ?? [];
    const day = date ? dayOf(date) : null;
    if (day !== null) return hours ? { value: day + (Number(hours) * 60 + Number(minutes)) / 1440, format: DATE_TIME_FORMAT } : { value: day, format: DATE_FORMAT };
  }
  const value = literal(raw);
  return typeof value === "number" && raw.trim().endsWith("%") ? { value, format: percentFormat(value) } : { value };
}

/** As many decimals as the percentage has, two at most: 24%, 7.5%, 33.33%. */
export function percentFormat(value: number): string {
  const shown = Number((value * 100).toFixed(2));
  return Number.isInteger(shown) ? "0%" : Number.isInteger(Number((shown * 10).toFixed(4))) ? "0.0%" : "0.00%";
}

/**
 * Whether the dates can be real ones: a formula that takes a date apart as words (LEFT(A2,7)), or
 * joins one to words, works here on 2026-03-05 and would meet a day's number in Excel.
 */
export function datesCanBeReal(sheets: Sheet[]): boolean {
  return !sheets.some((sheet) =>
    sheet.rows.some((row) =>
      row.some((raw) => {
        if (!isFormula(raw)) return false;
        const plain = raw.replace(/"(?:[^"]|"")*"/g, '""');
        if (/\b(?:LEFT|RIGHT|MID|FIND|SEARCH|SUBSTITUTE|DATEVALUE)\s*\((?!\s*TEXT\s*\()/i.test(plain)) return true;
        return [...plain.matchAll(/&\s*\$?([A-Z]{1,2})\$?(\d+)(?!\s*[(:!])|(?<![!:\w$])\$?([A-Z]{1,2})\$?(\d+)\s*&/gi)].some((match) => {
          const at = parseCell(`${match[1] ?? match[3]}${match[2] ?? match[4]}`);
          return at !== null && dayOf(sheet.rows[at.row]?.[at.col] ?? "") !== null;
        });
      }),
    ),
  );
}

const SIGNS: [string, RegExp][] = [
  ["₦", /₦|\bNGN\b|\bnaira\b/i],
  ["$", /\$|\bUSD\b|\bdollars?\b/i],
  ["£", /£|\bGBP\b/i],
  ["€", /€|\bEUR\b|\beuros?\b/i],
];

/** The money a spreadsheet is in, when its words name one and only one. */
export function currencyOf(title: string, sheets: Sheet[]): string | null {
  const words = [title, ...sheets.flatMap((sheet) => [sheet.name, ...sheet.rows.flat().filter((raw) => !isFormula(raw))])].join("\n");
  const named = SIGNS.filter(([, is]) => is.test(words));
  return named.length === 1 ? named[0]![0] : null;
}

const MONEY = /₦|\$|£|€|\b(?:naira|ngn|usd|prices?|amounts?|costs?|sales|revenue|income|paid|pay|payments?|salary|salaries|wages?|balances?|cash|rent|expenses?|expenditure|profit|loss|tax|vat|paye|pension|interest|principal|loan|budget|fees?|debit|credit|owed|owes|owing|outstanding|collected|billed|allowances?|housing|transport|deductions?|discount|repayments?|instalments?|installments?|deposit|savings)\b/i;
const MAYBE_MONEY = /\b(?:totals?|sub-?totals?|gross|net|value|figure)\b/i;
const COUNTED = /\b(?:qty|quantity|units?|hours?|orders?|staff|headcount|days?|count|number|no|bags|pieces|pcs|stock|reorder|score|grade|marks?|age|rank|position|invoices|customers)\b/i;
const PERIOD = /\b(?:months?|years?|weeks?|terms?|periods?|quarters?)\b/i;
/** How many of them there are, beside a "Reducing balance" too; "Month 1" over figures is not. */
const PERIODS = /\b(?:months|years|weeks|quarters)\b/i;
/** Numbers that are names: shown as typed, never 1,234,567. */
const NAMED = /\b(?:id|code|phone|mobile|tel|account (?:no|number)|ref|reference|serial|sku|invoice (?:no|number)|year|bvn|nin|tin|rc)\b/i;
const RATE = /%|\b(?:percent|percentage|rate|growth|margin|share)\b/i;
const TOTAL = /^(?:grand |sub-?)?totals?\b/i;

type Kind = "money" | "count" | "named" | "rate" | null;

/** What a figure is, from its column's heading and its row's label. */
function kindOf(heading: string, label: string, value: number, raw: string): Kind {
  const rated = RATE.test(heading) || RATE.test(label);
  // 0.24 beside "Annual rate" is 24%; one already times 100 is left as it is.
  if (rated && Math.abs(value) <= 1.5 && !/\*\s*100(?!\d)/.test(raw) && (isFormula(raw) || !Number.isInteger(value))) return "rate";
  if (rated && (/%/.test(heading) || /%/.test(label))) return null;
  if (NAMED.test(heading) && !MONEY.test(heading)) return "named";
  if (MONEY.test(heading) && !/\b(?:no|number|month|date)\W*$/i.test(heading)) return "money";
  if (COUNTED.test(heading) || PERIODS.test(heading)) return "count";
  if (NAMED.test(label) && !MONEY.test(label)) return "named";
  if (MONEY.test(label) && !COUNTED.test(label)) return "money";
  if (PERIOD.test(heading) && !label) return "count";
  if (COUNTED.test(label) || PERIOD.test(label)) return "count";
  return MAYBE_MONEY.test(heading) || MAYBE_MONEY.test(label) ? "money" : null;
}

export function sheetLook(sheet: Sheet, computed: Computed[][], currency: string | null, realDates = true): SheetLook {
  const cells = new Map<string, CellLook>();
  const widths: number[] = [];
  const valueAt = (r: number, c: number) => {
    const cell = computed[r]?.[c];
    return cell && "value" in cell ? cell.value : null;
  };
  const isWords = (r: number, c: number) => {
    const raw = sheet.rows[r]?.[c] ?? "";
    return raw !== "" && typeof valueAt(r, c) === "string" && typeof fileValue(raw, true).value !== "number";
  };
  const filledIn = (r: number) => (sheet.rows[r] ?? []).flatMap((raw, c) => (raw === "" ? [] : [c]));

  /** Headings: a row of words only, above a row that is not, at the top or after a gap or a title. */
  const headings = new Set<number>();
  sheet.rows.forEach((_, r) => {
    const here = filledIn(r);
    const above = r === 0 ? [] : filledIn(r - 1);
    if (here.length < 2 || above.length > 1 || !here.every((c) => isWords(r, c) && !isFormula(sheet.rows[r]![c]!))) return;
    if (filledIn(r + 1).some((c) => !isWords(r + 1, c)) || (here.length > 2 && filledIn(r + 1).length > 1)) headings.add(r);
  });

  // Naira and kobo only where the sheet has kobo.
  const kobo = new Map<string, boolean>();
  const formats: { r: number; c: number; kind: Kind; value: number }[] = [];
  let heading = -1;
  sheet.rows.forEach((row, r) => {
    const here = filledIn(r);
    if (headings.has(r)) heading = r;
    else if (!here.length) heading = -1;
    const alone = here.length === 1 && isWords(r, here[0]!);
    const first = here[0];
    const total = first !== undefined && isWords(r, first) && here.length > 1 && TOTAL.test(String(valueAt(r, first)).trim());
    row.forEach((raw, c) => {
      if (raw === "") return;
      const look: CellLook = {};
      if (alone && first === 0 && (r === 0 || !filledIn(r - 1).length) && shownValue(computed[r]?.[c]).length <= 80) look.role = "title";
      else if (headings.has(r)) look.role = "heading";
      else if (total) look.role = "total";
      const given = isFormula(raw) ? null : fileValue(raw, realDates);
      const value = given ? given.value : valueAt(r, c);
      const columnWords = heading >= 0 ? shownValue(computed[heading]?.[c]) : "";
      let label = "";
      for (let left = c - 1; left >= 0 && !label; left -= 1) if (isWords(r, left)) label = shownValue(computed[r]?.[left]);
      if (given?.format) look.format = given.format;
      else if (typeof value === "number") {
        if (!given && /\b(?:date|due|day)\b/i.test(`${columnWords} ${label}`) && value > 30_000 && value < 80_000 && Number.isInteger(value)) look.format = DATE_FORMAT;
        else {
          const kind = kindOf(columnWords, label, value, raw);
          formats.push({ r, c, kind, value });
          if (kind === "money" && !Number.isInteger(Number(value.toFixed(2)))) kobo.set("money", true);
        }
      }
      if (look.role || look.format) cells.set(`${r}:${c}`, look);
      if (!alone) widths[c] = Math.max(widths[c] ?? 0, Math.min(look.format === DATE_FORMAT ? 11 : shownValue(computed[r]?.[c]).length + (look.role ? 1 : 0), 45));
    });
  });

  const places = kobo.get("money") ? ".00" : "";
  for (const { r, c, kind, value } of formats) {
    const sign = kind === "money" && currency ? `"${currency}"` : "";
    const plain = Number.isInteger(Number(value.toFixed(6)));
    const format =
      kind === "rate" ? percentFormat(value)
      : kind === "named" ? undefined
      : kind === "money" ? `${sign}#,##0${places};-${sign}#,##0${places}`
      : plain ? (Math.abs(value) >= 1000 ? "#,##0" : undefined)
      : "#,##0.00";
    if (format) cells.set(`${r}:${c}`, { ...cells.get(`${r}:${c}`), format });
    const figure = Math.abs(value).toLocaleString("en", kind === "rate" || (plain && !places) ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (kind !== "named" && filledIn(r).length > 1) {
      const shown = shownValue(computed[r]?.[c]).length;
      // The length of the figure as Excel shows it, in place of all its decimals.
      if ((widths[c] ?? 0) <= Math.min(shown + 1, 45)) widths[c] = Math.max(...sheet.rows.map((_, at) => (at === r || typeof valueAt(at, c) === "number" || filledIn(at).length < 2 ? 0 : Math.min(shownValue(computed[at]?.[c]).length + 1, 45))), 0);
      widths[c] = Math.max(widths[c] ?? 0, figure.length + (kind === "money" ? 3 : 1));
    }
  }
  // A heading over figures sits over them.
  for (const r of headings) {
    for (const c of filledIn(r)) {
      let below = r + 1;
      while (below < sheet.rows.length && below < r + 4 && !(sheet.rows[below]?.[c] ?? "")) below += 1;
      if (typeof valueAt(below, c) === "number" || cells.get(`${below}:${c}`)?.format) cells.set(`${r}:${c}`, { role: "heading", right: true });
    }
  }
  const top = [...headings][0];
  return { cells, widths: Array.from(widths, (width) => Math.max(10, (width ?? 0) + 2)), frozen: top !== undefined && top <= 3 && sheet.rows.length - top > 15 ? top + 1 : 0 };
}

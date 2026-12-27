/**
 * Figures Tensor typed into a spreadsheet that already holds them: the customer's own figure copied
 * by hand, a total added up in its head. They look right on the day and stay behind when the figure
 * they came from changes. Each is found here and made the formula it should have been, which comes
 * to the very same figure. Sent back to do it itself, Tensor took minutes over a long list and
 * sometimes broke it. Only a figure inside a formula is left for it to put right (typedInFormulas).
 */
import { cellName, columnName, isFormula, parseCell, type Computed, type Sheet } from "@/lib/tensor-sheet-calc";

type Place = { s: number; r: number; c: number };
type Figure = Place & { value: number };

/** Smaller ones, and years, are the same by chance too often to say anything. */
const LEAST = 100;
const isYear = (value: number) => Number.isInteger(value) && value >= 1900 && value <= 2100;
const isTelling = (value: number) => Math.abs(value) >= LEAST && !isYear(value);
/** To the kobo: what 0.1 + 0.2 leaves behind is no difference. */
const key = (value: number) => Math.round(Math.abs(value) * 100);
/** Numbers that are names. */
const NAMED = /\b(?:id|code|phone|mobile|tel|account (?:no|number)|ref|reference|serial|sku|(?:invoice|receipt|cheque|check|order|staff)(?: (?:no|number))?|no|bvn|nin|tin|rc|date|month|year)\b\W*$/i;
/** "Invoice" is a number that names one; "Invoice (₦)" is money. */
const isNamed = (heading: string) => NAMED.test(heading) && !/[₦$£€]|\b(?:NGN|USD|GBP|EUR)\b/.test(heading);
const PLAIN = /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
/** The most different names a column of groups may have: past that it names rows, not groups. */
const MOST_GROUPS = 200;
const MOST_CELLS = 400_000;

const TOTALLED = /\b(?:totals?|sub-?totals?|sum|balance|net|gross|altogether|overall)\b/i;
/** How many figures say something: 3,625,600 has five, 5,000,000 has one and is many things. */
const telling = (value: number) => String(key(value)).replace(/0+$/, "").length;

const inFormula = (name: string) => (/^[A-Za-z_][A-Za-z_0-9]*$/.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`);

/** What they plan or suppose is theirs to set, though it is the same as last year's: never tied to it. */
const SUPPOSED = /\b(?:budget(?:ed)?|plan(?:ned)?|targets?|forecasts?|projected|projections?|assum\w*|proposed|quotes?|quotations?|estimates?|estimated|scenarios?|limits?|expected)\b/i;
const isSupposed = (sheet: Sheet, r: number, c: number) => SUPPOSED.test(sheet.name) || SUPPOSED.test(headingOf(sheet, r, c)) || (sheet.rows[r] ?? []).some((raw) => !isFormula(raw) && SUPPOSED.test(raw));
const isTotal = (sheet: Sheet, r: number) => (sheet.rows[r] ?? []).some((raw) => !isFormula(raw) && TOTALLED.test(raw));

/** The figures in what they wrote: put in because they said so, and theirs to change. */
export const figuresSaid = (text: string): Set<number> => new Set((text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((one) => key(Number(one.replace(/,/g, "")))));

type Looked = { typed: Figure[]; inside: Figure[] };

/** The figures written now that say enough to look for: typed in a cell, and typed inside a formula. */
function writtenFigures(cells: Sheet[], sheets: Sheet[]): Looked {
  const typed: Figure[] = [];
  const inside: Figure[] = [];
  cells.forEach((sheet, s) =>
    sheet.rows.forEach((row, r) =>
      row.forEach((raw, c) => {
        if (raw === "") return;
        if (isFormula(raw)) {
          // A figure inside a formula, =12112725.2+166973.18, is as much typed.
          for (const [text] of raw.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'!/g, "").matchAll(/(?<![\w$.:!])\d+(?:\.\d+)?(?![\w.:(!%])/g)) {
            const value = Number(text);
            if (value >= 1_000 && isTelling(value)) inside.push({ s, r, c, value });
          }
          return;
        }
        if (!PLAIN.test(raw.trim())) return;
        const value = Number(raw.replace(/,/g, ""));
        if (isTelling(value) && !isNamed(headingOf(sheets[s]!, r, c)) && !isSupposed(sheets[s]!, r, c)) typed.push({ s, r, c, value });
      }),
    ),
  );
  return { typed, inside };
}

/** Where each figure looked for already is: a cell that was there before, or a formula's result. */
function homesOf(cells: Sheet[], sheets: Sheet[], computed: Computed[][][], theirs: Set<string>, wanted: Set<number>): Map<number, Figure[]> {
  const homes = new Map<number, Figure[]>();
  sheets.forEach((sheet, s) => {
    const was = theirs.has(sheet.name);
    sheet.rows.forEach((row, r) =>
      row.forEach((raw, c) => {
        if (raw === "" || (!isFormula(raw) && (!was || (cells[s]?.rows[r]?.[c] ?? "") !== "" || !/\d/.test(raw)))) return;
        const done = computed[s]?.[r]?.[c];
        const value = done && "value" in done ? done.value : null;
        if (typeof value !== "number" || !wanted.has(key(value))) return;
        if (!isFormula(raw) && isNamed(headingOf(sheet, r, c))) return;
        const list = homes.get(key(value));
        if (!list) homes.set(key(value), [{ s, r, c, value }]);
        else if (list.length < 50) list.push({ s, r, c, value });
      }),
    );
  });
  return homes;
}

const refer = (sheets: Sheet[], from: Place, to: Place, minus: boolean) => `=${minus ? "-" : ""}${to.s === from.s ? "" : `${inFormula(sheets[to.s]!.name)}!`}${cellName(to.r, to.c)}`;
/** From this many rows on, figures copied from one column are a list. */
const A_LIST = 5;
/** The most names a list's formulas may look through between them: more would slow the spreadsheet for good. */
const MOST_LOOKING = 8_000_000;

/**
 * The spreadsheet with what was typed by hand made formulas. `cells`: what was written now, the
 * rest left empty. `before`: the names of the sheets that were there already. `workOut` works out
 * the figures of some sheets. `said`: figures they gave in their own words, left as they gave them.
 * Every formula put in comes to the figure it replaced, or is taken out.
 */
export function linkTyped(cells: Sheet[], sheets: Sheet[], before: Set<string>, workOut: (sheets: Sheet[]) => Computed[][][], said: Set<number> = new Set()): { sheets: Sheet[]; linked: number } {
  const typed = writtenFigures(cells, sheets).typed.filter((one) => !said.has(key(one.value)));
  if (!typed.length) return { sheets, linked: 0 };
  const computed = workOut(sheets);
  const wanted = new Set(typed.map((one) => key(one.value)));
  const homes = homesOf(cells, sheets, computed, before, wanted);
  const totals = totalsOf(sheets, computed, before, wanted);
  const next = sheets.map((sheet) => ({ name: sheet.name, rows: sheet.rows.map((row) => row) }));
  const put = ({ s, r, c }: Place, raw: string) => {
    next[s]!.rows[r] = [...next[s]!.rows[r]!];
    next[s]!.rows[r]![c] = raw;
  };
  const found = typed.map((one) => ({
    one,
    home: nearest(one, (homes.get(key(one.value)) ?? []).filter((at) => isHome(one, at, sheets, before) && !leadsTo(at, one, sheets)), sheets, before),
  }));
  const copied = new Map<string, number>();
  const listOf = (one: Place, home: Place) => `${one.s}:${one.c}>${home.s}:${home.c}`;
  for (const { one, home } of found) if (home && home.s !== one.s) copied.set(listOf(one, home), (copied.get(listOf(one, home)) ?? 0) + 1);

  const written = cells.map((sheet) => sheet.rows.some((row) => row.some((raw) => raw !== "")));
  const isWritten = (s: number) => written[s] ?? false;
  /** How often each name stands in a column. */
  const counted = new Map<string, Map<string, number>>();
  const timesIn = (s: number, c: number, name: string): number => {
    let times = counted.get(`${s}:${c}`);
    if (!times) {
      counted.set(`${s}:${c}`, (times = new Map()));
      for (const row of sheets[s]!.rows) if (row[c]) times.set(isFormula(row[c]!) ? "=" : asMatched(row[c]!), (times.get(isFormula(row[c]!) ? "=" : asMatched(row[c]!)) ?? 0) + 1);
    }
    // A name worked out by a formula may turn out to be this one too.
    return times.has("=") ? Number.POSITIVE_INFINITY : (times.get(asMatched(name)) ?? 0);
  };
  const done: Figure[] = [];
  /** Looked up under a name that stands there once: known to come to the same, so not worked out to see. */
  const sure = new Set<Figure>();
  for (const { one, home } of found) {
    const isList = home && (copied.get(listOf(one, home)) ?? 0) >= A_LIST;
    const formula =
      sumAbove(one, sheets[one.s]!, computed[one.s] ?? []) ??
      (isList
        ? copied.get(listOf(one, home))! * sheets[home.s]!.rows.length > MOST_LOOKING ? null : lookedUp(one, home, sheets, isWritten, timesIn)
        : home
          ? refer(sheets, one, home, Math.sign(home.value) !== Math.sign(one.value))
          : totals.get(key(one.value))?.find((total) => total.s !== one.s && Math.sign(total.value) === Math.sign(one.value) && isSameTotal(one, total.of, sheets))?.formula);
    if (!formula) continue;
    const typedAs = sheets[one.s]!.rows[one.r]![one.c]!;
    put(one, formula);
    // Worked out from itself, by way of another: left as typed. A list is looked up in cells nothing leads from.
    if (!isList && leadsTo(one, one, next)) put(one, typedAs);
    else {
      done.push(one);
      if (isList && formula.startsWith("=INDEX(")) sure.add(one);
    }
  }
  if (!done.length) return { sheets, linked: 0 };
  const now = sure.size < done.length ? workOut(next) : null;
  let linked = 0;
  for (const one of done) {
    const cell = now?.[one.s]?.[one.r]?.[one.c];
    if (sure.has(one)) linked += 1;
    else if (cell && "value" in cell && typeof cell.value === "number" && key(cell.value) === key(one.value) && Math.sign(cell.value) === Math.sign(one.value)) linked += 1;
    else put(one, sheets[one.s]!.rows[one.r]![one.c]!);
  }
  return linked ? { sheets: next, linked } : { sheets, linked: 0 };
}

/**
 * Whether a cell can be where a typed figure comes from. Not on its own sheet: the price typed in
 * one row is not another row's total, though they are the same today. On a sheet made now, only a
 * total is taken from its total: the rest there is as new as the figure itself.
 */
const isHome = (one: Place, at: Place, sheets: Sheet[], theirs: Set<string>) => at.s !== one.s && (theirs.has(sheets[at.s]!.name) || (isTotal(sheets[one.s]!, one.r) && isTotal(sheets[at.s]!, at.r)));

/** Whether a typed figure is that total, and not one that happens to be the same: its row names what is added up, or says it is a total, or the figure is too exact for chance. */
function isSameTotal(one: Figure, of: string | null, sheets: Sheet[]): boolean {
  if (telling(one.value) >= 5) return true;
  const row = (sheets[one.s]!.rows[one.r] ?? []).filter((raw) => !isFormula(raw)).join(" ");
  return of === null ? TOTALLED.test(row) : ` ${bare(row)} `.includes(` ${bare(of)} `);
}
const bare = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** A name as MATCH reads it: 007 and 7 are the same one. */
const asMatched = (raw: string) => (PLAIN.test(raw.trim()) ? String(Number(raw.replace(/,/g, ""))) : raw.trim().toLowerCase());

/**
 * A figure of a copied list, looked up by what names its row (an invoice's number, a customer), so
 * that sorting the sheet it came from does not put one row's figure beside another's name. Null
 * when nothing in the row names it alone.
 */
function lookedUp(one: Figure, home: Figure, sheets: Sheet[], isWritten: (s: number) => boolean, timesIn: (s: number, c: number, name: string) => number): string | null {
  const from = sheets[home.s]!;
  // Its own sheet being written, or worked out from others: not a list to look things up in.
  if (isWritten(home.s) || isFormula(from.rows[home.r]![home.c]!) || Math.sign(home.value) !== Math.sign(one.value)) return null;
  const head = from.rows.findIndex((row) => row.filter((raw) => raw !== "").length >= 2);
  if (head >= home.r) return null;
  const [top, end] = [Math.max(head, 0) + 1, from.rows.length];
  const row = sheets[one.s]!.rows[one.r]!;
  for (const [k, name] of (from.rows[home.r] ?? []).entries()) {
    if (k === home.c || name === "" || isFormula(name) || /^\d{4}-\d{2}-\d{2}|[*?~%]/.test(name) || name.length > 200) continue;
    const here = row.findIndex((raw, c) => c !== one.c && raw === name);
    if (here < 0 || timesIn(home.s, k, name) !== 1) continue;
    const column = (c: number) => `${inFormula(from.name)}!$${columnName(c)}$${top + 1}:$${columnName(c)}$${end}`;
    return `=INDEX(${column(home.c)},MATCH($${columnName(here)}${one.r + 1},${column(k)},0))`;
  }
  return null;
}

/** Formulas with a figure typed inside them that the spreadsheet already has, for Tensor to put right: "Income!B4 has 83250000 typed in its formula, which is Trial!C9". */
export function typedInFormulas(cells: Sheet[], sheets: Sheet[], computed: Computed[][][], before: Set<string>, most = 10): string[] {
  const { inside } = writtenFigures(cells, sheets);
  if (!inside.length) return [];
  const homes = homesOf(cells, sheets, computed, before, new Set(inside.map((one) => key(one.value))));
  return inside
    .flatMap((one) => {
      const home = nearest(one, (homes.get(key(one.value)) ?? []).filter((at) => isHome(one, at, sheets, before) && !leadsTo(at, one, sheets)), sheets, before);
      return home ? [`${sheets[one.s]!.name}!${cellName(one.r, one.c)} has ${one.value} typed in its formula, which is ${refer(sheets, one, home, false).slice(1)}`] : [];
    })
    .slice(0, most);
}

/** The words over a cell: the nearest above it in its column. */
function headingOf(sheet: Sheet, r: number, c: number): string {
  // The heading of a long table is at its top, not 20,000 rows of looking up away.
  for (let up = r - 1; up >= Math.max(0, r - 60); up -= 1) {
    const raw = sheet.rows[up]?.[c] ?? "";
    if (raw !== "" && !isFormula(raw) && !/^[-+]?[\d.,]+%?$/.test(raw)) return raw;
  }
  return r > 60 ? (sheet.rows.find((row) => (row[c] ?? "") !== "")?.[c] ?? "") : "";
}

/** Whether a formula comes, by however many others, from a cell: that cell is what it is worked out from, not a copy of it. */
function leadsTo(from: Place, to: Place, sheets: Sheet[]): boolean {
  const byName = new Map(sheets.map((sheet, s) => [sheet.name.toLowerCase(), s]));
  const seen = new Set<string>();
  const next: Place[] = [from];
  while (next.length) {
    const at = next.pop()!;
    const raw = sheets[at.s]?.rows[at.r]?.[at.c] ?? "";
    const name = `${at.s}:${at.r}:${at.c}`;
    if (!isFormula(raw) || seen.has(name)) continue;
    seen.add(name);
    // Further than is worth following: taken as leading there, so nothing is said that may be wrong.
    if (seen.size > 500) return true;
    for (const [, quoted, first, second] of raw.replace(/"(?:[^"]|"")*"/g, '""').matchAll(/(?:('(?:[^']|'')+'|[A-Za-z_][\w.]*)!)?\$?([A-Za-z]{1,2}(?:\$?\d+)?)(?::\$?([A-Za-z]{1,2}(?:\$?\d+)?))?(?![\w(!])/g)) {
      const s = quoted ? byName.get(quoted.replace(/^'|'$/g, "").replace(/''/g, "'").toLowerCase()) : at.s;
      if (s === undefined || (!second && !/\d/.test(first!))) continue;
      const corner = (text: string, row: number) => parseCell((/\d/.test(text) ? text : `${text}${row}`).replace(/\$/g, "").toUpperCase());
      const [start, end] = [corner(first!, 1), corner(second ?? first!, sheets[s]!.rows.length || 1)];
      if (!start || !end) continue;
      if (s === to.s && to.r >= start.row && to.r <= end.row && to.c >= start.col && to.c <= end.col) return true;
      for (let r = start.row; r <= Math.min(end.row, sheets[s]!.rows.length - 1); r += 1) {
        for (let c = start.col; c <= end.col; c += 1) if (isFormula(sheets[s]!.rows[r]?.[c] ?? "")) next.push({ s, r, c });
      }
    }
  }
  return false;
}

/** Of the places that hold it, the one whose row says what this row says; a round figure found elsewhere is another one that happens to be the same. */
function nearest(one: Figure, places: Figure[], sheets: Sheet[], theirs: Set<string>): Figure | null {
  if (!places.length) return null;
  // Its words, its dates, and its other figures: a row of a list copied by hand may have no words at all.
  const words = ({ s, r, c }: Place) =>
    new Set(
      [...(sheets[s]!.rows[r] ?? [])].flatMap((raw, col): string[] => {
        if (raw === "" || isFormula(raw)) return [];
        if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return [raw.slice(0, 10)];
        if (PLAIN.test(raw.trim())) return col === c || Number(raw.replace(/,/g, "")) < 10 ? [] : [raw.replace(/,/g, "")];
        return raw.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
      }),
    );
  const here = words(one);
  const alike = (place: Figure) => [...words(place)].filter((word) => here.has(word)).length;
  // Of two in rows that say the same, the one under the same heading: a price, not that row's total.
  const over = ({ s, r, c }: Place) => bare(headingOf(sheets[s]!, r, c)).split(" ").filter((word) => word.length > 2);
  const mine = new Set(over(one));
  const near = (place: Figure) => alike(place) * 10 + Math.min(9, over(place).filter((word) => mine.has(word)).length);
  const best = places.reduce((most, place) => (near(place) > near(most) ? place : most));
  return alike(best) > 0 || (theirs.has(sheets[best.s]!.name) && telling(one.value) >= 4) ? best : null;
}

/** The sum of the figures straight above a cell, when that is what was typed in it. */
function sumAbove({ r, c, value }: Figure, sheet: Sheet, computed: Computed[][]): string | null {
  if (!(sheet.rows[r] ?? []).some((raw) => !isFormula(raw) && TOTALLED.test(raw))) return null;
  let sum = 0;
  let figures = 0;
  for (let up = r - 1; up >= 0; up -= 1) {
    const done = computed[up]?.[c];
    const here = done && "value" in done ? done.value : null;
    if (typeof here !== "number") {
      if (figures || (sheet.rows[up]?.[c] ?? "") !== "") break;
      continue;
    }
    sum += here;
    figures += 1;
    if (figures > 1 && key(sum) === key(value) && Math.sign(sum) === Math.sign(value)) return `=SUM(${cellName(up, c)}:${cellName(r - 1, c)})`;
  }
  return null;
}

/** `of`: the name whose figures are added up, or null for the whole column. */
type Total = { s: number; value: number; of: string | null; formula: string };

/** The totals of their columns, whole and by each name in another column, among the figures looked for. */
function totalsOf(sheets: Sheet[], computed: Computed[][][], theirs: Set<string>, wanted: Set<number>): Map<number, Total[]> {
  const out = new Map<number, Total[]>();
  const keep = (s: number, value: number, of: string | null, formula: string) => out.set(key(value), [...(out.get(key(value)) ?? []), { s, value, of, formula }]);
  let left = MOST_CELLS;
  sheets.forEach((sheet, s) => {
    if (!theirs.has(sheet.name)) return;
    const head = sheet.rows.findIndex((row) => row.filter((raw) => raw !== "" && !isFormula(raw) && !/^[-+]?[\d.,]+%?$/.test(raw)).length >= 2);
    if (head < 0 || sheet.rows.length - head < 3) return;
    const wide = sheet.rows[head]!.length;
    left -= (sheet.rows.length - head) * wide;
    if (left < 0) return;
    const at = (column: number) => `${inFormula(sheet.name)}!$${columnName(column)}$${head + 2}:$${columnName(column)}$${sheet.rows.length}`;
    const figures: number[] = [];
    const groups: number[] = [];
    for (let c = 0; c < wide; c += 1) {
      const some = sheet.rows.slice(head + 1, head + 40).map((row) => row[c] ?? "").filter(Boolean);
      if (!some.length || isNamed(sheet.rows[head]![c] ?? "")) continue;
      if (some.every((raw) => isFormula(raw) || PLAIN.test(raw.trim()))) figures.push(c);
      else if (!some.some((raw) => isFormula(raw) || /^\d{4}-\d{2}-\d{2}/.test(raw))) groups.push(c);
    }
    for (const c of figures) {
      let all = 0;
      const by = groups.map(() => new Map<string, number>());
      for (let r = head + 1; r < sheet.rows.length; r += 1) {
        const done = computed[s]?.[r]?.[c];
        if (!done || !("value" in done) || typeof done.value !== "number") continue;
        const figure = done.value;
        all += figure;
        groups.forEach((g, n) => {
          const name = sheet.rows[r]![g] ?? "";
          if (name && by[n]!.size <= MOST_GROUPS) by[n]!.set(name, (by[n]!.get(name) ?? 0) + figure);
        });
      }
      if (wanted.has(key(all))) keep(s, all, null, `=SUM(${at(c)})`);
      by.forEach((names, n) => {
        if (names.size < 2 || names.size > MOST_GROUPS) return;
        for (const [name, value] of names) {
          if (wanted.has(key(value))) keep(s, value, name, `=SUMIFS(${at(c)},${at(groups[n]!)},"${name.replace(/^'/, "").replace(/"/g, '""')}")`);
        }
      });
    }
  });
  return out;
}

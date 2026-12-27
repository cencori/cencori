// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
// biome-ignore-all lint/style/noNonNullAssertion: kept as the web's copy has it
/**
 * Spreadsheet functions as Excel works them out, given to fast-formula-parser by calc.ts: the ones
 * it leaves empty (MAX, SUMIFS, MATCH, PMT and many more), and a few of its own that hid an error
 * in what they add up. A copy of tensor-by-cencori's app/lib/tensor/sheet-functions.ts. Change
 * them together.
 */
import FormulaParser from 'fast-formula-parser'
import { quotedFormat } from './formats'
import { rounded } from './round'

const { FormulaError } = FormulaParser

type Side = { val: unknown; isArray: boolean }
type Apply = (left: Side, sign: string, right: Side) => unknown
/** What of the parser is used here: reading a cell or range it was handed, and its own operators. */
type Reader = { retrieveRef: (value: unknown) => unknown }

/** What a function is handed: a value, or a range's rows. */
type Arg = {
  value: unknown
  isArray?: boolean
  isRangeRef?: boolean
  isCellRef?: boolean
  omitted?: boolean
}
type Maybe = Arg | undefined

const given = (arg: Maybe): arg is Arg => arg !== undefined && !arg.omitted

function noError<T>(value: T): T {
  if (value instanceof FormulaError) throw value
  return value
}

/** An argument's rows; one value is one row of one. */
function grid(arg: Maybe): unknown[][] {
  if (!arg) throw FormulaError.NA
  noError(arg.value)
  return Array.isArray(arg.value) ? (arg.value as unknown[][]) : [[arg.value]]
}

const list = (arg: Maybe): unknown[] => grid(arg).flat()

/** An argument's one value (a range's first). */
function one(arg: Maybe): unknown {
  return noError(grid(arg)[0]?.[0] ?? null)
}

/** A date typed as 2026-03-05 (kept as its words) as the day it is to a formula, or null. */
export function dayOf(value: unknown): number | null {
  const match = typeof value === 'string' ? /^\s*(\d{4})-(\d{1,2})-(\d{1,2})\s*$/.exec(value) : null
  if (!match) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const at = new Date(Date.UTC(year, month - 1, day))
  return year >= 1900 && at.getUTCMonth() === month - 1 && at.getUTCDate() === day
    ? at.getTime() / 86_400_000 + 25_569
    : null
}

function toNumber(value: unknown): number {
  noError(value)
  if (value === null || value === undefined) return 0
  if (typeof value === 'number') return value
  if (typeof value === 'boolean') return value ? 1 : 0
  const day = dayOf(value)
  if (day !== null) return day
  const text = String(value)
    .trim()
    .replace(/,(?=\d{3}(?:\D|$))/g, '')
  const number = text.endsWith('%') ? Number(text.slice(0, -1)) / 100 : Number(text)
  if (text === '' || !Number.isFinite(number)) throw FormulaError.VALUE
  return number
}

const num = (arg: Maybe, otherwise?: number): number => {
  if (!given(arg)) {
    if (otherwise !== undefined) return otherwise
    if (arg) return 0
    throw FormulaError.NA
  }
  return toNumber(one(arg))
}
function truth(value: unknown): boolean {
  noError(value)
  if (typeof value === 'string' && /^(true|false)$/i.test(value))
    return value.toLowerCase() === 'true'
  return Boolean(toNumber(value))
}
const flag = (arg: Maybe, otherwise: boolean): boolean =>
  given(arg) ? Boolean(toNumber(one(arg))) : otherwise

function toText(value: unknown): string {
  noError(value)
  if (value === null || value === undefined) return ''
  return typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : String(value)
}

/** The numbers in the arguments: in a range or a cell only real ones count; typed in, "5" counts too. */
function numbers(args: Arg[]): number[] {
  const out: number[] = []
  for (const arg of args) {
    if (arg.isArray || arg.isRangeRef || arg.isCellRef || Array.isArray(arg.value)) {
      for (const value of list(arg))
        if (typeof noError(value) === 'number') out.push(value as number)
    } else out.push(num(arg))
  }
  return out
}

const sum = (of: number[]) => of.reduce((total, value) => total + value, 0)
const mean = (of: number[]) => {
  if (!of.length) throw FormulaError.DIV0
  return sum(of) / of.length
}
const most = (of: number[]) => of.reduce((best, value) => Math.max(best, value), of[0] ?? 0)
const least = (of: number[]) => of.reduce((best, value) => Math.min(best, value), of[0] ?? 0)
const sorted = (of: number[]) => [...of].sort((a, b) => a - b)

function variance(of: number[], sample: boolean): number {
  const by = sample ? of.length - 1 : of.length
  if (by <= 0) throw FormulaError.DIV0
  const middle = mean(of)
  return sum(of.map((value) => (value - middle) ** 2)) / by
}

function percentile(of: number[], at: number): number {
  if (!of.length || at < 0 || at > 1) throw FormulaError.NUM
  const line = sorted(of)
  const place = at * (line.length - 1)
  const low = Math.floor(place)
  return line[low]! + (place - low) * ((line[low + 1] ?? line[low]!) - line[low]!)
}

function nth(of: number[], k: number): number {
  const at = Math.ceil(k)
  if (at < 1 || at > of.length) throw FormulaError.NUM
  return of[at - 1]!
}

function mode(of: number[]): number {
  const seen = new Map<number, number>()
  for (const value of of) seen.set(value, (seen.get(value) ?? 0) + 1)
  let best: number | null = null
  for (const [value, times] of seen)
    if (times > 1 && (best === null || times > seen.get(best)!)) best = value
  if (best === null) throw FormulaError.NA
  return best
}

function rank(args: Maybe[], shared: boolean): number {
  const value = num(args[0])
  const all = numbers([args[1]!])
  if (!all.includes(value)) throw FormulaError.NA
  const before = all.filter((other) =>
    flag(args[2], false) ? other < value : other > value,
  ).length
  return before + 1 + (shared ? (all.filter((other) => other === value).length - 1) / 2 : 0)
}

/** `*` and `?` as Excel reads them, `~` before one for the sign itself. */
function pattern(text: string): RegExp {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const sign = text[i]!
    if (sign === '~' && /[*?~]/.test(text[i + 1] ?? '')) {
      i += 1
      out += `\\${text[i]}`
    } else
      out +=
        sign === '*'
          ? '[\\s\\S]*'
          : sign === '?'
            ? '[\\s\\S]'
            : sign.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out}$`, 'i')
}

/** Whether two values are the same to a spreadsheet: words whatever their case, never a number and its text. */
function same(a: unknown, b: unknown): boolean {
  const left = a ?? ''
  const right = b ?? ''
  return typeof left === 'string' && typeof right === 'string'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right
}

/** Order across kinds, as Excel sorts: numbers, then words, then FALSE and TRUE. */
function order(a: unknown, b: unknown): number {
  const kind = (value: unknown) =>
    typeof value === 'number' ? 0 : typeof value === 'string' ? 1 : 2
  if (kind(a) !== kind(b)) return kind(a) - kind(b)
  if (typeof a === 'string') {
    const left = a.toLowerCase()
    const right = String(b).toLowerCase()
    return left < right ? -1 : left > right ? 1 : 0
  }
  return Number(a) - Number(b)
}

/** A condition as SUMIFS and its kin read it: 5, "Rice", ">=10", "<>", "Ri*". */
function meets(wanted: unknown): (value: unknown) => boolean {
  noError(wanted)
  if (typeof wanted === 'number' || typeof wanted === 'boolean')
    return (value) =>
      value === wanted ||
      dayOf(value) === wanted ||
      (typeof wanted === 'number' &&
        typeof value === 'string' &&
        value.trim() !== '' &&
        Number(value) === wanted)
  const [, sign = '', rest = ''] = /^(<>|>=|<=|=|>|<)?([\s\S]*)$/.exec(toText(wanted))!
  const words = rest.trim()
  const percent = /^[-+]?[\d.,]+%$/.test(words)
  const bare = Number((percent ? words.slice(0, -1) : words).replace(/,(?=\d{3}(?:\D|$))/g, ''))
  const number =
    words !== '' && Number.isFinite(bare) ? (percent ? bare / 100 : bare) : dayOf(words)
  if (sign === '>' || sign === '<' || sign === '>=' || sign === '<=') {
    return (cell) => {
      const value = number !== null ? (dayOf(cell) ?? cell) : cell
      if (number !== null ? typeof value !== 'number' : typeof value !== 'string') return false
      const way = order(value, number ?? rest)
      return sign === '>' ? way > 0 : sign === '<' ? way < 0 : sign === '>=' ? way >= 0 : way <= 0
    }
  }
  const blank = (value: unknown) => value === null || value === undefined || value === ''
  const like = pattern(rest)
  const equal = (value: unknown): boolean => {
    if (value instanceof FormulaError) return false
    if (rest === '') return blank(value)
    if (number !== null)
      return (
        value === number ||
        dayOf(value) === number ||
        (typeof value === 'string' && value.trim() !== '' && Number(value) === number)
      )
    if (typeof value === 'boolean') return toText(value) === rest.toUpperCase()
    return typeof value === 'string' && like.test(value)
  }
  return sign === '<>' ? (value) => !equal(value) : equal
}

/** The places (counted along the rows) where every pair of range and condition holds. */
function where(pairs: Maybe[]): { at: number[]; size: number } {
  if (!pairs.length || pairs.length % 2) throw FormulaError.NA
  let kept: boolean[] | null = null
  for (let i = 0; i < pairs.length; i += 2) {
    const values = list(pairs[i])
    const holds = meets(one(pairs[i + 1]))
    if (kept && kept.length !== values.length) throw FormulaError.VALUE
    kept = values.map((value, at) => (kept ? kept[at]! : true) && holds(value))
  }
  return { at: kept!.flatMap((yes, at) => (yes ? [at] : [])), size: kept!.length }
}

type Spot = { row: number | null; col: number | null }
/** What SUMIF and AVERAGEIF are handed: the ranges themselves, unread, or a value. */
type Ref = { ref?: Partial<Spot> & { sheet?: string; from?: Spot; to?: Spot } } | null | unknown
type Refs = { utils: { extractRefValue: (of: unknown) => { val: unknown; isArray: boolean } } }

/**
 * The figures SUMIF adds up. Excel takes the first cell of the figures and goes on as far as the
 * range tested does, however they were written. The parser's own lost the sheet they are on in
 * doing so, and could not do it for a whole column (Ledger!F:F).
 */
function chosen(reader: Refs, range: Ref, wanted: Ref, values?: Ref): number[] {
  const rowsOf = (of: Ref): unknown[][] => {
    const { isArray, val } = reader.utils.extractRefValue(of)
    noError(val)
    return isArray || Array.isArray(val) ? (val as unknown[][]) : [[val]]
  }
  const tested = rowsOf(range)
  const holds = meets(one({ value: reader.utils.extractRefValue(wanted).val }))
  let figures = tested
  if (values !== undefined && values !== null) {
    const { ref } = values as { ref?: Partial<Spot> & { sheet?: string; from?: Spot } }
    const from = ref?.from ?? (ref as Spot | undefined)
    figures =
      from?.row && from.col
        ? rowsOf({
            ref: {
              from: { col: from.col, row: from.row },
              sheet: ref?.sheet,
              to: {
                col: from.col + (tested[0]?.length ?? 1) - 1,
                row: from.row + tested.length - 1,
              },
            },
          })
        : rowsOf(values)
  }
  const out: number[] = []
  tested.forEach((line, row) => {
    line.forEach((value, column) => {
      if (!holds(value)) return
      const figure = noError(figures[row]?.[column])
      if (typeof figure === 'number') out.push(figure)
    })
  })
  return out
}

function picked(values: Maybe, pairs: Maybe[]): number[] {
  const { at, size } = where(pairs)
  const from = list(values)
  if (from.length !== size) throw FormulaError.VALUE
  return at
    .map((place) => noError(from[place]))
    .filter((value): value is number => typeof value === 'number')
}

/** Where a value is in a line, counted from 0, or -1. `how`: 0 exactly, 1 the last not above it, -1 the last not below it. */
function find(wanted: unknown, line: unknown[], how: number, wild = true): number {
  noError(wanted)
  if (how === 0) {
    const like = wild && typeof wanted === 'string' && /[*?~]/.test(wanted) ? pattern(wanted) : null
    return line.findIndex((value) =>
      like ? typeof value === 'string' && like.test(value) : value !== null && same(value, wanted),
    )
  }
  let found = -1
  for (let at = 0; at < line.length; at += 1) {
    const value = line[at]
    if (value === null || value === undefined || typeof value !== typeof wanted) continue
    const way = order(value, wanted)
    if (how > 0 ? way <= 0 : way >= 0) found = at
    else break
  }
  return found
}

function lookUp(args: Maybe[], down: boolean): unknown {
  const table = grid(args[1])
  const index = Math.floor(num(args[2]))
  if (index < 1) throw FormulaError.VALUE
  if (index > (down ? (table[0]?.length ?? 0) : table.length)) throw FormulaError.REF
  const line = down ? table.map((row) => row[0]) : (table[0] ?? [])
  const at = find(one(args[0]), line, flag(args[3], true) ? 1 : 0)
  if (at < 0) throw FormulaError.NA
  return noError(down ? table[at]![index - 1] : table[index - 1]![at]) ?? 0
}

// Money over time. Paid out is negative, as in Excel; `due` 1 pays at the start of each period.
const grown = (rate: number, periods: number) => (1 + rate) ** periods
function payment(rate: number, periods: number, now: number, later: number, due: number): number {
  if (periods === 0) throw FormulaError.NUM
  if (rate === 0) return -(now + later) / periods
  return (
    (-rate * (now * grown(rate, periods) + later)) / ((1 + rate * due) * (grown(rate, periods) - 1))
  )
}
function futureValue(
  rate: number,
  periods: number,
  paid: number,
  now: number,
  due: number,
): number {
  if (rate === 0) return -(now + paid * periods)
  return -(
    now * grown(rate, periods) +
    (paid * (1 + rate * due) * (grown(rate, periods) - 1)) / rate
  )
}
function interest(
  rate: number,
  period: number,
  periods: number,
  now: number,
  later: number,
  due: number,
): number {
  if (period < 1 || period > periods) throw FormulaError.NUM
  if (due && period === 1) return 0
  const paid = payment(rate, periods, now, later, due)
  const owed = futureValue(rate, period - 1, paid, now, due)
  return due ? ((owed - paid) * rate) / (1 + rate) : owed * rate
}
/** Where a function crosses zero between two rates, looked for from the likely ones outward. */
function crossing(at: (rate: number) => number): number {
  const steps = [0, 0.001, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.3, 0.5, 0.75, 1, 2, 5, 10, 100]
  const below = [0, -0.001, -0.01, -0.05, -0.1, -0.2, -0.3, -0.5, -0.7, -0.9, -0.99]
  for (const line of [steps, below]) {
    for (let i = 1; i < line.length; i += 1) {
      let low = line[i - 1]!
      let high = line[i]!
      const start = at(low)
      if (start === 0) return low
      if (Math.sign(start) === Math.sign(at(high))) continue
      for (let n = 0; n < 200 && Math.abs(high - low) > 1e-15; n += 1) {
        const middle = (low + high) / 2
        if (Math.sign(at(middle)) === Math.sign(start)) low = middle
        else high = middle
      }
      return (low + high) / 2
    }
  }
  throw FormulaError.NUM
}

const all = (args: Arg[]) => args.flatMap((arg) => list(arg))

const TOTALS: Record<number, (args: Arg[]) => number> = {
  1: (args) => mean(numbers(args)),
  2: (args) => numbers(args).length,
  3: (args) => all(args).filter((value) => value !== null).length,
  4: (args) => most(numbers(args)),
  5: (args) => least(numbers(args)),
  6: (args) => numbers(args).reduce((total, value) => total * value, 1),
  7: (args) => Math.sqrt(variance(numbers(args), true)),
  8: (args) => Math.sqrt(variance(numbers(args), false)),
  9: (args) => sum(numbers(args)),
  10: (args) => variance(numbers(args), true),
  11: (args) => variance(numbers(args), false),
}

const deviation =
  (sample: boolean) =>
  (...args: Arg[]) =>
    Math.sqrt(variance(numbers(args), sample))
const spread =
  (sample: boolean) =>
  (...args: Arg[]) =>
    variance(numbers(args), sample)
const atPercentile = (from: Arg, at: Arg) => percentile(numbers([from]), num(at))
const atQuartile = (from: Arg, at: Arg) => percentile(numbers([from]), Math.floor(num(at)) / 4)
const ranked = (...args: Arg[]) => rank(args, false)
const commonest = (...args: Arg[]) => mode(numbers(args))

export const SHEET_FUNCTIONS: Record<string, (...args: never[]) => unknown> = {
  // The parser's own made ROUNDUP(8,0) 9, and lost a hundredth from an exact half.
  ROUND: (value: Arg, digits: Arg) => rounded(num(value), Math.trunc(num(digits))),
  ROUNDUP: (value: Arg, digits: Arg) => rounded(num(value), Math.trunc(num(digits)), 'up'),
  ROUNDDOWN: (value: Arg, digits: Arg) => rounded(num(value), Math.trunc(num(digits)), 'down'),
  SUM: (...args: Arg[]) => sum(numbers(args)),
  AVERAGE: (...args: Arg[]) => mean(numbers(args)),
  // An error in a range is not a number to COUNT, and is something there to COUNTA.
  COUNT: (...args: Arg[]) =>
    args
      .flatMap((arg) => (Array.isArray(arg.value) ? arg.value.flat() : [arg.value]))
      .filter((value) => typeof value === 'number').length,
  COUNTA: (...args: Arg[]) =>
    args
      .flatMap((arg) => (Array.isArray(arg.value) ? arg.value.flat() : [arg.value]))
      .filter((value) => value !== null && value !== undefined).length,
  COUNTBLANK: (range: Arg) => list(range).filter((value) => value === null || value === '').length,
  MAX: (...args: Arg[]) => most(numbers(args)),
  MIN: (...args: Arg[]) => least(numbers(args)),
  MEDIAN: (...args: Arg[]) => percentile(numbers(args), 0.5),
  LARGE: (range: Arg, k: Arg) => nth(sorted(numbers([range])).reverse(), num(k)),
  SMALL: (range: Arg, k: Arg) => nth(sorted(numbers([range])), num(k)),
  RANK: ranked,
  'RANK.EQ': ranked,
  'RANK.AVG': (...args: Arg[]) => rank(args, true),
  MODE: commonest,
  'MODE.SNGL': commonest,
  STDEV: deviation(true),
  'STDEV.S': deviation(true),
  STDEVP: deviation(false),
  'STDEV.P': deviation(false),
  VAR: spread(true),
  'VAR.S': spread(true),
  VARP: spread(false),
  'VAR.P': spread(false),
  PERCENTILE: atPercentile,
  'PERCENTILE.INC': atPercentile,
  QUARTILE: atQuartile,
  'QUARTILE.INC': atQuartile,
  SUBTOTAL: (which: Arg, ...args: Arg[]) => {
    const total = TOTALS[Math.floor(num(which)) % 100]
    if (!total) throw FormulaError.VALUE
    return total(args)
  },
  SUMPRODUCT: (...args: Arg[]) => {
    const lines = args.map(list)
    if (lines.some((line) => line.length !== lines[0]!.length)) throw FormulaError.VALUE
    return sum(
      lines[0]!.map((_, at) =>
        lines.reduce(
          (product, line) =>
            product * (typeof noError(line[at]) === 'number' ? (line[at] as number) : 0),
          1,
        ),
      ),
    )
  },

  COUNTIF: (range: Arg, wanted: Arg) => where([range, wanted]).at.length,
  SUMIF: (reader: Refs, range: Ref, wanted: Ref, values?: Ref) =>
    sum(chosen(reader, range, wanted, values)),
  AVERAGEIF: (reader: Refs, range: Ref, wanted: Ref, values?: Ref) =>
    mean(chosen(reader, range, wanted, values)),
  COUNTIFS: (...pairs: Arg[]) => where(pairs).at.length,
  SUMIFS: (values: Arg, ...pairs: Arg[]) => sum(picked(values, pairs)),
  AVERAGEIFS: (values: Arg, ...pairs: Arg[]) => mean(picked(values, pairs)),
  MAXIFS: (values: Arg, ...pairs: Arg[]) => most(picked(values, pairs)),
  MINIFS: (values: Arg, ...pairs: Arg[]) => least(picked(values, pairs)),

  MATCH: (wanted: Arg, range: Arg, how?: Arg) => {
    const rows = grid(range)
    if (rows.length > 1 && (rows[0]?.length ?? 0) > 1) throw FormulaError.NA
    const at = find(one(wanted), rows.flat(), Math.sign(num(how, 1)))
    if (at < 0) throw FormulaError.NA
    return at + 1
  },
  XLOOKUP: (wanted: Arg, from: Arg, back: Arg, missing?: Arg, how?: Arg, way?: Arg) => {
    const line = list(from)
    const values = list(back)
    if (values.length !== line.length) throw FormulaError.VALUE
    const kind = num(how, 0)
    const value = one(wanted)
    const last = num(way, 1) < 0
    let at = last
      ? line.length - 1 - find(value, [...line].reverse(), 0, kind === 2)
      : find(value, line, 0, kind === 2)
    if (at >= line.length) at = -1
    if (at < 0 && (kind === -1 || kind === 1)) {
      line.forEach((other, place) => {
        if (other === null || typeof other !== typeof value) return
        const gap = order(other, value)
        if (
          (kind < 0 ? gap < 0 : gap > 0) &&
          (at < 0 || (kind < 0 ? order(other, line[at]) > 0 : order(other, line[at]) < 0))
        )
          at = place
      })
    }
    if (at < 0) {
      if (given(missing)) return one(missing) ?? ''
      throw FormulaError.NA
    }
    return noError(values[at]) ?? 0
  },
  VLOOKUP: (...args: Arg[]) => lookUp(args, true),
  HLOOKUP: (...args: Arg[]) => lookUp(args, false),
  // The parser hands INDEX, IF and CHOOSE itself first; to the first two, cells not yet read.
  INDEX: (parser: Reader, range: unknown, row: unknown, column?: unknown) => {
    const rows = grid({ value: parser.retrieveRef(range) })
    const wide = rows[0]?.length ?? 0
    const at = (value: unknown) =>
      Math.trunc(
        num({ value: value === null || value === undefined ? 0 : parser.retrieveRef(value) }),
      )
    // One number into a single row counts along it.
    const [r, c] =
      column === undefined
        ? rows.length === 1 && wide > 1
          ? [1, at(row)]
          : [at(row), 1]
        : [at(row), at(column)]
    if (r < 0 || c < 0) throw FormulaError.VALUE
    if (r > rows.length || c > wide) throw FormulaError.REF
    if (r && c) return noError(rows[r - 1]![c - 1]) ?? 0
    const lines = r ? [rows[r - 1]!] : rows
    return c ? lines.map((line) => [line[c - 1]]) : lines
  },
  IF: (parser: Reader, test: unknown, yes?: unknown, no?: unknown) => {
    const cells = grid({ value: test === null ? 0 : parser.retrieveRef(test) })
    const pick = (value: unknown, r: number, c: number) => {
      const from = value === null ? 0 : parser.retrieveRef(value)
      return Array.isArray(from)
        ? ((from[from.length > 1 ? r : 0]?.[(from[0]?.length ?? 1) > 1 ? c : 0] as unknown) ?? 0)
        : (from ?? 0)
    }
    const chosen = (value: unknown, r: number, c: number) =>
      truth(value)
        ? yes === undefined
          ? true
          : pick(yes, r, c)
        : no === undefined
          ? false
          : pick(no, r, c)
    if (cells.length * (cells[0]?.length ?? 1) > 1)
      return cells.map((line, r) => line.map((value, c) => chosen(value, r, c)))
    return chosen(cells[0]?.[0] ?? null, 0, 0)
  },
  CHOOSE: (_: unknown, which: Arg, ...values: Arg[]) => {
    const value = values[Math.floor(num(which)) - 1]
    if (!value) throw FormulaError.VALUE
    return one(value) ?? 0
  },

  IFERROR: (value: Arg, otherwise: Arg) => {
    const first = Array.isArray(value.value) ? value.value[0]?.[0] : value.value
    return first instanceof FormulaError ? (one(otherwise) ?? '') : (first ?? 0)
  },
  IFNA: (value: Arg, otherwise: Arg) => {
    const first = Array.isArray(value.value) ? value.value[0]?.[0] : value.value
    return first instanceof FormulaError && first.error === '#N/A'
      ? (one(otherwise) ?? '')
      : (noError(first) ?? 0)
  },
  SWITCH: (value: Arg, ...rest: Arg[]) => {
    const wanted = one(value)
    for (let i = 0; i + 1 < rest.length; i += 2)
      if (same(one(rest[i]), wanted)) return one(rest[i + 1]) ?? 0
    if (rest.length % 2) return one(rest[rest.length - 1]) ?? 0
    throw FormulaError.NA
  },

  UPPER: (text: Arg) => toText(one(text)).toUpperCase(),
  LOWER: (text: Arg) => toText(one(text)).toLowerCase(),
  TRIM: (text: Arg) => toText(one(text)).replace(/ +/g, ' ').replace(/^ | $/g, ''),
  VALUE: (text: Arg) => num(text),
  SUBSTITUTE: (text: Arg, old: Arg, fresh: Arg, which?: Arg) => {
    const words = toText(one(text))
    const from = toText(one(old))
    const to = toText(one(fresh))
    if (!from) return words
    if (!given(which)) return words.split(from).join(to)
    let at = -1
    for (let n = Math.floor(num(which)); n > 0; n -= 1) {
      at = words.indexOf(from, at < 0 ? 0 : at + from.length)
      if (at < 0) return words
    }
    return at < 0 ? words : words.slice(0, at) + to + words.slice(at + from.length)
  },
  TEXTJOIN: (between: Arg, skip: Arg, ...args: Arg[]) => {
    const words = all(args).map(toText)
    return (flag(skip, true) ? words.filter((word) => word !== '') : words).join(
      toText(one(between)),
    )
  },

  PMT: (rate: Arg, periods: Arg, now: Arg, later?: Arg, due?: Arg) =>
    payment(num(rate), num(periods), num(now), num(later, 0), num(due, 0)),
  IPMT: (rate: Arg, period: Arg, periods: Arg, now: Arg, later?: Arg, due?: Arg) =>
    interest(num(rate), num(period), num(periods), num(now), num(later, 0), num(due, 0)),
  PPMT: (rate: Arg, period: Arg, periods: Arg, now: Arg, later?: Arg, due?: Arg) =>
    payment(num(rate), num(periods), num(now), num(later, 0), num(due, 0)) -
    interest(num(rate), num(period), num(periods), num(now), num(later, 0), num(due, 0)),
  FV: (rate: Arg, periods: Arg, paid: Arg, now?: Arg, due?: Arg) =>
    futureValue(num(rate), num(periods), num(paid), num(now, 0), num(due, 0)),
  PV: (rate: Arg, periods: Arg, paid: Arg, later?: Arg, due?: Arg) => {
    const [r, n, p, f, d] = [num(rate), num(periods), num(paid), num(later, 0), num(due, 0)]
    return r === 0 ? -(f + p * n) : -(f + (p * (1 + r * d) * (grown(r, n) - 1)) / r) / grown(r, n)
  },
  NPER: (rate: Arg, paid: Arg, now: Arg, later?: Arg, due?: Arg) => {
    const [r, p, v, f, d] = [num(rate), num(paid), num(now), num(later, 0), num(due, 0)]
    if (r === 0) return -(v + f) / p
    const each = p * (1 + r * d)
    return Math.log((each - f * r) / (v * r + each)) / Math.log(1 + r)
  },
  RATE: (periods: Arg, paid: Arg, now: Arg, later?: Arg, due?: Arg) => {
    const [n, p, v, f, d] = [num(periods), num(paid), num(now), num(later, 0), num(due, 0)]
    return crossing((rate) => futureValue(rate, n, p, v, d) - f)
  },
  NPV: (rate: Arg, ...flows: Arg[]) =>
    sum(numbers(flows).map((flow, at) => flow / grown(num(rate), at + 1))),
  IRR: (range: Arg) => {
    const flows = numbers([range])
    if (!flows.some((flow) => flow > 0) || !flows.some((flow) => flow < 0)) throw FormulaError.NUM
    return crossing((rate) => sum(flows.map((flow, at) => flow / grown(rate, at))))
  },
  SLN: (cost: Arg, left: Arg, life: Arg) => {
    if (num(life) === 0) throw FormulaError.DIV0
    return (num(cost) - num(left)) / num(life)
  },
}

/** Functions of one value that Excel also takes a whole range through, as in SUMPRODUCT((MONTH(A2:A99)=1)*C2:C99). Of words, and of numbers. */
const OF_WORDS = [
  'LEFT',
  'RIGHT',
  'MID',
  'LEN',
  'UPPER',
  'LOWER',
  'PROPER',
  'TRIM',
  'SUBSTITUTE',
  'FIND',
  'SEARCH',
  'EXACT',
  'VALUE',
  'ISNUMBER',
  'ISTEXT',
  'ISBLANK',
  'ISERROR',
  'IFERROR',
  'IFNA',
]
const OF_NUMBERS = [
  'TEXT',
  'YEAR',
  'MONTH',
  'DAY',
  'WEEKDAY',
  'WEEKNUM',
  'EDATE',
  'EOMONTH',
  'DATE',
  'ROUND',
  'ROUNDUP',
  'ROUNDDOWN',
  'INT',
  'ABS',
  'SQRT',
  'MOD',
]

type Call = (...args: unknown[]) => unknown

/**
 * The function worked out cell by cell when it is handed a range. TEXT reads a typed date as its
 * day, and takes a format with a bare sign in it, "₦#,##0", as Excel does.
 */
function throughRanges(name: string, blank: unknown, work: Call): Call {
  const single = (args: Arg[]): unknown => {
    const [first, format, ...rest] = args
    if (name !== 'TEXT' || !first || !format) return work(...args)
    const day = Array.isArray(first.value) ? null : dayOf(first.value)
    const code = typeof format.value === 'string' ? quotedFormat(format.value) : format.value
    return work(
      day === null ? first : { ...first, value: day },
      { ...format, value: code },
      ...rest,
    )
  }
  return (...given) => {
    const args = given as Arg[]
    const rows = args.map((arg) =>
      arg && Array.isArray(arg.value) ? (arg.value as unknown[][]) : null,
    )
    const tall = Math.max(1, ...rows.map((row) => row?.length ?? 1))
    const wide = Math.max(1, ...rows.map((row) => row?.[0]?.length ?? 1))
    if (tall * wide === 1) return single(args)
    return Array.from({ length: tall }, (_, r) =>
      Array.from({ length: wide }, (_, c) => {
        try {
          return single(
            args.map((arg, at) => {
              const from = rows[at]
              if (!from) return arg
              const line = from[from.length === 1 ? 0 : r]
              const place = (from[0]?.length ?? 1) === 1 ? 0 : c
              const value = line && place < line.length ? line[place] : FormulaError.NA
              return {
                ...arg,
                value: value ?? (name === 'ISBLANK' ? null : blank),
                isArray: false,
                isRangeRef: false,
                isCellRef: true,
              }
            }),
          )
        } catch (error) {
          if (error instanceof FormulaError) return error
          throw error
        }
      }),
    )
  }
}

/**
 * The parser's operators as Excel has them: over a whole range at once ((A1:A9="Rice")*B1:B9, which
 * it took the first cell of), words alike whatever their case, and a typed date as its day beside a
 * number.
 */
export function mendOperators(parser: unknown): void {
  const { utils } = parser as {
    utils: { _applyInfix: Apply; _applyPrefix: (signs: string[], value: unknown) => unknown }
  }
  // A column or row held still, $F:$F, was read with its $ as a letter: a column that is not there.
  const names = utils as unknown as {
    columnNameToNumber: (name: string) => number
    parseRow: (row: string) => unknown
  }
  const [columnOf, rowOf] = [names.columnNameToNumber.bind(utils), names.parseRow.bind(utils)]
  names.columnNameToNumber = (name) => columnOf(name.replaceAll('$', ''))
  names.parseRow = (row) => rowOf(String(row).replaceAll('$', ''))
  const { functions } = parser as { functions: Record<string, Call | undefined> }
  for (const [names, blank] of [
    [OF_WORDS, ''],
    [OF_NUMBERS, 0],
  ] as const) {
    for (const name of names)
      if (functions[name]) functions[name] = throughRanges(name, blank, functions[name])
  }
  // How many of each of a list's values there are: what SUMPRODUCT(1/COUNTIF(A2:A9,A2:A9)) counts the different ones by.
  const counted = functions.COUNTIF!
  functions.COUNTIF = (range, wanted) => {
    const { value } = wanted as Arg
    if (!Array.isArray(value) || value.length * (value[0]?.length ?? 1) === 1)
      return counted(range, wanted)
    return (value as unknown[][]).map((line) =>
      line.map((each) => (each instanceof FormulaError ? each : counted(range, { value: each }))),
    )
  }
  const infix = utils._applyInfix.bind(utils)
  const single = (left: unknown, sign: string, right: unknown): unknown => {
    let [a, b] = [left, right]
    if (/^[=<>]/.test(sign)) {
      if (typeof a === 'string' && typeof b === 'string')
        [a, b] = [a.toLowerCase(), b.toLowerCase()]
      else if (typeof a === 'number') b = dayOf(b) ?? b
      else if (typeof b === 'number') a = dayOf(a) ?? a
    } else if (sign !== '&') [a, b] = [dayOf(a) ?? a, dayOf(b) ?? b]
    try {
      return infix({ val: a, isArray: false }, sign, { val: b, isArray: false })
    } catch (error) {
      if (error instanceof FormulaError) return error
      throw error
    }
  }
  utils._applyInfix = (left, sign, right) => {
    const [a, b] = [left.val, right.val].map((value) =>
      Array.isArray(value) ? (value as unknown[][]) : [[value]],
    )
    const tall = Math.max(a!.length, b!.length)
    const wide = Math.max(a![0]?.length ?? 1, b![0]?.length ?? 1)
    const from = (rows: unknown[][], r: number, c: number) => {
      const line = rows.length === 1 ? rows[0]! : rows[r]
      return line && (line.length === 1 || c < line.length)
        ? (line[line.length === 1 ? 0 : c] ?? null)
        : FormulaError.NA
    }
    const out = Array.from({ length: tall }, (_, r) =>
      Array.from({ length: wide }, (_, c) => single(from(a!, r, c), sign, from(b!, r, c))),
    )
    return tall * wide === 1 ? out[0]![0] : out
  }
  // -- is how a TRUE is made a 1 to be counted.
  const signed = (signs: string[], value: unknown): unknown => {
    if (value instanceof FormulaError || !signs.includes('-')) return value
    try {
      return toNumber(value) * (signs.filter((sign) => sign === '-').length % 2 ? -1 : 1)
    } catch (error) {
      if (error instanceof FormulaError) return error
      throw error
    }
  }
  utils._applyPrefix = (signs, value) =>
    Array.isArray(value)
      ? (value as unknown[][]).map((line) => line.map((cell) => signed(signs, cell)))
      : signed(signs, value)
}

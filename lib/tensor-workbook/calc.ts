// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
// biome-ignore-all lint/style/noNonNullAssertion: kept as the web's copy has it
/**
 * What a spreadsheet's cells come to: each is kept as typed (a number, words, or a formula starting
 * with =), and worked out here as a spreadsheet does. A copy of tensor-by-cencori's
 * app/lib/tensor/sheet-calc.ts, so a formula comes to the same on the desktop as on the web.
 * Change them together.
 */
import FormulaParser from 'fast-formula-parser'

import { mendOperators, SHEET_FUNCTIONS } from './functions'
import { quickOf } from './quick'

/** One sheet (a tab): its name, and its cells row by row, as typed. */
export type Sheet = {
  /** Rows out of sight, which SUBTOTAL leaves out: by a filter always, by hand only when asked (109). */
  hidden?: { hasFilter: boolean; is: (row: number) => boolean }
  name: string
  rows: string[][]
}
export type Value = number | string | boolean | null
/** A worked-out cell: its value, or the error it came to ("#DIV/0!"). */
export type Computed = { value: Value } | { error: string }

export const MAX_SHEETS = 10
export const MAX_ROWS = 2000
/** A to AZ. */
export const MAX_COLUMNS = 52
export const MAX_CELL_CHARS = 2000
export const MAX_SHEET_NAME_CHARS = 31

/** 0 is A, 25 is Z, 26 is AA. */
export function columnName(index: number): string {
  let n = index + 1
  let name = ''
  while (n > 0) {
    const rest = (n - 1) % 26
    name = String.fromCharCode(65 + rest) + name
    n = Math.floor((n - 1) / 26)
  }
  return name
}

/** A cell's name from its place, counted from 0: (1, 2) is C2. */
export function cellName(row: number, col: number): string {
  return `${columnName(col)}${row + 1}`
}

/** A cell's place, counted from 0, from its name ("C2"); null when it is not one. */
export function parseCell(name: string): { row: number; col: number } | null {
  const match = /^\s*([A-Za-z]{1,2})([1-9]\d{0,5})\s*$/.exec(name)
  if (!match) return null
  let col = 0
  for (const letter of match[1]!.toUpperCase()) col = col * 26 + (letter.charCodeAt(0) - 64)
  return { row: Number(match[2]) - 1, col: col - 1 }
}

export function isFormula(raw: string): boolean {
  return raw.length > 1 && raw.startsWith('=')
}

const NUMBER = /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?(?:[eE][-+]?\d+)?$/

/**
 * What a typed cell that is not a formula holds: a number ("1,200", "12.5", "15%"), TRUE or FALSE,
 * or its words. A leading ' keeps it as words ("'007").
 */
export function literal(raw: string): Value {
  if (raw === '') return null
  if (raw.startsWith("'")) return raw.slice(1)
  const text = raw.trim()
  if (/^(true|false)$/i.test(text)) return text.toLowerCase() === 'true'
  const percent = text.endsWith('%')
  const body = percent ? text.slice(0, -1).trim() : text
  if (/\d/.test(body) && NUMBER.test(body)) {
    const number = Number(body.replace(/,/g, ''))
    if (Number.isFinite(number)) return percent ? number / 100 : number
  }
  return raw
}

const { FormulaError } = FormulaParser

/** A formula's result as kept: one value, or its error. */
function settle(result: unknown): Computed {
  if (result instanceof FormulaError) return { error: result.error }
  if (Array.isArray(result)) return settle(Array.isArray(result[0]) ? result[0][0] : result[0])
  if (result === null || result === undefined) return { value: 0 }
  if (typeof result === 'number')
    return Number.isFinite(result) ? { value: result } : { error: '#NUM!' }
  if (typeof result === 'string' || typeof result === 'boolean') return { value: result }
  return { error: '#VALUE!' }
}

/** A formula worked out before: the single cells it read, what each held then, and what it came to. */
type Known = {
  read: { row: number; col: number; sheet: string; value: unknown }[]
  result: Computed
}
/**
 * Formulas worked out before, by where they are and what they say. In a long list nearly every one
 * comes to what it did before the last change, and reading it again is most of the work: one whose
 * cells all hold what they held is not. One that reads a range, or changes by itself, is never kept.
 */
const known = new Map<string, Known>()
const MOST_KNOWN = 60_000
const CHANGES_ALONE = /\b(?:TODAY|NOW|RAND|RANDBETWEEN|INDIRECT|OFFSET|SUBTOTAL)\s*\(/i
const alike = (one: unknown, other: unknown): boolean =>
  one instanceof FormulaError || other instanceof FormulaError
    ? one instanceof FormulaError && other instanceof FormulaError && one.error === other.error
    : Object.is(one, other)

/**
 * Every cell of a spreadsheet worked out, in the shape of its rows: a formula's result, or the
 * value typed. A formula that leads back to itself is #REF!, a function it does not know #NAME?,
 * and one that cannot be read #ERROR!.
 *
 * One formula is read at a time, never one inside another: the parser keeps its place in the
 * formula it is reading, and starting a second lost it (a total of cells not yet worked out came
 * to an error, and what used that total showed 0). So a formula that meets a cell not worked out
 * yet stops, that cell is done first, and it is read again.
 *
 * `figures`: the same sheets with every formula's figure in its place, when they are known already
 * (an Excel file keeps them). Each formula is then worked out on its own, from those.
 * `only`: the sheets (counted from 0) whose figures are wanted. Of the others, no more is worked
 * out than those need, and the rest of their formulas are left empty.
 */
export function computeSheets(
  sheets: Sheet[],
  figures?: Sheet[],
  only?: ReadonlySet<number>,
): Computed[][][] {
  const byName = new Map(sheets.map((sheet, index) => [sheet.name.toLowerCase(), index]))
  const kept: (Computed | undefined)[][][] = sheets.map((sheet) =>
    sheet.rows.map((row) =>
      row.map((raw) => (isFormula(raw) ? undefined : { value: literal(raw) })),
    ),
  )
  const widths = sheets.map((sheet) =>
    sheet.rows.reduce((most, row) => Math.max(most, row.length), 0),
  )
  type Place = { sheet: number; row: number; col: number }
  const keyOf = (at: Place) => `${at.sheet}:${at.row}:${at.col}`
  /** The formulas begun, each waiting for the one after it, with the cells it still needs. */
  const waiting: { at: Place; needs: Place[] }[] = []
  const begun = new Set<string>()
  /** The cells the formula being read met first that are not worked out yet. */
  let missing: Place[] = []

  /** A cell for the parser. One not worked out goes to `found`; one that waits for this very formula is #REF!. */
  const read = (at: Place, found: Place[]): unknown => {
    // Nowhere on a sheet: that formula's mistake, and never a reason not to open the file.
    if (at.row < 0 || at.col < 0) return FormulaError.REF
    if (figures) {
      const raw = figures[at.sheet]?.rows[at.row]?.[at.col] ?? ''
      return /^#[A-Z0-9/]+[!?]?$/.test(raw) ? new FormulaError(raw) : literal(raw)
    }
    const row = kept[at.sheet]?.[at.row]
    if (!row || at.col >= row.length) return null
    const cell = row[at.col]
    if (cell) return 'error' in cell ? new FormulaError(cell.error) : cell.value
    if (begun.has(keyOf(at))) {
      circled = true
      return FormulaError.REF
    }
    found.push(at)
    return 0
  }

  /** Whether a cell still being worked out was read: what was read with it is not to be kept. */
  let circled = false
  /** Ranges read more than once, kept whole: a list of lookups reads the same columns for every row. */
  const ranges = new Map<string, unknown[][] | null>()
  let rangeRoom = 4_000_000

  /** Which hidden rows the formula being read passes over. */
  let passes: 'all' | 'filtered' | null = null
  /** The single cells the formula being read has read; null once it reads a range. */
  let trail: Known['read'] | null = null
  const parser = new FormulaParser({
    functions: SHEET_FUNCTIONS,
    onCell: ({ sheet, row, col }) => {
      const index = byName.get(sheet.toLowerCase())
      if (index === undefined) return FormulaError.REF
      const found: Place[] = []
      const value = read({ sheet: index, row: row - 1, col: col - 1 }, found)
      if (!missing.length) missing = found
      trail?.push({ col: col - 1, row: row - 1, sheet: sheet.toLowerCase(), value })
      return value
    },
    onRange: (range) => {
      trail = null
      const index = byName.get(range.sheet.toLowerCase())
      if (index === undefined) return [[FormulaError.REF]]
      // A whole column (A:A) or row reaches to the end of the sheet as it is, not a million rows.
      const lastRow = Math.min(range.to.row, Math.max(sheets[index]!.rows.length, range.from.row))
      const lastCol = Math.min(range.to.col, Math.max(widths[index]!, range.from.col))
      const spot = passes
        ? null
        : `${index}:${range.from.row}:${range.from.col}:${lastRow}:${lastCol}`
      const already = spot === null ? null : ranges.get(spot)
      if (already) return already
      circled = false
      const found: Place[] = []
      const out: unknown[][] = []
      for (let row = range.from.row; row <= lastRow; row += 1) {
        const hidden = passes && sheets[index]!.hidden
        if (hidden && (passes === 'all' || hidden.hasFilter) && hidden.is(row - 1)) continue
        const line: unknown[] = []
        for (let col = range.from.col; col <= lastCol; col += 1)
          line.push(read({ sheet: index, row: row - 1, col: col - 1 }, found))
        out.push(line)
      }
      if (!missing.length) missing = found
      const size = out.length * (out[0]?.length ?? 0)
      if (spot !== null && !found.length && !circled && size > 100) {
        // Kept the second time it is asked for: running totals each read a range of their own.
        if (already === undefined) ranges.set(spot, null)
        else if (size <= rangeRoom) {
          rangeRoom -= size
          ranges.set(spot, out)
        }
      }
      return out.length ? out : [[null]]
    },
  })

  mendOperators(parser)

  const workOut = (at: Place): Computed => {
    const { name } = sheets[at.sheet]!
    const formula = sheets[at.sheet]!.rows[at.row]![at.col]!.slice(1)
    const quick = quickOf(formula)
    if (quick) {
      const found: Place[] = []
      const figures: number[] = []
      for (const cell of quick.cells) {
        const value = read({ sheet: at.sheet, row: cell.row, col: cell.col }, found)
        if (value === null) figures.push(0)
        else if (typeof value === 'number') figures.push(value)
      }
      if (found.length) {
        missing = found
        return { value: 0 }
      }
      const result = figures.length === quick.cells.length ? quick.run(figures) : Number.NaN
      if (Number.isFinite(result)) return { value: result }
    }
    const key = `${name}\n${at.row}:${at.col}\n${formula}`
    const before = known.get(key)
    if (before) {
      const found: Place[] = []
      const isSame = before.read.every((one) => {
        const index = byName.get(one.sheet)
        if (index === undefined) return false
        const value = read({ sheet: index, row: one.row, col: one.col }, found)
        // Not worked out yet: that one first, then this is looked at again.
        return found.length > 0 || alike(value, one.value)
      })
      if (found.length) {
        missing = found
        return before.result
      }
      if (isSame) return before.result
    }
    trail = []
    const done = parsed(at, formula)
    if (missing.length) return done
    if (trail && !CHANGES_ALONE.test(formula)) {
      if (known.size >= MOST_KNOWN) known.clear()
      known.set(key, { read: trail, result: done })
    } else known.delete(key)
    return done
  }

  const parsed = (at: Place, written: string): Computed => {
    // Rows held still, $2:$3, which the parser cannot read; the words in quotes are left alone.
    const formula = /\$\d+:/.test(written)
      ? written.replace(/"[^"]*"|(?<![A-Za-z\d$])\$?(\d+):\$?(\d+)(?!\d)/g, (all, one, other) =>
          one ? `${one}:${other}` : all,
        )
      : written
    const subtotal = /^\s*SUBTOTAL\(\s*(\d+)\s*,[^()]*\)\s*$/i.exec(formula)
    passes = subtotal ? (Number(subtotal[1]) > 100 ? 'all' : 'filtered') : null
    try {
      return settle(
        parser.parse(formula, {
          sheet: sheets[at.sheet]!.name,
          row: at.row + 1,
          col: at.col + 1,
        }),
      )
    } catch (error) {
      return error instanceof FormulaError
        ? { error: /not implemented/i.test(error.message ?? '') ? '#NAME?' : error.error }
        : { error: '#ERROR!' }
    }
  }

  const start = (at: Place) => {
    waiting.push({ at, needs: [] })
    begun.add(keyOf(at))
  }
  sheets.forEach((sheet, index) => {
    if (only && !only.has(index)) return
    sheet.rows.forEach((cells, row) => {
      cells.forEach((_, col) => {
        if (kept[index]![row]![col]) return
        start({ sheet: index, row, col })
        while (waiting.length) {
          const { at, needs } = waiting[waiting.length - 1]!
          const next = needs.pop()
          if (next) {
            if (!kept[next.sheet]![next.row]![next.col]) start(next)
            continue
          }
          missing = []
          const result = workOut(at)
          if (missing.length) {
            // Last first, so they are done from the top: a running balance finds the row above done.
            waiting[waiting.length - 1]!.needs = missing.reverse()
            continue
          }
          kept[at.sheet]![at.row]![at.col] = result
          waiting.pop()
          begun.delete(keyOf(at))
        }
      })
    })
  })
  return kept as Computed[][][]
}

/** A worked-out cell as a spreadsheet shows it: 0.30000000000000004 as 0.3, TRUE, #DIV/0!. */
export function shownValue(cell: Computed | undefined): string {
  if (!cell) return ''
  if ('error' in cell) return cell.error
  const { value } = cell
  if (value === null) return ''
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'number') return String(Number(value.toPrecision(12)))
  return value
}

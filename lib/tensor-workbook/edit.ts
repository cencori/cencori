// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/**
 * Changes cells of a workbook inside its own file: only those cells, and the figures that follow
 * from them, are written, so all else in it (colours, charts, dropdowns, macros) stays byte for
 * byte as it was. The parts of the file are changed as text, since reading them into objects and
 * writing them back is where other programs lose what they do not know.
 */
import SSF from './vendor/ssf'
import { type Computed, columnName, computeSheets, type Sheet } from './calc'
import { type LookPatch, looksOf } from './looks'
import type { CellValue, SheetCell, Workbook } from './workbook'
import { formatOf, isFiltered, movedFormula, placeOf, readWorkbook, typed } from './workbook'
import {
  EditError,
  escaped,
  LAID_OUT,
  type Parts,
  partsOf,
  recalculated,
  withAttribute,
} from './write'
import { attribute, bookOf, decoded, openPackage, type Package } from './xml'

export type CellEdit = {
  column: number
  /** What changes of its look, on top of the style it has. */
  look?: LookPatch
  row: number
  /** Another sheet than the one being changed, by its place among all of them. */
  sheet?: number
  /** The style it takes, by number. */
  style?: number
  /** What is typed in it; without this or a value, what it holds is left alone. */
  text?: string
  /** What it holds, taken as it is rather than read as typing is. */
  value?: CellValue
}

export { EditError } from './write'

/** Past this many formulas, working them out again after each change would hold the window up. */
const MAX_FORMULAS = 120_000

/** Functions newer than Excel 2007, which its files name with this prefix: without it Excel shows #NAME?. */
const NEWER =
  /(?<![\w.])(XLOOKUP|XMATCH|MAXIFS|MINIFS|TEXTJOIN|CONCAT|SWITCH|IFS|IFNA|DAYS|RANK\.EQ|RANK\.AVG|MODE\.SNGL|STDEV\.S|STDEV\.P|VAR\.S|VAR\.P|PERCENTILE\.INC|QUARTILE\.INC)(?=\s*\()/gi
/** Newer still, and their results spill over other cells, which is not written here. */
const SPILLS =
  /(?<![\w.])(FILTER|SORT|SORTBY|UNIQUE|SEQUENCE|RANDARRAY|LET|LAMBDA|VSTACK|HSTACK|TOCOL|TOROW)\s*\(/i

export const outsideQuotes = (formula: string, change: (part: string) => string): string =>
  formula
    .split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/)
    .map((part, at) => (at % 2 ? part : change(part)))
    .join('')

// ---- What was typed -------------------------------------------------------------------------

type Entry =
  | { formula: string; format?: string }
  | { format?: string; value: boolean | number | string | null }

const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')

/** A day typed as 2026-03-05, 5 Mar 2026 or 5/3/2026, as Excel's count of days; null when it is not one. */
function dayTyped(text: string, monthFirst: boolean): number | null {
  const named = /^(\d{1,2})[ -]([a-z]{3,9})\.?,?[ -](\d{4})$/i.exec(text)
  const turned = /^([a-z]{3,9})\.? (\d{1,2}),? (\d{4})$/i.exec(text)
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text)
  const slashed = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(text)
  const monthOf = (word = '') => {
    const at = MONTHS.indexOf(word.slice(0, 3).toLowerCase())
    return at < 0 ? 0 : at + 1
  }
  const [year, month, day] = iso
    ? [iso[1], iso[2], iso[3]].map(Number)
    : named
      ? [Number(named[3]), monthOf(named[2]), Number(named[1])]
      : turned
        ? [Number(turned[3]), monthOf(turned[1]), Number(turned[2])]
        : slashed
          ? [slashed[3], slashed[monthFirst ? 1 : 2], slashed[monthFirst ? 2 : 1]].map(Number)
          : []
  if (!year || !month || !day || year < 1901 || year > 9999) return null
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return Math.round(date.getTime() / 86_400_000) + 25_569
}

/** What Excel would take the typed words for, given how the cell shows its figures. */
export function entryOf(text: string, code: string, date1904 = false, monthFirst = false): Entry {
  if (text === '') return { value: null }
  if (text.startsWith("'")) return { value: text.slice(1) }
  if (code === '@') return { value: text }
  if (/^=./.test(text)) return { formula: text.slice(1).trim() }
  const plain = text.trim()
  if (/^(true|false)$/i.test(plain)) return { value: plain.toLowerCase() === 'true' }
  const shape =
    /^([-+(]?)\s*([₦$£€])?\s*(-?)((?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?(?:e[-+]?\d+)?)\s*(%?)(\)?)$/i.exec(
      plain,
    )
  if (shape && /\d/.test(shape[4] ?? '') && (shape[1] === '(') === (shape[6] === ')')) {
    const [, before, sign, minus, digits = '', percent] = shape
    const size = Number(digits.replaceAll(',', ''))
    // A long run of digits (a phone or account number) loses its end as a number; 007 its start.
    const isName = !sign && !percent && (/^0\d/.test(digits) || /^\d{16,}$/.test(digits))
    if (Number.isFinite(size) && !isName) {
      const value = before === '-' || before === '(' || minus ? -size : size
      const isShare = code.includes('%')
      if (percent || (isShare && !sign)) {
        const places = /\.(\d+)/.exec(digits)?.[1]?.length ?? 0
        const share = Number((value / 100).toPrecision(15))
        return isShare ? { value: share } : { format: places ? '0.00%' : '0%', value: share }
      }
      if (code !== 'General') return { value }
      if (sign) {
        const places = digits.includes('.') ? '.00' : ''
        return { format: `"${sign}"#,##0${places};-"${sign}"#,##0${places}`, value }
      }
      return digits.includes(',')
        ? { format: digits.includes('.') ? '#,##0.00' : '#,##0', value }
        : { value }
    }
  }
  const [, dayWords = plain, hours, minutes] =
    /^(.*?)\s*(?:\b(\d{1,2}):(\d{2}))?$/.exec(plain) ?? []
  const time = hours ? (Number(hours) * 60 + Number(minutes)) / 1440 : 0
  if (time < 1 && Number(minutes ?? 0) < 60) {
    if (hours && !dayWords)
      return { format: SSF.is_date(code) ? undefined : 'hh:mm', value: time } as Entry
    const bare = code.replace(/"[^"]*"|\\./g, '').toLowerCase()
    const first = /[dm]/.exec(bare)?.[0]
    const day = dayTyped(dayWords, SSF.is_date(code) && first ? first === 'm' : monthFirst)
    if (day !== null) {
      const value = day + time - (date1904 ? 1462 : 0)
      return SSF.is_date(code)
        ? { value }
        : { format: hours ? 'd mmm yyyy hh:mm' : 'd mmm yyyy', value }
    }
  }
  return { value: text }
}

// ---- What follows from it -------------------------------------------------------------------

export type Place = { column: number; row: number; sheet: number }
export const keyOf = (at: Place): string => `${at.sheet}:${at.row}:${at.column}`

/** Whether a formula reads any of these cells. A name or a table's column may be anywhere, so it might. */
function reads(
  formula: string,
  home: number,
  sheets: Sheet[],
  changed: Map<number, Place[]>,
): boolean {
  let any = false
  const rest = formula
    .replace(/"(?:[^"]|"")*"/g, '""')
    .replace(
      /(?:(?:'((?:[^']|'')+)'|([\w.]+))!)?\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?(?![\w(])|(?:(?:'((?:[^']|'')+)'|([\w.]+))!)?\$?([A-Z]{1,3}):\$?([A-Z]{1,3})(?![\w(])/gi,
      (_, quoted, plain, left, top, right, bottom, wholeQuoted, wholePlain, first, last) => {
        const name = (quoted ?? plain ?? wholeQuoted ?? wholePlain)
          ?.replaceAll("''", "'")
          .toLowerCase()
        const sheet =
          name === undefined ? home : sheets.findIndex((one) => one.name.toLowerCase() === name)
        const from = placeOf(`${left ?? first}${top ?? 1}`)
        const to = placeOf(`${right ?? left ?? last}${bottom ?? top ?? 1_048_576}`)
        any ||= (changed.get(sheet) ?? []).some(
          (at) =>
            at.row >= from.row &&
            at.row <= to.row &&
            at.column >= from.column &&
            at.column <= to.column,
        )
        return ' '
      },
    )
  return any || /[A-Z_]\w*(?![\w(])/i.test(rest.replace(/\b(?:TRUE|FALSE)\b/gi, ''))
}

const same = (one: Computed | undefined, other: Computed | undefined): boolean => {
  if (!one || !other) return one === other
  if ('error' in one || 'error' in other)
    return 'error' in one && 'error' in other && one.error === other.error
  if (typeof one.value === 'number' && typeof other.value === 'number') {
    return Math.abs(one.value - other.value) <= Math.abs(one.value) * 1e-12
  }
  return one.value === other.value
}

/** A workbook's cells as the engine takes them, each as `read` gives it. */
const rowsOf = (book: Workbook, read: (cell: SheetCell) => string): Sheet[] =>
  book.all.map((sheet) => ({
    hidden: { hasFilter: isFiltered(sheet), is: (row) => sheet.heights.get(row) === 0 },
    name: sheet.name,
    rows: Array.from({ length: sheet.rowCount }, (_, row) => {
      const out: string[] = []
      for (const [column, cell] of sheet.cells.get(row) ?? []) {
        while (out.length < column) out.push('')
        out[column] = read(cell)
      }
      return out
    }),
  }))
const figureOf = (cell: SheetCell) =>
  cell.unknown ? '#N/A' : cell.error ? String(cell.value) : typed({ ...cell, formula: undefined })
const rawOf = (book: Workbook) => (cell: SheetCell) =>
  cell.formula ? book.names(cell.formula) : typed(cell)
const formulasIn = (book: Workbook): { at: Place; cell: SheetCell }[] =>
  book.all.flatMap((sheet, index) =>
    [...sheet.cells].flatMap(([row, line]) =>
      [...line].flatMap(([column, cell]) =>
        cell.formula ? [{ at: { column, row, sheet: index }, cell }] : [],
      ),
    ),
  )

type Figures = Map<string, { at: Place; done: Computed | null }>
type After = {
  /** Every formula there is after the change, and where it was before it. */
  formulas: { at: Place; formula: string; isTouched?: boolean; origin: Place | null }[]
  /** The cells changed by hand. */
  given: Map<string, Place>
  /** What every cell then holds. `fixed` puts a figure where a formula is not to be worked out. */
  rows: (fixed: (at: Place) => string | null) => Sheet[]
}

/**
 * The figures that move with a change. A formula we cannot work out as Excel did keeps Excel's
 * figure, unless something it reads has changed: then its figure is known to be out of date, and
 * it is left for Excel to work out.
 */
export function whatFollows(book: Workbook, after: After): Figures {
  const known = formulasIn(book)
  if (Math.max(known.length, after.formulas.length) > MAX_FORMULAS)
    throw new EditError(
      'This workbook has too many formulas to change here. Ask Tensor, or use Excel.',
    )
  if (!after.formulas.length) return new Map()
  const before = rowsOf(book, rawOf(book))
  const alone = computeSheets(before, rowsOf(book, figureOf))
  /** The figures kept as Excel has them, by where they were. */
  const kept = new Map<string, string>()
  for (const { at, cell } of known) {
    const ours = alone[at.sheet]?.[at.row]?.[at.column]
    const theirs: Computed = cell.error ? { error: String(cell.value) } : { value: cell.value ?? 0 }
    const isClose =
      ours &&
      'value' in ours &&
      typeof ours.value === 'number' &&
      typeof cell.value === 'number' &&
      Math.abs(ours.value - cell.value) <= Math.max(1e-6, Math.abs(cell.value) * 1e-6)
    if (!cell.unknown && (isClose || same(ours, theirs))) continue
    kept.set(keyOf(at), figureOf(cell))
    const cells = before[at.sheet]?.rows[at.row]
    if (cells) cells[at.column] = figureOf(cell)
  }
  const origins = new Map(
    after.formulas.flatMap(({ at, origin }) => (origin ? [[keyOf(at), keyOf(origin)]] : [])),
  )
  const rows = after.rows((at) => kept.get(origins.get(keyOf(at)) ?? '') ?? null)
  const [old, now] = [computeSheets(before), computeSheets(rows)]
  const out: Figures = new Map()
  const changed = new Map<number, Place[]>()
  const mark = (at: Place, into = changed) => {
    const had = into.get(at.sheet)
    if (had) had.push(at)
    else into.set(at.sheet, [at])
  }
  const staleOnly = new Map<number, Place[]>()
  for (const at of after.given.values()) mark(at)
  const formulas = after.formulas.filter(({ at }) => !after.given.has(keyOf(at)))
  const isKept = (origin: Place | null) => origin !== null && kept.has(keyOf(origin))
  for (const { at, isTouched, origin } of formulas) {
    if (isKept(origin)) {
      if (!isTouched) continue
      out.set(keyOf(at), { at, done: null })
      mark(at)
      mark(at, staleOnly)
      continue
    }
    const done = now[at.sheet]?.[at.row]?.[at.column]
    if (origin && same(old[origin.sheet]?.[origin.row]?.[origin.column], done)) continue
    out.set(keyOf(at), { at, done: done ?? null })
    mark(at)
  }
  // From each figure known to be out of date, on to whatever reads it.
  for (let isMoving = kept.size > 0; isMoving; ) {
    isMoving = false
    const stale: Place[] = []
    for (const { at, formula, origin } of formulas) {
      if (out.get(keyOf(at))?.done === null) continue
      const from = isKept(origin) ? changed : staleOnly
      if (!from.size || !reads(book.names(formula.slice(1)), at.sheet, rows, from)) continue
      out.set(keyOf(at), { at, done: null })
      stale.push(at)
    }
    for (const at of stale) {
      mark(at)
      mark(at, staleOnly)
      isMoving = true
    }
  }
  for (const [key, at] of after.given) {
    const done = now[at.sheet]?.[at.row]?.[at.column]
    if (done) out.set(key, { at, done })
  }
  return out
}

/** What follows when only some cells are given something else to hold. */
function whatFollowsCells(book: Workbook, edits: Map<string, { at: Place; raw: string }>): Figures {
  const formulas = formulasIn(book).flatMap(({ at, cell }) =>
    edits.has(keyOf(at)) ? [] : [{ at, formula: cell.formula ?? '', origin: at }],
  )
  for (const { at, raw } of edits.values())
    if (raw.startsWith('=')) formulas.push({ at, formula: raw, origin: at })
  return whatFollows(book, {
    formulas,
    given: new Map([...edits].map(([key, { at }]) => [key, at])),
    rows: (fixed) => {
      const after = rowsOf(book, rawOf(book))
      for (const { at } of formulasIn(book)) {
        const figure = fixed(at)
        const row = after[at.sheet]?.rows[at.row]
        if (figure !== null && row) row[at.column] = figure
      }
      for (const { at, raw } of edits.values()) {
        const rows = after[at.sheet]?.rows
        if (!rows) continue
        while (rows.length <= at.row) rows.push([])
        const row = rows[at.row] as string[]
        while (row.length <= at.column) row.push('')
        row[at.column] = raw.startsWith('=') ? book.names(raw) : raw
      }
      return after
    },
  })
}

/** What follows when cells have moved: `origin` says where each was. */
export function whatFollowsMove(
  before: Workbook,
  after: Workbook,
  origin: (at: Place) => Place | null,
  touched: ReadonlySet<string>,
): Figures {
  const formulas = formulasIn(after)
  return whatFollows(before, {
    formulas: formulas.map(({ at, cell }) => ({
      at,
      formula: cell.formula ?? '',
      isTouched: touched.has(keyOf(at)),
      origin: origin(at),
    })),
    given: new Map(),
    rows: (fixed) => {
      const rows = rowsOf(after, rawOf(after))
      for (const { at } of formulas) {
        const figure = fixed(at)
        const row = rows[at.sheet]?.rows[at.row]
        if (figure !== null && row) row[at.column] = figure
      }
      return rows
    },
  })
}

/** Writes figures worked out afresh beside the formulas they belong to. */
export const figureWritten =
  (at: Place, done: Computed | null) =>
  (old: string): string => {
    const formula = /<f\b[^>]*?(?:\/>|>[\s\S]*?<\/f>)/.exec(old)?.[0]
    const tag = /^<c\b[^>]*>/.exec(old)?.[0] ?? ''
    const name = attribute(tag, 'r') ?? `${columnName(at.column)}${at.row + 1}`
    return formula
      ? `${opened(name, Number(attribute(tag, 's') ?? 0))}${resultXml(done, formula)}`
      : old
  }
export function putCell(
  changes: Map<number, CellChanges>,
  at: Place,
  change: (old: string) => string,
): void {
  const rows = changes.get(at.sheet) ?? new Map<number, Map<number, (old: string) => string>>()
  changes.set(at.sheet, rows)
  const row = rows.get(at.row) ?? new Map<number, (old: string) => string>()
  rows.set(at.row, row)
  row.set(at.column, change)
}

// ---- Writing it -----------------------------------------------------------------------------

const FILE_ERRORS = new Set(['#N/A', '#REF!', '#NAME?', '#DIV/0!', '#NULL!', '#VALUE!', '#NUM!'])

/** A formula's cell after its name and style: what kind of thing it came to, the formula, and that. */
function resultXml(done: Computed | null | undefined, formula: string): string {
  if (!done || ('error' in done && (!FILE_ERRORS.has(done.error) || done.error === '#NAME?')))
    return `>${formula}</c>`
  if ('error' in done) return ` t="e">${formula}<v>${done.error}</v></c>`
  if (typeof done.value === 'string') return ` t="str">${formula}<v>${escaped(done.value)}</v></c>`
  if (typeof done.value === 'boolean') return ` t="b">${formula}<v>${done.value ? 1 : 0}</v></c>`
  return `>${formula}<v>${done.value ?? 0}</v></c>`
}

const opened = (name: string, style: number) => `<c r="${name}"${style ? ` s="${style}"` : ''}`

function entryXml(name: string, entry: Entry, done: Computed | undefined, style: number): string {
  const open = opened(name, style)
  if ('formula' in entry) {
    const formula = outsideQuotes(entry.formula, (part) =>
      part.replace(NEWER, (word) => `_xlfn.${word.toUpperCase()}`),
    )
    return `${open}${resultXml(done, `<f>${escaped(formula)}</f>`)}`
  }
  const { value } = entry
  if (value === null || value === '') return style ? `${open}/>` : ''
  if (typeof value === 'string')
    return `${open} t="inlineStr"><is><t xml:space="preserve">${escaped(value)}</t></is></c>`
  return typeof value === 'boolean'
    ? `${open} t="b"><v>${value ? 1 : 0}</v></c>`
    : `${open}><v>${value}</v></c>`
}

export type Shared = { column: number; formula: string; row: number }

export type CellChanges = Map<number, Map<number, (old: string) => string>>

/** A sheet's XML with cells written into it. `cells` gives each its whole new self from its old one. */
export function sheetWith(
  xml: string,
  cells: CellChanges,
  shared: Map<string, Shared> = new Map(),
  /** Changes a row's own settings: its height, or whether it is hidden. */
  rowTags: Map<number, (open: string) => string> = new Map(),
): string {
  const found = /<sheetData\b[^>]*?(?:\/>|>([\s\S]*?)<\/sheetData>)/.exec(xml)
  if (!found) throw new EditError('This sheet is kept in a way that cannot be changed here.')
  const waiting = [...new Set([...cells.keys(), ...rowTags.keys()])].sort(
    (one, other) => one - other,
  )
  const out: string[] = []
  const written = (row: number, open: string, inside: string): string => {
    const line = new Map<number, string>()
    let column = -1
    for (const [cell, tag = ''] of inside.matchAll(/<c\b([^>]*?)(?:\/>|>[\s\S]*?<\/c>)/g)) {
      const name = attribute(tag, 'r')
      column = name ? placeOf(name).column : column + 1
      line.set(
        column,
        name ? cell : cell.replace(/^<c\b/, `<c r="${columnName(column)}${row + 1}"`),
      )
    }
    // A formula kept once for many cells, whose own cell is changing: each of the others gets its own.
    for (const [at, cell] of line) {
      const tag = /<f\b[^>]*?(?:\/>|>\s*<\/f>)/.exec(cell)?.[0]
      const first =
        tag && attribute(tag, 't') === 'shared' ? shared.get(attribute(tag, 'si') ?? '') : undefined
      if (tag && first) {
        const own = movedFormula(first.formula, row - first.row, at - first.column)
        line.set(
          at,
          cell.replace(tag, () => `<f>${escaped(own)}</f>`),
        )
      }
    }
    for (const [at, change] of cells.get(row) ?? []) {
      const next = change(line.get(at) ?? '')
      if (next) line.set(at, next)
      else line.delete(at)
    }
    const all = [...line].sort(([one], [other]) => one - other).map(([, cell]) => cell)
    const own = open.replace(/\sspans="[^"]*"/, '')
    return `<row${rowTags.get(row)?.(own) ?? own}>${all.join('')}</row>`
  }
  const upTo = (row: number) => {
    while (waiting.length && (waiting[0] as number) < row) {
      const next = waiting.shift() as number
      out.push(written(next, ` r="${next + 1}"`, ''))
    }
  }
  let row = -1
  for (const [all, open = '', inside = ''] of (found[1] ?? '').matchAll(
    /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g,
  )) {
    const number = attribute(open, 'r')
    row = number ? Number(number) - 1 : row + 1
    upTo(row)
    if (waiting[0] === row) waiting.shift()
    const isTouched =
      cells.has(row) || rowTags.has(row) || (shared.size > 0 && inside.includes('t="shared"'))
    out.push(isTouched ? written(row, number ? open : ` r="${row + 1}"${open}`, inside) : all)
  }
  upTo(Number.POSITIVE_INFINITY)
  const end = found.index + found[0].length
  return (
    `${xml.slice(0, found.index)}<sheetData>${out.join('')}</sheetData>${xml.slice(end)}`
      // How far the sheet reaches is worked out again by Excel when it is not said.
      .replace(/<dimension\b[^>]*?(?:\/>|><\/dimension>)/, '')
  )
}

/** The workbook's file with these cells of one sheet changed, and the workbook as it then is. */
export function editWorkbook(
  bytes: Uint8Array,
  book: Workbook,
  sheetName: string,
  edits: CellEdit[],
  monthFirst = false,
): { book: Workbook; bytes: Uint8Array } {
  const parts = partsOf(openPackage(bytes))
  writeCells(parts, bytes, book, sheetName, edits, monthFirst)
  const out = parts.bytes()
  return { book: readWorkbook(out), bytes: out }
}

/** Writes cells into the parts of a file that is being changed. `bytes` is the file `book` was read from. */
export function writeCells(
  parts: Parts,
  bytes: Uint8Array,
  book: Workbook,
  sheetName: string,
  edits: CellEdit[],
  monthFirst = false,
): void {
  const zip = openPackage(bytes)
  const { bookPath, pathOf, sheets } = bookOf(zip)
  const home = book.all.findIndex((sheet) => sheet.name === sheetName)
  const sheet = book.all[home]
  const path = sheets[home]?.path
  const stylesPath = pathOf('styles')
  if (!sheet || !path || !stylesPath || sheets.length !== book.all.length)
    throw new EditError(LAID_OUT)
  const xml = parts.text(path)
  const stylesXml = parts.text(stylesPath)
  if (!/<worksheet\b/.test(xml) || !/<styleSheet\b/.test(stylesXml)) throw new EditError(LAID_OUT)
  const looks = looksOf(stylesXml)
  if (/<sheetProtection\b[^>]*\ssheet="(?:1|true)"/.test(xml))
    throw new EditError('This sheet is protected. Unprotect it in Excel to change it.')
  // An array formula belongs to all its cells at once: Excel does not let one of them change alone.
  for (const [, ref = ''] of xml.matchAll(
    /<f\b[^>]*\st="(?:array|dataTable)"[^>]*\sref="([^"]+)"|<f\b[^>]*\sref="([^"]+)"[^>]*\st="(?:array|dataTable)"/g,
  )) {
    const [start = '', end = start] = ref.split(':')
    const [from, to] = [placeOf(start), placeOf(end)]
    if (
      start !== end &&
      edits.some(
        (edit) =>
          (edit.sheet ?? home) === home &&
          (edit.text !== undefined || edit.value !== undefined) &&
          edit.row >= from.row &&
          edit.row <= to.row &&
          edit.column >= from.column &&
          edit.column <= to.column,
      )
    )
      throw new EditError('This cell is part of an array formula. Change it in Excel.')
  }

  const plans = edits.map((edit) => {
    const on = book.all[edit.sheet ?? home] ?? sheet
    const cell = on.cells.get(edit.row)?.get(edit.column)
    const above = on.cells.get(edit.row - 1)?.get(edit.column)
    const at: Place = { column: edit.column, row: edit.row, sheet: edit.sheet ?? home }
    let style = edit.style ?? cell?.style ?? on.styleAt(edit.row, edit.column)
    const dressed = () => (edit.look ? looks.patched(style, edit.look) : style)
    if (edit.value !== undefined)
      return {
        at,
        entry: { value: edit.value } as Entry,
        raw: typed({ style, value: edit.value }),
        style: dressed(),
      }
    if (edit.text === undefined) return { at, entry: null, raw: '', style: dressed() }
    let entry = entryOf(edit.text, formatOf(book, style), book.date1904, monthFirst)
    if ('formula' in entry && SPILLS.test(entry.formula))
      throw new EditError('A formula that fills other cells has to be written in Excel.')
    // A new cell under one of its own kind is dressed the same: the next amount in a column of them.
    if (!cell && above && edit.style === undefined && !('formula' in entry)) {
      const alike = entryOf(edit.text, formatOf(book, above.style), book.date1904, monthFirst)
      const isAlike =
        'value' in alike && alike.value !== null && typeof alike.value === typeof above.value
      const isHeading =
        typeof above.value === 'string' && !on.cells.get(edit.row - 2)?.has(edit.column)
      if (isAlike && !isHeading) {
        style = above.style
        entry = alike
      }
    }
    if (entry.format && edit.style === undefined)
      style = looks.patched(style, { format: entry.format })
    const raw = 'formula' in entry ? `=${entry.formula}` : typed({ style, value: entry.value })
    return { at, entry, raw, style: dressed() }
  })
  const holding = plans.filter((plan) => plan.entry)
  const followed = holding.length
    ? whatFollowsCells(book, new Map(holding.map((plan) => [keyOf(plan.at), plan])))
    : new Map<string, { at: Place; done: Computed | null }>()
  for (const plan of plans) {
    const done = followed.get(keyOf(plan.at))?.done
    if (
      plan.entry &&
      'formula' in plan.entry &&
      done &&
      'error' in done &&
      done.error === '#ERROR!'
    )
      throw new EditError('Excel would not accept that formula. Check its brackets and commas.')
  }

  const changes = new Map<number, CellChanges>()
  const mine = new Set(holding.map((plan) => keyOf(plan.at)))
  for (const [key, { at, done }] of followed)
    if (!mine.has(key)) putCell(changes, at, figureWritten(at, done))
  const shared = new Map<number, Map<string, Shared>>()
  // Looked for only where there is one to find: it means going over the sheet for each cell.
  const isShared = sheets.map((one) => parts.text(one.path).includes('t="shared"'))
  const headings: { column: number; row: number; words: string }[] = []
  for (const { at, entry, style } of plans) {
    const name = `${columnName(at.column)}${at.row + 1}`
    if (!entry) {
      const had = changes.get(at.sheet)?.get(at.row)?.get(at.column)
      putCell(changes, at, (old) => {
        const now = had ? had(old) : old
        const tag = /^<c\b[^>]*>/.exec(now)?.[0]
        if (!tag) return style ? `<c r="${name}" s="${style}"/>` : ''
        return `${withAttribute(tag, 's', String(style))}${now.slice(tag.length)}`
      })
      continue
    }
    putCell(changes, at, () =>
      entryXml(name, entry, followed.get(keyOf(at))?.done ?? undefined, style),
    )
    if ('value' in entry && at.sheet === home)
      headings.push({ ...at, words: String(entry.value ?? '') })
    if (!isShared[at.sheet]) continue
    const old =
      new RegExp(`<c\\b[^>]*\\sr="${name}"[^>]*?(?:/>|>[\\s\\S]*?</c>)`).exec(
        parts.text(sheets[at.sheet]?.path ?? ''),
      )?.[0] ?? ''
    const first = /(<f\b[^>]*>)([\s\S]+?)<\/f>/.exec(old)
    if (first && attribute(first[1] ?? '', 't') === 'shared') {
      const own = shared.get(at.sheet) ?? new Map<string, Shared>()
      shared.set(at.sheet, own)
      own.set(attribute(first[1] ?? '', 'si') ?? '', {
        column: at.column,
        formula: decoded(first[2] ?? ''),
        row: at.row,
      })
    }
  }
  if (looks.xml() !== stylesXml) parts.put(stylesPath, looks.xml())
  renameTableColumns(zip, parts, path, headings)
  for (const [index, cells] of changes) {
    const at = sheets[index]?.path
    const text = at ? parts.text(at) : null
    if (!at || !text || !/<worksheet\b/.test(text)) continue
    parts.put(at, sheetWith(text, cells, shared.get(index)))
  }
  if (holding.length) recalculated(parts, bookPath)
}

/** A table's columns are named by its heading cells: when they differ, Excel says the file is damaged. */
function renameTableColumns(
  zip: Package,
  parts: Parts,
  sheetPath: string,
  headings: { column: number; row: number; words: string }[],
): void {
  for (const link of zip.linksOf(sheetPath)) {
    const xml = link.type === 'table' ? parts.text(link.path) : null
    const tag = xml ? /<table\b[^>]*>/.exec(xml)?.[0] : undefined
    if (!xml || !tag || attribute(tag, 'headerRowCount') === '0') continue
    const [start = '', end = start] = (attribute(tag, 'ref') ?? '').split(':')
    const [from, to] = [placeOf(start), placeOf(end)]
    const mine = headings.filter(
      (one) => one.row === from.row && one.column >= from.column && one.column <= to.column,
    )
    if (!mine.length) continue
    const names = [...xml.matchAll(/<tableColumn\b[^>]*>/g)].map(
      ([one]) => attribute(one, 'name') ?? '',
    )
    for (const { column, words } of mine) {
      const others = names.filter((_, at) => at !== column - from.column)
      if (!words.trim() || others.some((one) => one.toLowerCase() === words.toLowerCase()))
        throw new EditError('Each heading of a table needs a name of its own.')
      names[column - from.column] = words
    }
    let at = -1
    const next = xml.replace(/<tableColumn\b[^>]*>/g, (one) => {
      at += 1
      return mine.some((heading) => heading.column - from.column === at)
        ? withAttribute(one, 'name', names[at] ?? '')
        : one
    })
    parts.put(link.path, next)
  }
}

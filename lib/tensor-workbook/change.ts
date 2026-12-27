// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/** Every change that can be made to a workbook by hand, each written into its own file. */

import { addChart, type ChartChoice } from './addChart'
import {
  type CellChanges,
  type CellEdit,
  figureWritten,
  putCell,
  sheetWith,
  whatFollowsMove,
  writeCells,
} from './edit'
import { type LookPatch, looksOf, type Side } from './looks'
import { changeDrawing, type DrawingChange, type Pin } from './place'
import {
  type Area,
  areaOf,
  formulaAfter,
  holds,
  LAST_COLUMN,
  LAST_ROW,
  meets,
  pointed,
  refOf,
  type Shift,
} from './refs'
import {
  changeSheet,
  type Run,
  runsOf,
  type SheetChange,
  shiftWorkbook,
  withRuns,
} from './structure'
import type { CellValue, Filter, SheetCell, Workbook, WorkbookSheet } from './workbook'
import { cellText, columnName, movedFormula, readWorkbook } from './workbook'
import {
  EditError,
  escaped,
  itemsOf,
  LAID_OUT,
  type Parts,
  partsOf,
  sheetPart,
  withAttribute,
  withoutAttribute,
  withSheetPart,
} from './write'
import { attribute, bookOf, inOneGo, openPackage } from './xml'

export type Borders = 'all' | 'bottom' | 'left' | 'none' | 'outside' | 'right' | 'top'
/** Cells taken from a sheet to be put somewhere else. */
export type Taken = { area: Area; cells: (SheetCell | null)[][]; isCut: boolean; sheet: string }
export type Change =
  | { edits: CellEdit[]; kind: 'cells' }
  | { area: Area; kind: 'look'; look: LookPatch }
  | { area: Area; color: string | null; kind: 'borders'; line: string; which: Borders }
  | { area: Area; kind: 'clear'; what: 'all' | 'look' | 'words' }
  | { area: Area; kind: 'merge' }
  | { area: Area; kind: 'unmerge' }
  | { kind: 'shift'; shift: Shift }
  | {
      from: number
      kind: 'size'
      of: 'columns' | 'rows'
      size: number | 'fit' | 'hide' | 'show'
      to: number
    }
  | { columns: number; kind: 'freeze'; rows: number }
  | { area: Area; by: { column: number; isDown: boolean }[]; hasHeading: boolean; kind: 'sort' }
  | { area: Area | null; kind: 'filter' }
  | { column: number; kind: 'filterBy'; table: string | null; words: string[] | null }
  | { from: Area; kind: 'fill'; to: Area }
  | { at: Area; kind: 'paste'; only?: 'looks' | 'values'; taken: Taken }
  | { change: SheetChange; kind: 'sheet' }
  | {
      area: Area
      chart: ChartChoice
      kind: 'chart'
      stack?: 'percent' | 'stacked'
      title?: string
    }
  | { change: DrawingChange; kind: 'drawing'; pin: Pin }

const MOST_CELLS = 200_000
const TOO_MUCH = 'That is too many cells to change at once here.'

/** An area cut to the cells there are, when it is whole columns or rows. */
export const within = (area: Area, sheet: WorkbookSheet): Area => ({
  ...area,
  bottom: Math.min(area.bottom, Math.max(area.top, sheet.rowCount - 1)),
  right: Math.min(area.right, Math.max(area.left, sheet.columnCount - 1)),
})
const isWholeColumns = (area: Area) => area.top === 0 && area.bottom >= LAST_ROW
const isWholeRows = (area: Area) => area.left === 0 && area.right >= LAST_COLUMN
const sizeOf = (area: Area) => (area.bottom - area.top + 1) * (area.right - area.left + 1)
function eachIn(area: Area, visit: (row: number, column: number) => void): void {
  if (sizeOf(area) > MOST_CELLS) throw new EditError(TOO_MUCH)
  for (let row = area.top; row <= area.bottom; row += 1)
    for (let column = area.left; column <= area.right; column += 1) visit(row, column)
}

/** The cells of an area as they are, to be put down somewhere else. */
export function take(sheet: WorkbookSheet, area: Area, isCut: boolean): Taken {
  const real = within(area, sheet)
  return {
    area: real,
    cells: Array.from({ length: real.bottom - real.top + 1 }, (_, row) =>
      Array.from({ length: real.right - real.left + 1 }, (_, column) => {
        const [at, on] = [real.top + row, real.left + column]
        const cell = sheet.cells.get(at)?.get(on)
        const style = cell?.style ?? sheet.styleAt(at, on)
        return cell ? { ...cell } : style ? { style, value: null } : null
      }),
    ),
    isCut,
    sheet: sheet.name,
  }
}

const holding = (cell: SheetCell | null, down: number, across: number): Partial<CellEdit> =>
  cell?.formula
    ? { text: movedFormula(cell.formula, down, across) }
    : { value: cell?.error ? null : (cell?.value ?? null) }

const WEEK = 'Sunday Monday Tuesday Wednesday Thursday Friday Saturday'.split(' ')
const YEAR =
  'January February March April May June July August September October November December'.split(' ')
/** Days and months go on in their order, written as they were begun: Jan, Feb. */
function namedNext(word: string, by: number): string | null {
  for (const names of [WEEK, YEAR]) {
    for (const isShort of [true, false]) {
      const all = names.map((one) => (isShort ? one.slice(0, 3) : one))
      const at = all.findIndex((one) => one.toLowerCase() === word.toLowerCase())
      if (at < 0) continue
      const next = all[(((at + by) % all.length) + all.length) % all.length] ?? word
      return word === word.toUpperCase()
        ? next.toUpperCase()
        : word === word.toLowerCase()
          ? next.toLowerCase()
          : next
    }
  }
  return null
}

/** What comes `past` cells after a run of them, as Excel's fill handle goes on. */
function continued(
  run: (SheetCell | null)[],
  past: number,
  isDate: (cell: SheetCell) => boolean,
): Partial<CellEdit> & { from: number } {
  const from = ((past % run.length) + run.length) % run.length
  const cell = run[from] ?? null
  const rounds = Math.floor(past / run.length)
  const values = run.map((one) => (one && !one.formula ? one.value : null))
  if (values.every((one) => typeof one === 'number') && !cell?.formula) {
    const all = values as number[]
    if (all.length > 1) {
      // The straight line that fits them, which for even steps is the steps themselves.
      const middle = (all.length - 1) / 2
      const mean = all.reduce((sum, one) => sum + one, 0) / all.length
      const step =
        all.reduce((sum, one, at) => sum + (at - middle) * (one - mean), 0) /
        all.reduce((sum, _, at) => sum + (at - middle) ** 2, 0)
      return { from, value: Number((mean + step * (past - middle)).toPrecision(12)) }
    }
    const only = run[0]
    if (only && isDate(only)) return { from, value: (all[0] ?? 0) + past }
  }
  if (typeof cell?.value === 'string' && !cell.formula) {
    const word = cell.value
    const next = namedNext(word, run.length === 1 ? past : rounds * run.length)
    if (next) return { from, value: next }
    const counted = /^([\s\S]*?)(\d{1,9})$/.exec(word)
    if (counted) {
      const digits = counted[2] ?? ''
      const number = Number(digits) + rounds * (run.length === 1 ? 1 : run.length)
      if (number >= 0)
        return {
          from,
          value: `${counted[1]}${String(number).padStart(digits.startsWith('0') ? digits.length : 0, '0')}`,
        }
    }
  }
  return { from }
}

/** Which way round two cells go when sorted: numbers, words, then yes and no; the empty ones last. */
export function inOrder(one: CellValue, other: CellValue, isDown: boolean): number {
  const rank = (value: CellValue) =>
    value === null || value === ''
      ? 3
      : typeof value === 'number'
        ? 0
        : typeof value === 'string'
          ? 1
          : 2
  const [first, second] = [rank(one), rank(other)]
  if (first === 3 || second === 3) return first - second
  const by =
    first !== second
      ? first - second
      : typeof one === 'string'
        ? one.localeCompare(String(other), undefined, { numeric: false, sensitivity: 'base' })
        : Number(one) - Number(other)
  return isDown ? -by : by
}

/** The block of filled cells around one, as Excel takes it when only one is chosen. */
export function regionOf(sheet: WorkbookSheet, row: number, column: number): Area {
  const area: Area = { bottom: row, left: column, right: column, top: row }
  const isFilled = (at: number, on: number) => {
    const cell = sheet.cells.get(at)?.get(on)
    return Boolean(cell && (cell.formula || (cell.value !== null && cell.value !== '')))
  }
  const rowFilled = (at: number) => {
    for (let on = Math.max(0, area.left - 1); on <= area.right + 1; on += 1)
      if (isFilled(at, on)) return true
    return false
  }
  const columnFilled = (on: number) => {
    for (let at = Math.max(0, area.top - 1); at <= area.bottom + 1; at += 1)
      if (isFilled(at, on)) return true
    return false
  }
  for (let isGrowing = true; isGrowing; ) {
    isGrowing = false
    // As far up and down as it goes first: each look along a column is a long one.
    while (area.top > 0 && rowFilled(area.top - 1)) area.top -= 1
    while (area.bottom < sheet.rowCount && rowFilled(area.bottom + 1)) area.bottom += 1
    if (area.left > 0 && columnFilled(area.left - 1)) [area.left, isGrowing] = [area.left - 1, true]
    if (area.right < sheet.columnCount && columnFilled(area.right + 1))
      [area.right, isGrowing] = [area.right + 1, true]
  }
  return area
}

/** Whether a row adds up the ones above it: called a total, or a sum of its own column. */
function isTotal(sheet: WorkbookSheet, area: Area, row: number): boolean {
  const line = sheet.cells.get(row)
  if (!line) return false
  for (const [column, { formula, value }] of line) {
    if (column < area.left || column > area.right) continue
    if (
      typeof value === 'string' &&
      !formula &&
      /^(?:grand |sub ?)?totals?\b[\s:]*$/i.test(value.trim())
    )
      return true
    let isSum = false
    if (formula)
      pointed(formula, (on, ref) => {
        const added = areaOf(ref)
        if (
          on === null &&
          added &&
          added.left <= column &&
          added.right >= column &&
          added.bottom < row &&
          added.bottom > added.top
        )
          isSum = true
        return null
      })
    if (isSum) return true
  }
  return false
}

/** A list without the totals under it, which stay where they are as it is sorted and filtered. */
export function listOf(sheet: WorkbookSheet, area: Area, near = area.top): Area {
  let { bottom, top } = area
  for (let row = area.top + 1; row <= area.bottom; row += 1) {
    if (!isTotal(sheet, area, row)) continue
    if (row > near) {
      bottom = row - 1
      break
    }
    top = row + 1
  }
  return bottom > top ? { ...area, bottom, top } : area
}

/** Whether the first row of an area names the columns under it. */
export function hasHeading(sheet: WorkbookSheet, area: Area): boolean {
  if (area.bottom === area.top) return false
  let isUnlike = false
  for (let column = area.left; column <= area.right; column += 1) {
    const [head, below] = [area.top, area.top + 1].map((row) => sheet.cells.get(row)?.get(column))
    if (typeof head?.value !== 'string') return false
    if (below && (typeof below.value !== 'string' || below.style !== head.style)) isUnlike = true
  }
  return isUnlike
}

const alike = (edits: CellEdit[]): CellEdit[] => {
  if (edits.length > MOST_CELLS) throw new EditError(TOO_MUCH)
  return edits
}

/** What a filter writes for a column: the words it lets through. */
const filterColumn = (at: number, words: string[]): string =>
  `<filterColumn colId="${at}"><filters${words.includes('') ? ' blank="1"' : ''}>${words
    .filter(Boolean)
    .map((one) => `<filter val="${escaped(one)}"/>`)
    .join('')}</filters></filterColumn>`

/** The rows a filter leaves out, and the ones among them it now lets back. */
function rowsHidden(
  book: Workbook,
  sheet: WorkbookSheet,
  filter: Filter,
  bottom: number,
): Map<number, boolean> {
  const out = new Map<number, boolean>()
  for (let row = filter.area.top + 1; row <= bottom; row += 1) {
    let isShown = true
    for (const [at, words] of filter.kept) {
      if (!words) {
        if (sheet.heights.get(row) === 0) isShown = false
        continue
      }
      const text = cellText(book, sheet.cells.get(row)?.get(filter.area.left + at))
      const has = [...words].some((one) => one.toLowerCase() === text.trim().toLowerCase())
      if (!has) isShown = false
    }
    out.set(row, !isShown)
  }
  return out
}
const hide = (isHidden: boolean) => (tag: string) => {
  const plain = tag.replace(/\shidden="[^"]*"/, '')
  return isHidden ? `${plain} hidden="1"` : plain
}

const FITTED_ROWS = 5_000
const WIDEST = 60
/** About how many figures wide some words are: capitals and ₦ are wider than a figure. */
const lengthOf = (text: string): number =>
  [...text].reduce(
    (sum, one) => sum + (/[A-ZMW₦%@]/.test(one) ? 1.25 : /[.,:;'il| ]/.test(one) ? 0.6 : 1),
    0,
  )

/** How wide columns must be to show what is in them, in Excel's own measure. */
function widthsNeeded(book: Workbook, sheet: WorkbookSheet, from: number, to: number) {
  const needed = new Map<number, number>()
  const alone = new Map<number, number>()
  for (const [row, line] of sheet.cells) {
    if (row >= FITTED_ROWS) continue
    const filled = [...line].filter(([, cell]) => cell.value !== null && cell.value !== '')
    for (const [column, cell] of filled) {
      if (column < from || column > to) continue
      if (
        sheet.merges.some((one) =>
          meets(one, { bottom: row, left: column, right: column, top: row }),
        )
      )
        continue
      const style = book.styles[cell.style]
      const text = cellText(book, cell)
      const lines = text.split(style?.wrap ? /\s+/ : '\n').map(lengthOf)
      const wide = Math.max(...lines) * ((style?.size ?? 11) / 11) * (style?.bold ? 1.08 : 1) + 2
      // A title over a table runs on past its column, and does not widen it.
      const into = filled.length === 1 && typeof cell.value === 'string' ? alone : needed
      into.set(column, Math.min(WIDEST, Math.max(into.get(column) ?? 0, wide)))
    }
  }
  for (const [column, wide] of alone) if (!needed.has(column)) needed.set(column, wide)
  return needed
}

function sizedColumns(
  xml: string,
  change: Extract<Change, { kind: 'size' }>,
  widths: ReadonlyMap<number, number> = new Map(),
): string {
  const [from, to] = [change.from + 1, change.to + 1]
  const runs = runsOf(xml).flatMap((run): Run[] =>
    run.max < from || run.min > to
      ? [run]
      : [
          { ...run, max: from - 1 },
          { ...run, max: Math.min(run.max, to), min: Math.max(run.min, from) },
          { ...run, min: to + 1 },
        ].filter((one) => one.min <= one.max),
  )
  const inside = runs.filter((run) => run.min >= from && run.max <= to)
  const out = [...runs]
  let next = from
  for (const run of [...inside].sort((one, other) => one.min - other.min)) {
    if (run.min > next) out.push({ max: run.min - 1, min: next, tag: '<col/>' })
    next = run.max + 1
  }
  if (next <= to) out.push({ max: to, min: next, tag: '<col/>' })
  const { size } = change
  return withRuns(
    xml,
    out.flatMap((run) => {
      if (run.min < from || run.max > to) return [run]
      const seen = withoutAttribute(run.tag, 'hidden')
      if (size === 'hide') {
        const wide = attribute(seen, 'width') ? seen : withAttribute(seen, 'width', '9.140625')
        return [{ ...run, tag: withAttribute(wide, 'hidden', '1') }]
      }
      if (size === 'show')
        // A column narrowed to nothing is shown at the usual width.
        return [
          {
            ...run,
            tag: attribute(seen, 'width') === '0' ? withoutAttribute(seen, 'width') : seen,
          },
        ]
      if (size === 'fit') {
        const tag = withoutAttribute(withoutAttribute(seen, 'width'), 'customWidth')
        const out: Run[] = []
        let next = run.min
        const rest = (max: number) => {
          if (attribute(tag, 'style') && next <= max) out.push({ max, min: next, tag })
        }
        const measured = [...widths].filter(([at]) => at + 1 >= run.min && at + 1 <= run.max)
        for (const [at, wide] of measured.sort(([one], [other]) => one - other)) {
          rest(at)
          const sized = withAttribute(tag, 'width', String(Number(Math.max(8.43, wide).toFixed(2))))
          out.push({ max: at + 1, min: at + 1, tag: withAttribute(sized, 'customWidth', '1') })
          next = at + 2
        }
        rest(run.max)
        return out
      }
      const width = Math.max(0, (size / 1.15 - 5) / 7)
      return [
        {
          ...run,
          tag: withAttribute(
            withAttribute(seen, 'width', String(Number(width.toFixed(4)))),
            'customWidth',
            '1',
          ),
        },
      ]
    }),
  )
}

/** Makes the change, and gives the workbook as it then is with its file. */
export function changeWorkbook(
  bytes: Uint8Array,
  book: Workbook,
  sheetName: string,
  change: Change,
  monthFirst = false,
): { book: Workbook; bytes: Uint8Array } {
  if (change.kind === 'shift') return shiftWorkbook(bytes, book, sheetName, change.shift)
  if (change.kind === 'sheet') return changeSheet(bytes, book, sheetName, change.change)
  const zip = openPackage(bytes)
  const parts = partsOf(zip)
  const { pathOf, sheets } = bookOf(zip)
  const home = sheets.findIndex((sheet) => sheet.name === sheetName)
  const path = sheets[home]?.path
  const sheet = book.all[home]
  if (!path || !sheet || sheets.length !== book.all.length) throw new EditError(LAID_OUT)
  const finished = () => {
    const out = parts.bytes()
    return { book: readWorkbook(out), bytes: out }
  }
  const cells = (edits: CellEdit[]) =>
    writeCells(parts, bytes, book, sheetName, alike(edits), monthFirst)
  if (/<sheetProtection\b[^>]*\ssheet="(?:1|true)"/.test(parts.text(path)))
    throw new EditError('This sheet is protected. Unprotect it in Excel to change it.')

  if (change.kind === 'drawing') {
    changeDrawing(parts, change.pin, change.change)
    return finished()
  }

  if (change.kind === 'chart') {
    const area = within(change.area, sheet)
    addChart(
      parts,
      zip,
      path,
      book,
      sheet,
      listOf(sheet, area),
      change.chart,
      hasHeading(sheet, area),
      { stack: change.stack, title: change.title },
    )
    return finished()
  }

  if (change.kind === 'cells') {
    cells(change.edits)
    return finished()
  }

  if (change.kind === 'look' || change.kind === 'borders' || change.kind === 'clear') {
    const { area } = change
    if (change.kind === 'clear' && change.what === 'words') {
      const edits: CellEdit[] = []
      for (const [row, line] of sheet.cells)
        for (const [column, cell] of line)
          if (holds(area, row, column) && (cell.value !== null || cell.formula))
            edits.push({ column, row, value: null })
      cells(edits)
      return finished()
    }
    const lookAt = (row: number, column: number): LookPatch | null => {
      if (change.kind === 'look') return change.look
      if (change.kind === 'clear') return { plain: true }
      const { which } = change
      const edge = which === 'none' ? null : { color: change.color, style: change.line }
      const isInside = holds(area, row, column)
      const border: Partial<Record<Side, typeof edge>> = {}
      const at: Record<Side, boolean> = {
        bottom: row === area.bottom,
        left: column === area.left,
        right: column === area.right,
        top: row === area.top,
      }
      if (isInside) {
        for (const side of ['bottom', 'left', 'right', 'top'] as const)
          if (
            which === 'all' ||
            which === 'none' ||
            (which === 'outside' ? at[side] : which === side && at[side])
          )
            border[side] = edge
      } else {
        // The next cell's own line lies on the same place, and would show through.
        if (row === area.bottom + 1) border.top = null
        else if (row === area.top - 1) border.bottom = null
        else if (column === area.right + 1) border.left = null
        else border.right = null
      }
      return Object.keys(border).length ? { border } : null
    }
    const isLines = isWholeColumns(area) || isWholeRows(area)
    const edits: CellEdit[] = []
    const add = (row: number, column: number) => {
      const look = lookAt(row, column)
      if (!look) return
      const isCleared = change.kind === 'clear'
      edits.push({ column, look, row, ...(isCleared ? { value: null } : {}) })
      if (isCleared && change.what === 'look') delete edits.at(-1)?.value
    }
    if (isLines) {
      for (const [row, line] of sheet.cells)
        for (const column of line.keys()) if (holds(area, row, column)) add(row, column)
    } else {
      eachIn(area, add)
      if (change.kind === 'borders' && change.which === 'none') {
        const ring: Area = {
          bottom: area.bottom + 1,
          left: area.left - 1,
          right: area.right + 1,
          top: area.top - 1,
        }
        for (const [row, line] of sheet.cells)
          for (const column of line.keys())
            if (
              holds(ring, row, column) &&
              !holds(area, row, column) &&
              (holds({ ...area, bottom: ring.bottom, top: ring.top }, row, column) ||
                holds({ ...area, left: ring.left, right: ring.right }, row, column))
            )
              add(row, column)
      }
    }
    cells(edits)
    if (isLines) {
      // The rest of a whole column or row takes the look from the column or row itself.
      const stylesPath = pathOf('styles') ?? ''
      const looks = looksOf(parts.text(stylesPath))
      const look: LookPatch =
        change.kind === 'borders'
          ? (lookAt(area.top + 1, area.left) ?? {})
          : (lookAt(area.top, area.left) ?? {})
      if (isWholeColumns(area)) {
        const xml = sizedColumns(parts.text(path), {
          from: area.left,
          kind: 'size',
          of: 'columns',
          size: 'show',
          to: area.right,
        })
        parts.put(
          path,
          withRuns(
            xml,
            runsOf(xml).map((run) =>
              run.min > area.left && run.max <= area.right + 1
                ? {
                    ...run,
                    tag: withAttribute(
                      attribute(run.tag, 'width')
                        ? run.tag
                        : withAttribute(
                            run.tag,
                            'width',
                            String((sheet.usualWidth / 1.15 - 5) / 7),
                          ),
                      'style',
                      String(looks.patched(Number(attribute(run.tag, 'style') ?? 0), look)),
                    ),
                  }
                : run,
            ),
          ),
        )
      } else {
        const tags = new Map<number, (tag: string) => string>()
        for (let row = area.top; row <= Math.min(area.bottom, area.top + 5_000); row += 1)
          tags.set(row, (tag) => {
            const style = String(looks.patched(Number(attribute(tag, 's') ?? 0), look))
            return ` ${withAttribute(withAttribute(`<row${tag}>`, 's', style), 'customFormat', '1')
              .slice(5, -1)
              .trim()}`
          })
        parts.put(path, sheetWith(parts.text(path), new Map(), new Map(), tags))
      }
      parts.put(stylesPath, looks.xml())
    }
    return finished()
  }

  if (change.kind === 'merge' || change.kind === 'unmerge') {
    const { area } = change
    if (sizeOf(area) === 1 && change.kind === 'merge')
      throw new EditError('Choose more than one cell to merge.')
    if (change.kind === 'merge' && sheet.extras?.tables.some((table) => meets(table.area, area)))
      throw new EditError('Cells of a table cannot be merged.')
    const left = itemsOf(sheetPart(parts.text(path), 'mergeCells') ?? '', 'mergeCell').filter(
      (item) => {
        const known = areaOf(attribute(item, 'ref') ?? '')
        return !known || !meets(known, area)
      },
    )
    if (change.kind === 'merge') {
      // Only the first thing held is kept, as Excel does, in the first cell.
      const edits: CellEdit[] = []
      let first: SheetCell | null = null
      const real = within(area, sheet)
      eachIn(real, (row, column) => {
        const cell = sheet.cells.get(row)?.get(column)
        if (!cell || (cell.value === null && !cell.formula)) return
        const isCorner = row === area.top && column === area.left
        if (!first && !isCorner)
          edits.push({
            column: area.left,
            row: area.top,
            style: cell.style,
            ...holding(cell, 0, 0),
          })
        first ??= cell
        if (!isCorner) edits.push({ column, row, value: null })
      })
      if (edits.length) cells(edits)
      left.push(`<mergeCell ref="${refOf(area)}"/>`)
    }
    parts.put(
      path,
      withSheetPart(
        parts.text(path),
        'mergeCells',
        left.length ? `<mergeCells count="${left.length}">${left.join('')}</mergeCells>` : '',
      ),
    )
    return finished()
  }

  if (change.kind === 'size') {
    if (change.of === 'columns') {
      const widths =
        change.size === 'fit' ? widthsNeeded(book, sheet, change.from, change.to) : undefined
      parts.put(path, sizedColumns(parts.text(path), change, widths))
    } else {
      const { size } = change
      const tags = new Map<number, (tag: string) => string>()
      for (let row = change.from; row <= Math.min(change.to, change.from + MOST_CELLS); row += 1)
        tags.set(row, (tag) => {
          if (size === 'hide') return hide(true)(tag)
          const seen = hide(false)(tag)
          if (size === 'show') return seen.replace(/\sht="0"/, '')
          const free = seen.replace(/\s(?:ht|customHeight)="[^"]*"/g, '')
          return size === 'fit'
            ? free
            : `${free} ht="${Number((size * 0.75).toFixed(2))}" customHeight="1"`
        })
      parts.put(path, sheetWith(parts.text(path), new Map(), new Map(), tags))
    }
    return change.size === 'hide' || change.size === 'show' ? recounted(parts, book) : finished()
  }

  if (change.kind === 'freeze') {
    const { columns, rows } = change
    const xml = parts.text(path)
    const part =
      sheetPart(xml, 'sheetViews') ?? '<sheetViews><sheetView workbookViewId="0"/></sheetViews>'
    const pane =
      rows || columns
        ? `<pane${columns ? ` xSplit="${columns}"` : ''}${rows ? ` ySplit="${rows}"` : ''} topLeftCell="${columnName(columns)}${rows + 1}" activePane="${rows && columns ? 'bottomRight' : rows ? 'bottomLeft' : 'topRight'}" state="frozen"/>`
        : ''
    const next = part.replace(
      /<sheetView\b([^>]*?)(?:\/>|>([\s\S]*?)<\/sheetView>)/,
      (_, tag: string, inside = '') =>
        `<sheetView${tag.replace(/\stopLeftCell="[^"]*"/, '')}>${pane}${inside
          .replace(/<pane\b[^>]*?(?:\/>|><\/pane>)/, '')
          .replace(/<selection\b[^>]*?(?:\/>|><\/selection>)/g, '')}</sheetView>`,
    )
    parts.put(path, withSheetPart(xml, 'sheetViews', next))
    return finished()
  }

  if (change.kind === 'sort') {
    const area = within(change.area, sheet)
    if (sheet.merges.some((merge) => meets(merge, area)))
      throw new EditError('Cells that are merged cannot be sorted. Unmerge them first.')
    const top = area.top + (change.hasHeading ? 1 : 0)
    // Rows a filter has put out of sight stay where they are.
    const rows: number[] = []
    for (let row = top; row <= area.bottom; row += 1)
      if (sheet.heights.get(row) !== 0) rows.push(row)
    const sorted = [...rows].sort((one, other) => {
      for (const { column, isDown } of change.by) {
        const [first, second] = [one, other].map(
          (row) => sheet.cells.get(row)?.get(column)?.value ?? null,
        )
        const by = inOrder(first ?? null, second ?? null, isDown)
        if (by) return by
      }
      return one - other
    })
    const edits: CellEdit[] = []
    rows.forEach((row, at) => {
      const from = sorted[at] ?? row
      if (from === row) return
      for (let column = area.left; column <= area.right; column += 1) {
        const cell = sheet.cells.get(from)?.get(column) ?? null
        if (!cell && !sheet.cells.get(row)?.has(column)) continue
        edits.push({
          column,
          row,
          style: cell?.style ?? sheet.styleAt(from, column),
          ...(cell?.formula
            ? { text: sortedFormula(cell.formula, from, row, sheetName) }
            : holding(cell, 0, 0)),
        })
      }
    })
    if (edits.length) cells(edits)
    return finished()
  }

  if (change.kind === 'filter') {
    const xml = parts.text(path)
    const old = sheet.filter
    const tags = new Map<number, (tag: string) => string>()
    if (old?.kept.size)
      for (let row = old.area.top + 1; row <= Math.max(old.area.bottom, sheet.rowCount); row += 1)
        if (sheet.heights.get(row) === 0) tags.set(row, hide(false))
    let next = withSheetPart(
      xml,
      'autoFilter',
      change.area ? `<autoFilter ref="${refOf(within(change.area, sheet))}"/>` : '',
    )
    if (tags.size) next = sheetWith(next, new Map(), new Map(), tags)
    parts.put(path, next)
    return recounted(parts, book)
  }

  if (change.kind === 'filterBy') {
    const table = sheet.extras?.tables.find((one) => one.name === change.table)
    const filter = change.table ? table?.filter : sheet.filter
    if (!filter) throw new EditError(LAID_OUT)
    const place = change.column - filter.area.left
    const kept = new Map(filter.kept)
    if (change.words) kept.set(place, new Set(change.words))
    else kept.delete(place)
    const rewritten = (item: string) => {
      const others = itemsOf(item, 'filterColumn').filter(
        (one) => Number(attribute(/^<[^>]*>/.exec(one)?.[0] ?? '', 'colId')) !== place,
      )
      if (change.words) others.push(filterColumn(place, change.words))
      others.sort(
        (one, other) => Number(attribute(one, 'colId')) - Number(attribute(other, 'colId')),
      )
      const open = (/^<autoFilter\b[^>]*>/.exec(item)?.[0] ?? '').replace(/\/?>$/, '>')
      return `${open}${others.join('')}</autoFilter>`
    }
    if (table)
      parts.put(
        table.path,
        parts
          .text(table.path)
          .replace(/<autoFilter\b[^>]*?(?:\/>|>[\s\S]*?<\/autoFilter>)/, rewritten),
      )
    let xml = parts.text(path)
    if (!table)
      xml = withSheetPart(xml, 'autoFilter', rewritten(sheetPart(xml, 'autoFilter') ?? ''))
    const hidden = rowsHidden(
      book,
      sheet,
      { area: filter.area, kept },
      table
        ? filter.area.bottom
        : Math.max(
            filter.area.bottom,
            Math.min(sheet.rowCount - 1, regionOf(sheet, filter.area.top, filter.area.left).bottom),
          ),
    )
    const tags = new Map<number, (tag: string) => string>()
    for (const [row, isHidden] of hidden)
      if (isHidden !== (sheet.heights.get(row) === 0)) tags.set(row, hide(isHidden))
    parts.put(path, tags.size ? sheetWith(xml, new Map(), new Map(), tags) : xml)
    return recounted(parts, book)
  }

  if (change.kind === 'fill') {
    const { from, to } = change
    const isUpright = from.left === to.left && from.right === to.right
    const edits: CellEdit[] = []
    const isDate = (cell: SheetCell) => {
      const code = book.styles[cell.style]?.format ?? 0
      return typeof code === 'number'
        ? (code >= 14 && code <= 17) || code === 22
        : /[dy]/i.test(code.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, ''))
    }
    const { cells: source } = take(sheet, { ...from }, false)
    const full = (row: number, column: number) => source[row]?.[column] ?? null
    if (sizeOf(to) > MOST_CELLS) throw new EditError(TOO_MUCH)
    const lines = isUpright ? from.right - from.left + 1 : from.bottom - from.top + 1
    const length = isUpright ? from.bottom - from.top + 1 : from.right - from.left + 1
    const [start, end] = isUpright ? [to.top, to.bottom] : [to.left, to.right]
    const base = isUpright ? from.top : from.left
    for (let line = 0; line < lines; line += 1) {
      const run = Array.from({ length }, (_, at) => (isUpright ? full(at, line) : full(line, at)))
      for (let at = start; at <= end; at += 1) {
        const past = at - base
        if (past >= 0 && past < length) continue
        const { from: source, value } = continued(run, past, isDate)
        const cell = run[source] ?? null
        const by = past - source
        edits.push({
          column: isUpright ? from.left + line : at,
          row: isUpright ? at : from.top + line,
          style: cell?.style ?? 0,
          ...(value !== undefined
            ? { value }
            : holding(cell, isUpright ? by : 0, isUpright ? 0 : by)),
        })
      }
    }
    cells(edits)
    return finished()
  }

  // Put down once, or as many times as it goes into the cells chosen.
  const { at, only, taken } = change
  const [high, wide] = [taken.cells.length, taken.cells[0]?.length ?? 0]
  const [down, across] = [at.bottom - at.top + 1, at.right - at.left + 1]
  const isTiled = !taken.isCut && down % high === 0 && across % wide === 0
  const [rows, columns] = isTiled ? [down, across] : [high, wide]
  if (rows * columns > MOST_CELLS) throw new EditError(TOO_MUCH)
  if (at.top + rows - 1 > LAST_ROW || at.left + columns - 1 > LAST_COLUMN)
    throw new EditError('There is no room for that here.')
  const edits: CellEdit[] = []
  const source = book.all.findIndex((one) => one.name === taken.sheet)
  if (taken.isCut && source >= 0) {
    const goal: Area = {
      bottom: at.top + high - 1,
      left: at.left,
      right: at.left + wide - 1,
      top: at.top,
    }
    eachIn(taken.area, (row, column) => {
      if (source !== home || !holds(goal, row, column))
        edits.push({ column, row, sheet: source, style: 0, value: null })
    })
    // What pointed at the cells goes on pointing at them where they now are.
    const [by, over] = [at.top - taken.area.top, at.left - taken.area.left]
    book.all.forEach((one, index) => {
      for (const [row, line] of one.cells)
        for (const [column, cell] of line) {
          if (!cell.formula) continue
          const isMoving = index === source && holds(taken.area, row, column)
          const next = pointed(cell.formula, (named, ref) => {
            const on = (named ?? one.name).toLowerCase()
            const area = areaOf(ref)
            if (on !== taken.sheet.toLowerCase() || !area) return null
            const isWithin =
              area.top >= taken.area.top &&
              area.bottom <= taken.area.bottom &&
              area.left >= taken.area.left &&
              area.right <= taken.area.right
            if (!isWithin) return null
            const pins = [...ref.matchAll(/(\$?)[A-Z]+(\$?)\d+/gi)]
            const word = (r: number, c: number, pin?: RegExpMatchArray) =>
              `${pin?.[1] ?? ''}${columnName(c + over)}${pin?.[2] ?? ''}${r + by + 1}`
            const first = word(area.top, area.left, pins[0])
            return ref.includes(':') ? `${first}:${word(area.bottom, area.right, pins[1])}` : first
          })
          if (isMoving) {
            const cellNow = taken.cells[row - taken.area.top]?.[column - taken.area.left]
            if (cellNow) cellNow.formula = next
          } else if (next !== cell.formula && !(index === home && holds(goal, row, column)))
            edits.push({ column, row, sheet: index, style: cell.style, text: next })
        }
    })
  }
  for (let row = 0; row < rows; row += 1)
    for (let column = 0; column < columns; column += 1) {
      const cell = taken.cells[row % high]?.[column % wide] ?? null
      const [to, on] = [at.top + row, at.left + column]
      const moved = taken.isCut
        ? cell?.formula
          ? { text: cell.formula }
          : holding(cell, 0, 0)
        : holding(
            cell,
            to - (taken.area.top + (row % high)),
            on - (taken.area.left + (column % wide)),
          )
      edits.push({
        column: on,
        row: to,
        ...(only === 'values' ? {} : { style: cell?.style ?? 0 }),
        ...(only === 'looks'
          ? {}
          : only === 'values'
            ? { value: cell?.error ? null : (cell?.value ?? null) }
            : moved),
      })
    }
  cells(edits)
  if (only !== 'values' && only !== 'looks' && source >= 0)
    movedMerges(parts, book, path, sheets[source]?.path ?? '', source, taken, at)
  return finished()
}

/** Cells joined into one stay so where they are put down. */
function movedMerges(
  parts: Parts,
  book: Workbook,
  path: string,
  from: string,
  source: number,
  taken: Taken,
  at: Area,
): void {
  const mine = (book.all[source]?.merges ?? []).filter(
    (merge) =>
      merge.top >= taken.area.top &&
      merge.bottom <= taken.area.bottom &&
      merge.left >= taken.area.left &&
      merge.right <= taken.area.right,
  )
  if (!mine.length) return
  const write = (to: string, change: (items: string[]) => string[]) => {
    const xml = parts.text(to)
    const items = change(itemsOf(sheetPart(xml, 'mergeCells') ?? '', 'mergeCell'))
    parts.put(
      to,
      withSheetPart(
        xml,
        'mergeCells',
        items.length ? `<mergeCells count="${items.length}">${items.join('')}</mergeCells>` : '',
      ),
    )
  }
  if (taken.isCut)
    write(from, (items) =>
      items.filter((item) => !mine.some((merge) => attribute(item, 'ref') === refOf(merge))),
    )
  write(path, (items) => {
    const next = mine.map((merge) => ({
      bottom: merge.bottom - taken.area.top + at.top,
      left: merge.left - taken.area.left + at.left,
      right: merge.right - taken.area.left + at.left,
      top: merge.top - taken.area.top + at.top,
    }))
    return [
      ...items.filter((item) => {
        const known = areaOf(attribute(item, 'ref') ?? '')
        return !known || !next.some((one) => meets(one, known))
      }),
      ...next.map((one) => `<mergeCell ref="${refOf(one)}"/>`),
    ]
  })
}

/** A formula whose row has been sorted elsewhere: what it reads on its own row goes with it. */
function sortedFormula(formula: string, from: number, to: number, home: string): string {
  const own = pointed(formula, (named, ref) => {
    const area = areaOf(ref)
    if (named && named.toLowerCase() !== home.toLowerCase()) return null
    if (!area || area.top !== from || area.bottom !== from) return null
    return movedFormula(ref, to - from, 0)
  })
  return own
}

/** Works out again the totals that leave hidden rows out. */
function recounted(parts: Parts, before: Workbook): { book: Workbook; bytes: Uint8Array } {
  const half = parts.bytes()
  const after = readWorkbook(half)
  const touched = new Set<string>()
  const { sheets } = bookOf(openPackage(half))
  const changes = new Map<number, CellChanges>()
  for (const { at, done } of whatFollowsMove(before, after, (at) => at, touched).values())
    putCell(changes, at, figureWritten(at, done))
  if (!changes.size) return { book: after, bytes: half }
  for (const [index, cells] of changes) {
    const path = sheets[index]?.path
    if (path) parts.put(path, sheetWith(parts.text(path), cells))
  }
  const out = parts.bytes()
  return { book: readWorkbook(out), bytes: out }
}

export type { Area, CellEdit, LookPatch, SheetChange, Shift }
export { areaOf, columnName, formulaAfter, inOneGo, refOf }

// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/**
 * An Excel 97 to 2003 workbook (.xls), read into the same shape as a newer one: a run of numbered
 * records, one for each cell, font, width and so on. Read only: to be changed it is saved as .xlsx.
 */

import { strToU8 } from 'fflate'
import { readDrawings } from './drawings'
import { readExtras } from './extras'
import { readNames } from './names'
import { type Area, refOf } from './refs'
import { type RuleLook, readRuleLooks, readRules } from './rules'
import {
  type CellValue,
  filterOf,
  type SheetCell,
  type Workbook,
  type WorkbookSheet,
  workOut,
} from './workbook'
import { escaped, sheetPart } from './write'
import { type Files, type Made, onlyChart, putDrawing, relsXml, type Sizes } from './xlsDrawings'
import { choicesXml, filterXml, linksIn, notesIn, pageXml, withUnread } from './xlsExtras'
import {
  CONTINUE,
  type Entry,
  ERRORS,
  entriesOf,
  type FormulaBook,
  formulaWords,
  letters,
  Steps,
  shortNumber,
  wholeColor,
  wordsAt,
} from './xlsRecords'
import { rulesXmlOf } from './xlsRules'
import { picturesIn, shapesIn, together } from './xlsShapes'
import { inksOf, looksIn, type OldLooks } from './xlsStyles'
import {
  colorReader,
  columnPixels,
  openPackage,
  packageOf,
  rowPixels,
  themeColors,
  WorkbookError,
  WorkbookLocked,
} from './xml'

/** Where in a cell's words another font starts, and which. */
export type Run = { at: number; font: number }
export type OldRow = { flags: number; height: number; isGiven: boolean; look: number }
export type OldColumn = { flags: number; from: number; look: number; to: number; width: number }
/** What a sheet of an .xls has that is not shown, or only roughly, for when it is written anew. */
export type OldSheet = {
  /** What comes after its cells, by the name of the part it is in an .xlsx. */
  after: Record<string, string>
  arrays: Map<SheetCell, Area>
  columns: OldColumn[]
  format: string
  guard: string
  notes: { author: string; column: number; isShown: boolean; row: number; words: string }[]
  properties: string
  rows: Map<number, OldRow>
  sheet: WorkbookSheet
  state: number
  view: string
}
export type OldBook = {
  files: Files
  looks: OldLooks
  lost: Set<string>
  names: string
  rules: string[]
  runs: WeakMap<SheetCell, Run[]>
  sheets: OldSheet[]
  theme: Uint8Array | null
}
/** What was read of each .xls that is open, for saving it as an .xlsx. */
export const oldBooks = new WeakMap<Workbook, OldBook>()

/** The workbook's list of words. One may break off at the end of a record and go on in the next. */
function sharedWords(parts: Uint8Array[]): { runs: Run[]; words: string }[] {
  const out: { runs: Run[]; words: string }[] = []
  let part = 0
  let at = 8
  const count = new DataView((parts[0] ?? new Uint8Array(8)).slice().buffer).getUint32(4, true)
  const byte = (): number => {
    while (at >= (parts[part]?.length ?? 0) && part < parts.length) {
      part += 1
      at = 0
    }
    const value = parts[part]?.[at] ?? 0
    at += 1
    return value
  }
  const short = () => byte() | (byte() << 8)
  while (out.length < count && part < parts.length) {
    let left = short()
    let flags = byte()
    const runs = flags & 8 ? short() : 0
    const extra = flags & 4 ? short() | (short() << 16) : 0
    let words = ''
    while (left > 0 && part < parts.length) {
      if (at >= (parts[part]?.length ?? 0)) {
        // The next record says afresh whether its letters are one byte or two.
        part += 1
        at = 0
        flags = (flags & ~1) | (byte() & 1)
      }
      const size = flags & 1 ? 2 : 1
      const fits = Math.min(left, Math.max(1, Math.floor(((parts[part]?.length ?? 0) - at) / size)))
      words += letters(parts[part] ?? new Uint8Array(), at, fits, size === 2)
      at += fits * size
      left -= fits
    }
    const fonts = Array.from({ length: runs }, () => ({ at: short(), font: short() }))
    for (let skip = extra; skip > 0; skip -= 1) byte()
    out.push({ runs: fonts, words })
  }
  return out
}

const BUILT_IN: Record<number, string> = {
  3: 'Extract',
  4: 'Database',
  5: 'Criteria',
  6: 'Print_Area',
  7: 'Print_Titles',
  13: '_FilterDatabase',
}
const SPREADSHEET =
  'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'

/** The theme a newer Excel puts in the older file, as it is in an .xlsx. */
function themeIn(entries: Entry[]): Uint8Array | null {
  const at = entries.findIndex((entry) => entry.id === 0x896)
  const first = entries[at]
  // Any other number says it is Office's own of the time, and leaves it out.
  if (!first || first.data.length < 20 || first.view.getUint32(12, true) !== 0) return null
  const parts = [first.data.subarray(16)]
  for (
    let next = at + 1;
    entries[next]?.id === 0x812 || entries[next]?.id === CONTINUE;
    next += 1
  ) {
    const { data, id } = entries[next] as Entry
    parts.push(id === CONTINUE ? data : data.subarray(12))
  }
  try {
    const { files } = openPackage(together(parts))
    return (
      files[Object.keys(files).find((path) => /theme\/theme\d*\.xml$/.test(path)) ?? ''] ?? null
    )
  } catch {
    return null
  }
}

/** The records of one sheet, from its start to its end, and those not of a chart lying on it. */
function spanOf(entries: Entry[], at: number): { all: Entry[]; own: Entry[] } {
  const first = entries.findIndex((entry) => entry.at === at)
  const [all, own]: [Entry[], Entry[]] = [[], []]
  let depth = 0
  for (let next = first; first >= 0 && next < entries.length; next += 1) {
    const entry = entries[next] as Entry
    all.push(entry)
    if (entry.id === 0x809) depth += 1
    else if (entry.id === 0x0a) {
      depth -= 1
      if (depth <= 0) break
    } else if (depth === 1) own.push(entry)
  }
  return { all, own }
}

type Shared = Area & { entry: Entry; isArray: boolean }
/** What reading each sheet needs of the workbook around it. */
type Around = {
  book: FormulaBook
  looks: OldLooks
  lost: Set<string>
  runs: WeakMap<SheetCell, Run[]>
  words: { runs: Run[]; words: string }[]
}
type Cells = Pick<OldSheet, 'arrays' | 'columns' | 'format' | 'properties' | 'rows' | 'view'> & {
  blank: SheetCell[]
  formulas: number
  sheet: WorkbookSheet
  sizes: Sizes
}

/** A sheet's cells, and the rows, columns and window they are seen through. */
function readCells(name: string, entries: Entry[], around: Around): Cells {
  const { book, looks, lost, runs, words } = around
  const cells: WorkbookSheet['cells'] = new Map()
  const heights = new Map<number, number>()
  const rows = new Map<number, OldRow>()
  const columns: OldColumn[] = []
  const merges: WorkbookSheet['merges'] = []
  const shared: Shared[] = []
  const arrays = new Map<SheetCell, Area>()
  const waiting: { cell: SheetCell; column: number; row: number }[] = []
  const blank: SheetCell[] = []
  let [rowCount, columnCount, usualWidth, rowHeight, formulas] = [0, 0, 74, 17, 0]
  let [usualPixels, usualPoints] = [64, 12.75]
  let frozen = { columns: 0, rows: 0 }
  let [gridlines, isFrozen] = [true, false]
  let last: SheetCell | null = null
  let [window, zoom, corner, pane] = [0x36, 100, [0, 0], [0, 0]]
  let format = ''
  let summed = 0xc0
  const put = (row: number, column: number, look: number, value: CellValue) => {
    const cell: SheetCell = { style: look, value }
    const line = cells.get(row) ?? new Map<number, SheetCell>()
    cells.set(row, line)
    line.set(column, cell)
    rowCount = Math.max(rowCount, row + 1)
    columnCount = Math.max(columnCount, column + 1)
    return cell
  }
  for (const entry of entries) {
    const { data, id, view } = entry
    const spot = () =>
      [view.getUint16(0, true), view.getUint16(2, true), view.getUint16(4, true)] as const
    if (id === 0xfd) {
      const kept = words[view.getUint32(6, true)]
      const cell = put(...spot(), kept?.words ?? '')
      if (kept?.runs.length) runs.set(cell, kept.runs)
    } else if (id === 0x204) put(...spot(), wordsAt(entry, 6, true))
    else if (id === 0x203) put(...spot(), view.getFloat64(6, true))
    else if (id === 0x27e) put(...spot(), shortNumber(view.getInt32(6, true)))
    else if (id === 0xbd) {
      const [row, column] = spot()
      for (let one = 0; 4 + one * 6 + 6 <= data.length - 2; one += 1) {
        put(
          row,
          column + one,
          view.getUint16(4 + one * 6, true),
          shortNumber(view.getInt32(6 + one * 6, true)),
        )
      }
    } else if (id === 0x201) put(...spot(), null)
    else if (id === 0xbe) {
      const [row, column] = spot()
      for (let one = 0; 4 + one * 2 + 2 <= data.length - 2; one += 1) {
        put(row, column + one, view.getUint16(4 + one * 2, true), null)
      }
    } else if (id === 0x205) {
      const value = data[6] ?? 0
      const cell = put(...spot(), data[7] ? (ERRORS[value] ?? '#N/A') : value === 1)
      if (data[7]) cell.error = true
    } else if (id === 0x06) {
      const [row, column, look] = spot()
      const cell = put(row, column, look, null)
      if (view.getUint16(12, true) === 0xffff) {
        const kind = data[6]
        // Words follow in a record of their own; a script that writes none has not worked it out.
        if (kind === 0) cell.unknown = true
        else if (kind === 3) {
          cell.value = ''
          blank.push(cell)
        } else if (kind === 1) cell.value = data[8] === 1
        else if (kind === 2) {
          cell.value = ERRORS[data[8] ?? 0] ?? '#N/A'
          cell.error = true
        }
      } else cell.value = view.getFloat64(6, true)
      last = cell
      formulas += 1
      if (data[22] === 1) waiting.push({ cell, column, row })
      else {
        const made = formulaWords(data, 22, view.getUint16(20, true), { column, row }, book)
        if (made) cell.formula = made
        else lost.add('formulas')
      }
    } else if (id === 0x207) {
      if (last) {
        last.value = wordsAt(entry, 0, true)
        last.unknown = false
      }
    } else if (id === 0x4bc || id === 0x221) {
      shared.push({
        bottom: view.getUint16(2, true),
        entry,
        isArray: id === 0x221,
        left: data[4] ?? 0,
        right: data[5] ?? 0,
        top: view.getUint16(0, true),
      })
    } else if (id === 0x208) {
      const [row, height, flags] = [
        view.getUint16(0, true),
        view.getUint16(6, true),
        view.getUint16(12, true),
      ]
      const look = flags & 0x80 ? view.getUint16(14, true) & 0xfff : looks.plain
      const isGiven = Boolean(flags & 0x40 && !(height & 0x8000))
      rows.set(row, { flags, height: (height & 0x7fff) / 20, isGiven, look })
      if (flags & 0x20) heights.set(row, 0)
      // One nobody set is fitted to its words here, as it would be there.
      else if (isGiven) heights.set(row, rowPixels((height & 0x7fff) / 20))
    } else if (id === 0x225) {
      usualPoints = view.getUint16(2, true) / 20
      rowHeight = rowPixels(usualPoints)
      const flags = view.getUint16(0, true)
      format += ` defaultRowHeight="${usualPoints}"${flags & 1 ? ' customHeight="1"' : ''}${flags & 2 ? ' zeroHeight="1"' : ''}`
    } else if (id === 0x55) {
      const count = view.getUint16(0, true)
      usualWidth = columnPixels(count + 0.71)
      usualPixels = Math.ceil((count * 7 + 5) / 8) * 8
      format = `${count === 8 ? '' : ` baseColWidth="${count}"`}${format}`
    } else if (id === 0x99) {
      const width = view.getUint16(0, true) / 256
      usualWidth = columnPixels(width)
      usualPixels = Math.round(width * 7)
      format = ` defaultColWidth="${width}"${format}`
    } else if (id === 0x7d) {
      columns.push({
        flags: view.getUint16(8, true),
        from: view.getUint16(0, true),
        look: view.getUint16(6, true),
        to: Math.min(255, view.getUint16(2, true)),
        width: view.getUint16(4, true) / 256,
      })
    } else if (id === 0xe5) {
      for (let one = 0; one < view.getUint16(0, true); one += 1) {
        const from = 2 + one * 8
        const [top, bottom, left, right] = [0, 2, 4, 6].map((by) =>
          view.getUint16(from + by, true),
        ) as [number, number, number, number]
        merges.push({ bottom, left, right, top })
        rowCount = Math.max(rowCount, bottom + 1)
        columnCount = Math.max(columnCount, right + 1)
      }
    } else if (id === 0x23e) {
      window = view.getUint16(0, true)
      corner = [view.getUint16(2, true), view.getUint16(4, true)]
      gridlines = Boolean(window & 2)
      isFrozen = Boolean(window & 8)
    } else if (id === 0x41) {
      frozen = { columns: view.getUint16(0, true), rows: view.getUint16(2, true) }
      pane = [view.getUint16(4, true), view.getUint16(6, true)]
    } else if (id === 0xa0) {
      zoom = Math.round((view.getUint16(0, true) / (view.getUint16(2, true) || 1)) * 100)
    } else if (id === 0x81) summed = view.getUint16(0, true)
    else if (id === 0xb0) lost.add('pivot tables')
  }
  for (const { cell, column, row } of waiting) {
    const one = shared.find(
      (group) =>
        row >= group.top && row <= group.bottom && column >= group.left && column <= group.right,
    )
    if (!one) {
      lost.add('formulas')
      continue
    }
    const isFirst = row === one.top && column === one.left
    // The other cells of an array have its figures, and no formula of their own.
    if (one.isArray && !isFirst) continue
    const at = one.isArray ? 14 : 10
    const size = one.entry.view.getUint16(at - 2, true)
    const made = formulaWords(one.entry.data, at, size, { column, row }, book)
    if (made) cell.formula = made
    else lost.add('formulas')
    if (made && one.isArray) arrays.set(cell, one)
  }
  const dressedAs = (look: number | undefined) => (look && look !== looks.plain ? look : 0)
  const columnAt = (column: number) => columns.find((one) => column >= one.from && column <= one.to)
  const isPaned = isFrozen && (frozen.columns > 0 || frozen.rows > 0)
  const place = ([row = 0, column = 0]: number[]) =>
    refOf({ bottom: row, left: column, right: column, top: row })
  const settings = [
    window & 1 ? ' showFormulas="1"' : '',
    window & 2 ? '' : ' showGridLines="0"',
    window & 4 ? '' : ' showRowColHeaders="0"',
    window & 16 ? '' : ' showZeros="0"',
    window & 64 ? ' rightToLeft="1"' : '',
    zoom >= 10 && zoom <= 400 && zoom !== 100 ? ` zoomScale="${zoom}"` : '',
    corner.some(Boolean) ? ` topLeftCell="${place(corner)}"` : '',
  ].join('')
  const [split, active] = [
    `${frozen.columns ? ` xSplit="${frozen.columns}"` : ''}${frozen.rows ? ` ySplit="${frozen.rows}"` : ''}`,
    frozen.columns && frozen.rows ? 'bottomRight' : frozen.rows ? 'bottomLeft' : 'topRight',
  ]
  const start = [Math.max(pane[0] ?? 0, frozen.rows), Math.max(pane[1] ?? 0, frozen.columns)]
  return {
    arrays,
    blank,
    columns,
    format: /defaultRowHeight/.test(format) ? format : `${format} defaultRowHeight="12.75"`,
    formulas,
    properties: `${(summed & 0xc0) === 0xc0 ? '' : `<outlinePr${summed & 0x40 ? '' : ' summaryBelow="0"'}${summed & 0x80 ? '' : ' summaryRight="0"'}/>`}`,
    rows,
    sheet: {
      cells,
      columnCount,
      drawings: [],
      filter: null,
      frozen: isFrozen ? frozen : { columns: 0, rows: 0 },
      gridlines,
      hasLinesDressed:
        columns.some((one) => dressedAs(one.look)) ||
        [...rows.values()].some((one) => dressedAs(one.look)),
      heights,
      merges,
      name,
      rowCount,
      rowHeight,
      rules: [],
      styleAt: (row, column) => dressedAs(rows.get(row)?.look) || dressedAs(columnAt(column)?.look),
      tabColor: null,
      tables: [],
      usualWidth,
      widthOf: (column) => {
        const one = columnAt(column)
        return one ? (one.flags & 1 ? 0 : columnPixels(one.width)) : null
      },
    },
    sizes: {
      height: (row) => {
        const one = rows.get(row)
        return one && one.flags & 0x20 ? 0 : Math.round(((one?.height ?? usualPoints) * 4) / 3)
      },
      width: (column) => {
        const one = columnAt(column)
        return one ? (one.flags & 1 ? 0 : Math.round(one.width * 7)) : usualPixels
      },
    },
    view: `<sheetView${settings} workbookViewId="0">${isPaned ? `<pane${split} topLeftCell="${place(start)}" activePane="${active}" state="frozen"/><selection pane="${active}"/>` : ''}</sheetView>`,
  }
}

export function readXls(stream: Uint8Array): Workbook {
  const entries = entriesOf(stream)
  const version = entries[0]?.id === 0x809 ? entries[0].view.getUint16(0, true) : 0
  if (version !== 0x600) {
    throw new WorkbookError('This file is from before Excel 97. Save it as .xlsx to open it here.')
  }
  const sheets: { at: number; kind: number; name: string; state: number }[] = []
  const named: Entry[] = []
  const names: string[] = []
  const places: { book: number; first: number; last: number }[] = []
  /** Workbooks it points to: its own, and the ones functions were added from, with their names. */
  const books: { added: string[] | null; isOwn: boolean }[] = []
  const lost = new Set<string>()
  let words: { runs: Run[]; words: string }[] = []
  let date1904 = false
  const drawn: Uint8Array[] = []
  let index = 0
  for (; index < entries.length; index += 1) {
    const entry = entries[index] as Entry
    const { data, id, view } = entry
    if (id === 0x0a) break
    if (id === 0x2f) throw new WorkbookLocked()
    /** A record and the ones it goes on in. */
    const whole = (more: number[]): Uint8Array[] => {
      const parts = [data]
      while (more.includes(entries[index + 1]?.id ?? -1)) {
        index += 1
        parts.push((entries[index] as Entry).data)
      }
      return parts
    }
    if (id === 0x22) date1904 = view.getUint16(0, true) === 1
    else if (id === 0x85) {
      sheets.push({
        at: view.getUint32(0, true),
        kind: data[5] ?? 0,
        name: wordsAt(entry, 6, false),
        state: (data[4] ?? 0) & 3,
      })
    } else if (id === 0xfc) words = sharedWords(whole([CONTINUE]))
    else if (id === 0xeb) drawn.push(...whole([0xeb, CONTINUE]))
    else if (id === 0x1ae) {
      const kind = data.length === 4 ? view.getUint16(2, true) : 0
      books.push({ added: kind === 0x3a01 ? [] : null, isOwn: kind === 0x0401 })
    } else if (id === 0x23) books.at(-1)?.added?.push(wordsAt(entry, 6, false))
    else if (id === 0x17) {
      for (let at = 0; at < view.getUint16(0, true) && 8 + at * 6 <= data.length; at += 1) {
        const from = 2 + at * 6
        places.push({
          book: view.getUint16(from, true),
          first: view.getInt16(from + 2, true),
          last: view.getInt16(from + 4, true),
        })
      }
    } else if (id === 0x18) {
      const flags = view.getUint16(0, true)
      const name = letters(data, 15, data[3] ?? 0, Boolean((data[14] ?? 0) & 1))
      names.push(flags & 0x20 ? '' : name)
      named.push(entry)
    } else if (id === 0xd3) lost.add('macros')
  }
  const global = entries.slice(0, index)
  const theme = themeIn(global)
  const themed = theme && packageOf({ theme }).parse('theme')
  const themeInks = themeColors(themed)
  const order = 'lt1 dk1 lt2 dk2 accent1 accent2 accent3 accent4 accent5 accent6 hlink folHlink'
  const inks = inksOf(
    global,
    themed ? order.split(' ').map((one) => themeInks.get(one) ?? '000000') : null,
  )
  const looks = looksIn(global, inks)
  const formats = new Map(
    global
      .filter((entry) => entry.id === 0x41e)
      .map((entry) => [entry.view.getUint16(0, true), wordsAt(entry, 2, true)]),
  )
  const book = {
    addedAt: (at: number, name: number) => {
      const from = books[places[at]?.book ?? -1]
      return (from?.isOwn ? names[name - 1] : from?.added?.[name - 1]) || null
    },
    colorAt: inks.at,
    fontAt: looks.fontAt,
    formatAt: (at: number) => formats.get(at) ?? BUILT_IN_FORMATS[at] ?? 'General',
    inks,
    names,
    sheetAt: (at: number) => {
      const place = places[at]
      if (!place || !books[place.book]?.isOwn) return null
      const [first, last] = [sheets[place.first]?.name, sheets[place.last]?.name]
      return first && last ? (first === last ? first : `${first}:${last}`) : null
    },
  }
  let isShort = false
  /** Reads a part the cells do without: one that is damaged is left out, and the rest still opens. */
  const tried = <Kind>(read: () => Kind, without: Kind, what: string): Kind => {
    try {
      return read()
    } catch {
      lost.add(what)
      return without
    }
  }
  const pictures = tried(() => picturesIn(together(drawn)), [], 'drawings')
  const runs: OldBook['runs'] = new WeakMap()
  const files: Files = {}
  const rules: string[] = []
  const around: Around = { book, looks, lost, runs, words }

  // The sheets kept, and where each is among them: a name of one sheet says which by its place.
  const listed = sheets.flatMap((sheet, at) => (sheet.kind === 0 || sheet.kind === 2 ? [at] : []))
  if (listed.length < sheets.length) lost.add('macros')
  const nameXml: string[] = []
  const filters = new Map<number, string>()
  for (const { data, view } of named) {
    const [flags, home] = [view.getUint16(0, true), listed.indexOf(view.getUint16(8, true) - 1)]
    const wide = Boolean((data[14] ?? 0) & 1)
    const count = data[3] ?? 0
    const own = letters(data, 15, count, wide)
    const builtIn = flags & 0x20 ? BUILT_IN[own.charCodeAt(0)] : undefined
    if ((flags & 0x20 && !builtIn) || /^_xl/.test(own) || flags & 0xa) continue
    const made = formulaWords(
      data,
      15 + count * (wide ? 2 : 1),
      view.getUint16(4, true),
      { column: 0, row: 0 },
      book,
    )?.slice(1)
    if (!made) continue
    if (builtIn === '_FilterDatabase')
      filters.set(home, made.slice(made.lastIndexOf('!') + 1).replaceAll('$', ''))
    nameXml.push(
      `<definedName name="${builtIn ? `_xlnm.${builtIn}` : escaped(own)}"${home >= 0 ? ` localSheetId="${home}"` : ''}${flags & 1 ? ' hidden="1"' : ''}>${escaped(made)}</definedName>`,
    )
  }

  const blank: SheetCell[] = []
  let formulaCount = 0
  const kept = listed.map((at, number): OldSheet & { unread: number[] } => {
    const { at: start, kind, name, state } = sheets[at] as (typeof sheets)[number]
    const { all, own } = spanOf(entries, start)
    // A chart's own sheet has the figures it was drawn from where another has its cells.
    const cells = readCells(name, kind === 2 ? [] : own, around)
    blank.push(...cells.blank)
    formulaCount += cells.formulas
    const path = `xl/worksheets/sheet${number + 1}.xml`
    const links: Parameters<typeof relsXml>[0] = []
    const link = (type: string, to: string, outside = false): string => {
      links.push({ id: `rId${links.length + 1}`, outside, to, type })
      return `rId${links.length}`
    }
    let drawing: Made = { hasDrawing: false, isShort: false, notes: new Map() }
    try {
      const shapes =
        kind === 2
          ? onlyChart(own)
          : shapesIn(all, (value) =>
              value >>> 24 === 8
                ? inks.at(value & 0xffff)
                : value >>> 24 === 0
                  ? wholeColor(2, value, 0, inks)
                  : null,
            )
      drawing = putDrawing(files, number + 1, shapes, pictures, book, cells.sizes)
    } catch {
      drawing.isShort = true
    }
    isShort ||= drawing.isShort
    if (kind === 2) {
      cells.sheet.gridlines = false
      cells.view = cells.view.replace('<sheetView', '<sheetView showGridLines="0"')
    }
    const shown = drawing.hasDrawing
      ? `<drawing r:id="${link('drawing', `../drawings/drawing${number + 1}.xml`)}"/>`
      : ''
    const reached = tried(() => linksIn(own), [], 'links')
      .map(({ place, ref, target, tip }) => {
        const id = target ? ` r:id="${link('hyperlink', target, true)}"` : ''
        return `<hyperlink ref="${ref}"${id}${place ? ` location="${escaped(place)}"` : ''}${tip ? ` tooltip="${escaped(tip)}"` : ''}/>`
      })
      .join('')
    const made = tried(
      () => rulesXmlOf(own, rules.length, book),
      { looks: [], rules: '' },
      'conditional formatting',
    )
    rules.push(...made.looks)
    const ref = filters.get(number)
    // Where a filter was, and is no longer, only the name of its cells is left.
    const filter =
      ref && own.some((entry) => entry.id === 0x9d)
        ? tried(() => filterXml(own, ref), { unread: [], xml: '' }, 'filters')
        : { unread: [], xml: '' }
    if (filter.unread.length) lost.add('filters')
    const page = tried(() => pageXml(own), { after: '', guard: '', isFitted: false }, 'page setup')
    const after: OldSheet['after'] = {
      autoFilter: filter.xml,
      conditionalFormatting: made.rules,
      dataValidations: tried(() => choicesXml(own, book), '', 'dropdowns'),
      drawing: shown,
      hyperlinks: reached && `<hyperlinks>${reached}</hyperlinks>`,
      page: kind === 2 ? '' : page.after,
    }
    const notes = tried(() => notesIn(own), [], 'notes')
      .map(({ object, ...note }) => ({ ...note, words: drawing.notes.get(object) ?? '' }))
      .filter((note) => note.words)
    if (notes.length) {
      files[`xl/comments${number + 1}.xml`] = notesXml(notes)
      link('comments', `../comments${number + 1}.xml`)
    }
    files[path] =
      `<worksheet ${SPREADSHEET}><sheetData></sheetData>${after.autoFilter}${after.conditionalFormatting}${after.dataValidations}${after.hyperlinks}${after.drawing}</worksheet>`
    if (links.length) files[`xl/worksheets/_rels/sheet${number + 1}.xml.rels`] = relsXml(links)
    cells.sheet.tabColor = tabColorIn(own, inks)
    const tab = cells.sheet.tabColor
    return {
      after,
      arrays: cells.arrays,
      columns: cells.columns,
      format: cells.format,
      guard: page.guard,
      notes,
      properties: `${tab ? `<tabColor rgb="FF${tab.slice(1).toUpperCase()}"/>` : ''}${cells.properties}${page.isFitted ? '<pageSetUpPr fitToPage="1"/>' : ''}`,
      rows: cells.rows,
      sheet: cells.sheet,
      state,
      unread: filter.unread,
      view: cells.view,
    }
  })
  if (!kept.some((one) => !one.state))
    throw new WorkbookError('This workbook has no sheets to show.')

  // What the newer readers know how to read is given to them as an .xlsx has it.
  files['_rels/.rels'] = relsXml([{ id: 'rId1', to: 'xl/workbook.xml', type: 'officeDocument' }])
  files['xl/workbook.xml'] = bookXml(kept, nameXml.join(''), date1904)
  files['xl/_rels/workbook.xml.rels'] = relsXml(
    kept.map((_, at) => ({
      id: `rId${at + 1}`,
      to: `worksheets/sheet${at + 1}.xml`,
      type: 'worksheet',
    })),
  )
  const zip = packageOf(
    Object.fromEntries(
      Object.entries(files).map(([path, one]) => [
        path,
        typeof one === 'string' ? strToU8(one) : one,
      ]),
    ),
  )
  const colorOf = colorReader(themed)
  const ruleLooks: RuleLook[] = rules.length
    ? readRuleLooks(
        packageOf({
          styles: strToU8(`<styleSheet><dxfs>${rules.join('')}</dxfs></styleSheet>`),
        }).parse('styles'),
        colorOf,
      )
    : []
  kept.forEach(({ after, sheet, unread }, at) => {
    const path = `xl/worksheets/sheet${at + 1}.xml`
    const xml = files[path] as string
    sheet.filter = withUnread(filterOf(sheetPart(xml, 'autoFilter')), unread)
    if (after.conditionalFormatting) sheet.rules = readRules(xml, ruleLooks, colorOf)
    sheet.extras = readExtras(zip, path, xml)
    try {
      sheet.drawings = after.drawing ? readDrawings(zip, path, themeInks) : []
    } catch {
      isShort = true
    }
  })
  const read = kept.map((one) => one.sheet)
  // Every formula coming to nothing is a script's doing, which leaves the working out to Excel.
  if (blank.length === formulaCount) for (const cell of blank) cell.unknown = true
  const found = readNames(zip)
  workOut(read, found)
  const out: Workbook = {
    all: read,
    date1904,
    isOld: true,
    names: found,
    sheets: kept.filter((one) => !one.state).map((one) => one.sheet),
    styles: looks.styles,
    undrawn: isShort,
  }
  if (isShort) lost.add('drawings')
  oldBooks.set(out, {
    files,
    looks,
    lost,
    names: nameXml.join(''),
    rules,
    runs,
    sheets: kept,
    theme,
  })
  return out
}

/** Formats Excel knows by number that a chart has to be told in full. */
const BUILT_IN_FORMATS: Record<number, string> = {
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  9: '0%',
  10: '0.00%',
  11: '0.00E+00',
  14: 'm/d/yyyy',
  15: 'd-mmm-yy',
  16: 'd-mmm',
  17: 'mmm-yy',
  18: 'h:mm AM/PM',
  20: 'h:mm',
  22: 'm/d/yyyy h:mm',
  37: '#,##0;(#,##0)',
  38: '#,##0;[Red](#,##0)',
  39: '#,##0.00;(#,##0.00)',
  40: '#,##0.00;[Red](#,##0.00)',
  49: '@',
}

function tabColorIn(entries: Entry[], inks: Parameters<typeof wholeColor>[3]): string | null {
  const entry = entries.find((one) => one.id === 0x862)
  if (!entry || entry.data.length < 20) return null
  if (entry.data.length >= 40) {
    const steps = new Steps(entry, 24)
    const color = wholeColor(steps.long(), steps.long(), steps.figure(), inks)
    if (color) return color
  }
  return inks.at(entry.view.getUint32(16, true) & 127)
}

function notesXml(notes: OldSheet['notes']): string {
  const authors = [...new Set(notes.map((note) => note.author))]
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors>${authors.map((one) => `<author>${escaped(one)}</author>`).join('')}</authors><commentList>${notes
    .map(
      ({ author, column, row, words }) =>
        `<comment ref="${refOf({ bottom: row, left: column, right: column, top: row })}" authorId="${authors.indexOf(author)}"><text><r><t xml:space="preserve">${escaped(words)}</t></r></text></comment>`,
    )
    .join('')}</commentList></comments>`
}

const bookXml = (sheets: OldSheet[], names: string, date1904: boolean): string =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook ${SPREADSHEET}><workbookPr${date1904 ? ' date1904="1"' : ''}/><bookViews><workbookView activeTab="${Math.max(
    0,
    sheets.findIndex((one) => !one.state),
  )}"/></bookViews><sheets>${sheets
    .map(
      ({ sheet, state }, at) =>
        `<sheet name="${escaped(sheet.name)}" sheetId="${at + 1}"${state ? ` state="${state === 2 ? 'veryHidden' : 'hidden'}"` : ''} r:id="rId${at + 1}"/>`,
    )
    .join('')}</sheets>${names ? `<definedNames>${names}</definedNames>` : ''}</workbook>`

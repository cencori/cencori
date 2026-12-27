// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/**
 * An Excel workbook read for showing: every sheet's cells with the formats, colours, borders,
 * widths, merged cells and frozen rows its file gives them.
 *
 * An .xlsx is a zip of XML. The small parts (styles, theme, the list of sheets) go through the
 * browser's own XML parser; the cells, of which there may be hundreds of thousands, are read as
 * text. Figures are the ones Excel last saved. A file written by a script has formulas and no
 * figures, and those are worked out here.
 */
import SSF from './vendor/ssf'
import { readCompoundFile } from './compoundFile'
import { columnName, computeSheets, literal } from './calc'
import { type Drawing, readDrawings } from './drawings'
import { type Extras, readExtras } from './extras'
import { quotedFormat } from './formats'
import { type Names, readNames } from './names'
import { type Area, areaOf } from './refs'
import { type Rule, readRuleLooks, readRules } from './rules'
import { readTableStyles, readTables, type SheetTable } from './tableStyles'
import { treeOf } from './tree'
import { itemsOf, sheetPart } from './write'
import { readXls } from './xls'
import {
  attribute,
  bookOf,
  type ColorReader,
  child,
  children,
  colorReader,
  columnPixels,
  decoded,
  isOn,
  isUnpacked,
  openPackage,
  readOnce,
  rowPixels,
  themeColors,
  unprefixed,
  WorkbookError,
  WorkbookLocked,
} from './xml'

export type CellValue = number | string | boolean | null
export type SheetCell = {
  value: CellValue
  /** The formula, with its =, when it is one. */
  formula?: string
  /** An error the cell came to: #DIV/0!. */
  error?: boolean
  /** A formula with no figure in the file that could not be worked out here either. */
  unknown?: boolean
  style: number
}
export type CellLine = {
  color: string | null
  style: 'dashed' | 'dotted' | 'double' | 'solid'
  width: number
}
export type CellStyle = {
  align: 'center' | 'left' | 'right' | null
  bold: boolean
  border: { bottom?: CellLine; left?: CellLine; right?: CellLine; top?: CellLine }
  color: string | null
  fill: string | null
  font: string | null
  format: number | string
  indent: number
  italic: boolean
  /** The font's size in points. */
  size: number
  strike: boolean
  underline: boolean
  vertical: 'bottom' | 'center' | 'top'
  wrap: boolean
}
export type Merge = { bottom: number; left: number; right: number; top: number }
/** `kept`: by a column's place in the area, the words shown; null when it filters some other way. */
export type Filter = { area: Area; kept: Map<number, Set<string> | null> }
export type WorkbookSheet = {
  /** Notes, links, dropdowns and tables; an .xls may have none read. */
  extras?: Extras
  /** Cells by row, then column, both counted from 0. */
  cells: Map<number, Map<number, SheetCell>>
  columnCount: number
  drawings: Drawing[]
  /** The heading row's filter: the cells it covers, and what each column of them lets through. */
  filter: Filter | null
  frozen: { columns: number; rows: number }
  gridlines: boolean
  heights: Map<number, number>
  merges: Merge[]
  name: string
  rowCount: number
  rowHeight: number
  /** A look given to a whole row or column, for the cells the file does not have. */
  styleAt: (row: number, column: number) => number
  hasLinesDressed: boolean
  tabColor: string | null
  /** Colours and marks a cell takes by what is in it. */
  rules: Rule[]
  /** Its tables and pivot tables, which dress the cells in them. */
  tables: SheetTable[]
  /** The width of a column given none, in pixels. */
  usualWidth: number
  /** A column's own width in pixels, 0 when hidden; null when it was given none. */
  widthOf: (column: number) => number | null
}
export type Workbook = {
  date1904: boolean
  /** Every sheet, the hidden ones too, which formulas and charts may read from. */
  all: WorkbookSheet[]
  /** The sheet the file was left on, which it opens on. */
  front?: string
  /** An .xls: shown, but not written. */
  isOld: boolean
  names: Names
  /** The sheets shown. */
  sheets: WorkbookSheet[]
  styles: CellStyle[]
  /** The file has charts or pictures that are not drawn here. */
  undrawn: boolean
}

/** Past this many cells with figures missing, working them out would hold the window up. */
const MAX_WORKED_OUT_CELLS = 300_000

export const LINES: Record<string, Omit<CellLine, 'color'>> = {
  dashDot: { style: 'dashed', width: 1 },
  dashDotDot: { style: 'dashed', width: 1 },
  dashed: { style: 'dashed', width: 1 },
  dotted: { style: 'dotted', width: 1 },
  double: { style: 'double', width: 3 },
  hair: { style: 'dotted', width: 1 },
  medium: { style: 'solid', width: 2 },
  mediumDashDot: { style: 'dashed', width: 2 },
  mediumDashDotDot: { style: 'dashed', width: 2 },
  mediumDashed: { style: 'dashed', width: 2 },
  slantDashDot: { style: 'dashed', width: 2 },
  thick: { style: 'solid', width: 3 },
  thin: { style: 'solid', width: 1 },
}

function readStyles(styles: Element | null, colorOf: ColorReader): CellStyle[] {
  const formats = new Map(
    children(child(styles, 'numFmts')).map((node) => [
      Number(node.getAttribute('numFmtId')),
      node.getAttribute('formatCode') ?? 'General',
    ]),
  )
  const fonts = children(child(styles, 'fonts'), 'font')
  const fills = children(child(styles, 'fills'), 'fill')
  const borders = children(child(styles, 'borders'), 'border')
  const read = children(child(styles, 'cellXfs'), 'xf').map((xf): CellStyle => {
    const at = (name: string) => Number(xf.getAttribute(name) ?? 0)
    const font = fonts[at('fontId')]
    const pattern = child(fills[at('fillId')], 'patternFill')
    const alignment = child(xf, 'alignment')
    const horizontal = alignment?.getAttribute('horizontal') ?? ''
    const vertical = alignment?.getAttribute('vertical') ?? 'bottom'
    const border: CellStyle['border'] = {}
    for (const side of ['bottom', 'left', 'right', 'top'] as const) {
      const node = child(borders[at('borderId')], side)
      const line = LINES[node?.getAttribute('style') ?? '']
      if (line) border[side] = { ...line, color: colorOf(child(node, 'color'), true) }
    }
    return {
      align:
        horizontal === 'center' || horizontal === 'centerContinuous'
          ? 'center'
          : horizontal === 'left' || horizontal === 'right'
            ? horizontal
            : null,
      bold: isOn(child(font, 'b')),
      border,
      color: colorOf(child(font, 'color'), true),
      fill:
        pattern?.getAttribute('patternType') === 'solid'
          ? colorOf(child(pattern, 'fgColor'))
          : null,
      font:
        child(font, 'name')
          ?.getAttribute('val')
          ?.replace(/["\\;]/g, '') ?? null,
      format: formats.get(at('numFmtId')) ?? at('numFmtId'),
      indent: Number(alignment?.getAttribute('indent') ?? 0),
      italic: isOn(child(font, 'i')),
      size: Number(child(font, 'sz')?.getAttribute('val') ?? 11) || 11,
      strike: isOn(child(font, 'strike')),
      underline: isOn(child(font, 'u')),
      vertical: vertical === 'top' || vertical === 'center' ? vertical : 'bottom',
      wrap: ['1', 'true'].includes(alignment?.getAttribute('wrapText') ?? ''),
    }
  })
  return read.length ? read : readStyles(PLAIN_STYLES(), colorOf)
}

const PLAIN_STYLES = (): Element | null =>
  treeOf('<styleSheet><cellXfs><xf numFmtId="0"/></cellXfs></styleSheet>')

/** The words of a string item, its pieces joined; how a Japanese word is read aloud is left out. */
const wordsOf = (xml: string): string =>
  [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)]
    .map(([, words]) => decoded(words ?? ''))
    .join('')

/** A formula moved from the cell that keeps it to one that shares it. */
export function movedFormula(formula: string, down: number, across: number): string {
  const column = (held: string, name: string) => {
    if (held) return `$${name}`
    const at = placeOf(`${name}1`).column + across
    return at < 0 ? null : columnName(at)
  }
  return formula
    .split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/)
    .map((part, index) =>
      index % 2
        ? part
        : part.replace(
            /(?<![\w.$])(?:(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d*)(?![\w(!.])|(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})(?![\w(!.$]))/g,
            (_, heldColumn, name, heldRow, row, heldFrom, from, heldTo, to) => {
              if (from) {
                const ends = [column(heldFrom, from), column(heldTo, to)]
                return ends.includes(null) ? '#REF!' : ends.join(':')
              }
              const moved = column(heldColumn, name)
              const line = heldRow ? Number(row) : Number(row) + down
              return moved === null || line < 1 ? '#REF!' : `${moved}${heldRow}${line}`
            },
          ),
    )
    .join('')
}

export function placeOf(name: string): { column: number; row: number } {
  let column = 0
  let at = 0
  for (; at < name.length; at += 1) {
    const code = name.charCodeAt(at) & ~32
    if (code < 65 || code > 90) break
    column = column * 26 + code - 64
  }
  return { column: column - 1, row: Number(name.slice(at)) - 1 }
}

/** What a filter lets through. One by size or colour is known to be there, and not what it asks. */
export function filterOf(xml: string | null): Filter | null {
  const area = areaOf(attribute(/<autoFilter\b[^>]*>/.exec(xml ?? '')?.[0] ?? '', 'ref') ?? '')
  if (!xml || !area) return null
  const kept: Filter['kept'] = new Map()
  for (const item of itemsOf(xml, 'filterColumn')) {
    const at = Number(attribute(/^<filterColumn\b[^>]*>/.exec(item)?.[0] ?? '', 'colId') ?? 0)
    const list = /<filters\b[^>]*?(?:\/>|>[\s\S]*?<\/filters>)/.exec(item)?.[0]
    if (!list) {
      if (/<(?:customFilters|dynamicFilter|top10|colorFilter|iconFilter)\b/.test(item))
        kept.set(at, null)
      continue
    }
    if (list.includes('<dateGroupItem')) kept.set(at, null)
    else
      kept.set(
        at,
        new Set([
          ...[...list.matchAll(/<filter\b[^>]*>/g)].map(([tag]) => attribute(tag, 'val') ?? ''),
          ...(/^<filters\b[^>]*\sblank="(?:1|true)"/.test(list) ? [''] : []),
        ]),
      )
  }
  return { area, kept }
}

function readSheet(name: string, source: string, strings: string[]): WorkbookSheet {
  const xml = unprefixed(source)
  const dataAt = xml.indexOf('<sheetData')
  const dataEnd = xml.lastIndexOf('</sheetData>')
  const head = dataAt < 0 ? xml : xml.slice(0, dataAt)
  const data = dataAt < 0 || dataEnd < 0 ? '' : xml.slice(dataAt, dataEnd)
  const tail = dataEnd < 0 ? '' : xml.slice(dataEnd)

  const cells: WorkbookSheet['cells'] = new Map()
  const heights = new Map<number, number>()
  const dressedRows = new Map<number, number>()
  const shared = new Map<string, { column: number; formula: string; row: number }>()
  let rowCount = 0
  let columnCount = 0
  let row = -1
  for (const [, given = '', inside = ''] of data.matchAll(
    /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g,
  )) {
    const number = attribute(given, 'r')
    row = number ? Number(number) - 1 : row + 1
    const height = attribute(given, 'ht')
    const dress = Number(attribute(given, 's') ?? 0)
    if (dress) dressedRows.set(row, dress)
    if (/\shidden="(?:1|true)"/.test(given)) heights.set(row, 0)
    else if (height) heights.set(row, rowPixels(Number(height)))
    const line = new Map<number, SheetCell>()
    let column = -1
    for (const [, tag = '', body = ''] of inside.matchAll(
      /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g,
    )) {
      const place = attribute(tag, 'r')
      column = place ? placeOf(place).column : column + 1
      const type = attribute(tag, 't')
      const style = Number(attribute(tag, 's') ?? 0)
      const kept = /<v\b[^>]*?(?:\/>|>([\s\S]*?)<\/v>)/.exec(body)
      const raw = kept ? decoded(kept[1] ?? '') : null
      const cell: SheetCell = { style, value: null }
      if (type === 'inlineStr') cell.value = wordsOf(body)
      else if (raw !== null) {
        if (type === 's') cell.value = strings[Number(raw)] ?? ''
        else if (type === 'str' || type === 'd') cell.value = raw
        else if (type === 'b') cell.value = raw === '1'
        else if (type === 'e') {
          cell.value = raw
          cell.error = true
        } else cell.value = raw === '' ? null : Number(raw)
      }
      const formula = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(body)
      if (formula) {
        const group =
          attribute(formula[1] ?? '', 't') === 'shared' ? attribute(formula[1] ?? '', 'si') : null
        let words = decoded(formula[2] ?? '').replace(/_xlfn\.(?:_xlws\.)?/g, '')
        if (group !== null) {
          const first = shared.get(group)
          if (words) shared.set(group, { column, formula: words, row })
          else if (first)
            words = movedFormula(first.formula, row - first.row, column - first.column)
        }
        if (words) cell.formula = `=${words}`
        // A script that writes a formula leaves its figure out, or leaves it empty.
        if (words && (raw === null || (raw === '' && type !== 'str'))) cell.unknown = true
      }
      line.set(column, cell)
      if (cell.value !== null || cell.formula || style)
        columnCount = Math.max(columnCount, column + 1)
    }
    if (line.size) {
      cells.set(row, line)
      rowCount = Math.max(rowCount, row + 1)
    }
  }

  const merges = [...tail.matchAll(/<mergeCell\b[^>]*\sref="([^"]+)"/g)].flatMap(([, ref = '']) => {
    const [start = '', end = start] = ref.split(':')
    const [from, to] = [placeOf(start), placeOf(end)]
    if (![from.row, from.column, to.row, to.column].every((n) => Number.isInteger(n) && n >= 0)) {
      return []
    }
    columnCount = Math.max(columnCount, to.column + 1)
    rowCount = Math.max(rowCount, to.row + 1)
    return [{ bottom: to.row, left: from.column, right: to.column, top: from.row }]
  })

  const format = /<sheetFormatPr\b[^>]*>/.exec(head)?.[0] ?? ''
  const usual = attribute(format, 'defaultColWidth')
  const usualWidth = usual ? columnPixels(Number(usual)) : 74
  const columns = [...head.matchAll(/<col\b[^>]*>/g)].map(([tag]) => {
    const width = attribute(tag, 'width')
    return {
      max: Number(attribute(tag, 'max')),
      min: Number(attribute(tag, 'min')),
      style: Number(attribute(tag, 'style') ?? 0),
      width: /\shidden="(?:1|true)"/.test(tag)
        ? 0
        : width
          ? columnPixels(Number(width))
          : usualWidth,
    }
  })
  const pane = /<pane\b[^>]*>/.exec(head)?.[0] ?? ''
  const frozen = /state="frozen/.test(pane)
  return {
    cells,
    columnCount,
    drawings: [],
    filter: filterOf(sheetPart(xml, 'autoFilter')),
    hasLinesDressed: dressedRows.size > 0 || columns.some((one) => one.style > 0),
    styleAt: (row, column) =>
      dressedRows.get(row) ??
      columns.find((one) => column + 1 >= one.min && column + 1 <= one.max)?.style ??
      0,
    tabColor: null,
    frozen: {
      columns: frozen ? Number(attribute(pane, 'xSplit') ?? 0) : 0,
      rows: frozen ? Number(attribute(pane, 'ySplit') ?? 0) : 0,
    },
    gridlines: !/<sheetView\b[^>]*\sshowGridLines="(?:0|false)"/.test(head),
    heights,
    merges,
    name,
    rowCount,
    rowHeight: rowPixels(Number(attribute(format, 'defaultRowHeight') ?? 15) || 15),
    rules: [],
    tables: [],
    usualWidth,
    widthOf: (column) =>
      columns.find((one) => column + 1 >= one.min && column + 1 <= one.max)?.width ?? null,
  }
}

/** A cell as it would be typed: words that look like a number or a formula stay words. */
export const typed = (cell: SheetCell): string => {
  if (cell.formula) return cell.formula
  if (cell.value === null) return ''
  if (typeof cell.value === 'boolean') return cell.value ? 'TRUE' : 'FALSE'
  if (typeof cell.value === 'number') return String(cell.value)
  return /^[=']/.test(cell.value) || typeof literal(cell.value) !== 'string'
    ? `'${cell.value}`
    : cell.value
}

/** Whether a filter, of the sheet or of a table on it, may be hiding rows. */
export const isFiltered = (sheet: WorkbookSheet): boolean =>
  Boolean(sheet.filter?.kept.size) ||
  Boolean(sheet.extras?.tables.some((table) => table.filter?.kept.size))

/** Works out the formulas the file has no figure for: a script writes the formula and leaves the rest to Excel. */
export function workOut(sheets: WorkbookSheet[], names: Names): void {
  let count = 0
  let missing = false
  for (const sheet of sheets) {
    for (const line of sheet.cells.values()) {
      count += line.size
      for (const cell of line.values()) if (cell.unknown) missing = true
    }
  }
  if (!missing || count > MAX_WORKED_OUT_CELLS) return
  const computed = computeSheets(
    sheets.map((sheet) => ({
      hidden: { hasFilter: isFiltered(sheet), is: (row) => sheet.heights.get(row) === 0 },
      name: sheet.name,
      rows: Array.from({ length: sheet.rowCount }, (_, row) => {
        const out: string[] = []
        for (const [column, cell] of sheet.cells.get(row) ?? []) {
          while (out.length < column) out.push('')
          out[column] = cell.formula ? names(cell.formula) : typed(cell)
        }
        return out
      }),
    })),
  )
  sheets.forEach((sheet, index) => {
    for (const [row, line] of sheet.cells) {
      for (const [column, cell] of line) {
        const done = cell.unknown ? computed[index]?.[row]?.[column] : undefined
        if (!done) continue
        if ('value' in done) {
          cell.value = done.value
          cell.unknown = false
        } else if (!['#ERROR!', '#NAME?'].includes(done.error)) {
          cell.value = done.error
          cell.error = true
          cell.unknown = false
        }
      }
    }
  })
}

function tabColorOf(xml: string, colorOf: ColorReader): string | null {
  const tag = /<(?:\w+:)?tabColor\b[^>]*>/.exec(xml.slice(0, 4_000))?.[0]
  if (!tag) return null
  return colorOf(treeOf(tag.replace(/^<\w+:/, '<').replace(/\/?>$/, '/>')))
}

/** Opens a workbook, or says in a WorkbookError why it cannot be. */
export function readWorkbook(bytes: Uint8Array): Workbook {
  // An old .xls and a file with a password are the same kind of container, and not a zip.
  const container = isUnpacked(bytes) ? null : readCompoundFile(bytes)
  if (container?.has('EncryptedPackage')) throw new WorkbookLocked()
  const old = container?.get('Workbook') ?? container?.get('Book')
  if (old) {
    try {
      return readXls(old)
    } catch (error) {
      if (error instanceof WorkbookError || error instanceof WorkbookLocked) throw error
      throw new WorkbookError('This Excel file could not be opened. It may be damaged.')
    }
  }
  const zip = openPackage(bytes)
  const { book, pathOf, sheets: listed } = bookOf(zip)
  const stringsPath = pathOf('sharedStrings')
  const wordsPart = stringsPath ? zip.files[stringsPath] : undefined
  const strings = readOnce(wordsPart, () =>
    [
      ...unprefixed((stringsPath && zip.text(stringsPath)) || '').matchAll(
        /<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g,
      ),
    ].map(([, inside]) => wordsOf(inside ?? '')),
  )
  const styles = zip.parse(pathOf('styles'))
  const theme = zip.parse(pathOf('theme'))
  const colorOf = colorReader(theme)
  const accents = themeColors(theme)
  const looks = readRuleLooks(styles, colorOf)
  const tableStyles = readTableStyles(styles, theme)
  const sheets = listed.map(({ hidden, name, path }) => {
    const xml = zip.text(path) ?? ''
    // One with a figure still to be worked out is read again: what it counts from may have changed.
    const isDone = (one: WorkbookSheet) =>
      ![...one.cells.values()].some((line) => [...line.values()].some((cell) => cell.unknown))
    const sheet = {
      ...readOnce(zip.files[path], () => readSheet(name, xml, strings), isDone, wordsPart),
      name,
    }
    sheet.tabColor = tabColorOf(xml, colorOf)
    sheet.rules = readRules(unprefixed(xml), looks, colorOf)
    sheet.extras = readExtras(zip, path, xml)
    sheet.drawings = readDrawings(zip, path, accents)
    sheet.tables = readTables(zip, path, tableStyles)
    return { hidden, sheet }
  })
  // Worked out with the hidden sheets, which the others may count from; shown without them.
  const names = readNames(zip)
  workOut(
    sheets.map(({ sheet }) => sheet),
    names,
  )
  const shown = sheets.filter(({ hidden }) => !hidden).map(({ sheet }) => sheet)
  if (!shown.length) throw new WorkbookError('This workbook has no sheets to show.')
  // Counted among all the file's sheets, one that is only a chart too.
  const at = Number(child(child(book, 'bookViews'), 'workbookView')?.getAttribute('activeTab') ?? 0)
  const left = children(child(book, 'sheets'), 'sheet')[at]?.getAttribute('name')
  return {
    all: sheets.map(({ sheet }) => sheet),
    date1904: ['1', 'true'].includes(child(book, 'workbookPr')?.getAttribute('date1904') ?? ''),
    front: shown.find((one) => one.name === left)?.name,
    isOld: false,
    names,
    sheets: shown,
    styles: readStyles(styles, colorOf),
    undrawn: false,
  }
}

/** Files hold formats with bare words in them, ₦#,##0, which Excel itself shows well enough. */
function shownIn(format: number | string, value: number | string, date1904: boolean): string {
  try {
    return SSF.format(format, value, { date1904 })
  } catch (error) {
    if (typeof format === 'number') throw error
    return SSF.format(quotedFormat(format), value, { date1904 })
  }
}

/** A cell as Excel shows it: ₦1,200.00, 24%, 31 Jan 2026. */
export function cellText(book: Workbook, cell: SheetCell | undefined): string {
  if (!cell) return ''
  if (cell.unknown) return cell.formula ?? ''
  const { value } = cell
  if (value === null) return ''
  if (cell.error) return String(value)
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  const format = book.styles[cell.style]?.format ?? 0
  if (
    typeof value === 'string' &&
    (format === 0 || format === 'General' || format === '@' || format === 49)
  )
    return value
  try {
    return shownIn(format, value, book.date1904)
  } catch {
    return String(value)
  }
}

/** A figure as a format shows it: an axis of a chart takes its cells' own. */
export function shownAs(format: number | string, value: number, date1904: boolean): string {
  try {
    return shownIn(format, value, date1904)
  } catch {
    return String(value)
  }
}

/** The code a style shows its figures with: #,##0.00. */
export function formatOf(book: Workbook, style: number): string {
  const format = book.styles[style]?.format ?? 0
  return typeof format === 'number' ? (SSF.get_table()[format] ?? 'General') : format
}

/** What the bar above the sheet says a cell holds: its formula, or its value with nothing rounded off. */
export function cellSource(book: Workbook, cell: SheetCell | undefined): string {
  if (!cell) return ''
  if (cell.formula) return cell.formula
  if (typeof cell.value !== 'number') return cellText(book, { ...cell, style: -1 })
  const code = formatOf(book, cell.style)
  if (SSF.is_date(code)) {
    // Year first, so that the day and the month cannot be taken for each other when it is changed.
    const day = /[dy]/i.test(code.replace(/"[^"]*"|\\./g, ''))
    const time = cell.value % 1 !== 0
    const words = `${day ? 'yyyy-mm-dd' : ''}${day && time ? ' ' : ''}${time || !day ? 'hh:mm' : ''}`
    return SSF.format(words, cell.value, { date1904: book.date1904 })
  }
  return code.includes('%') ? `${Number((cell.value * 100).toPrecision(12))}%` : String(cell.value)
}

export { found } from './drawings'
export { choicesOf } from './extras'
export { FUNCTION_NAMES } from './functionNames'
export { quoted } from './refs'
export { type RuleResult, rulesOf } from './rules'
export { dressed, tableLooks } from './tableStyles'
export { columnName }

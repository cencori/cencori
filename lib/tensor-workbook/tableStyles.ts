// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/**
 * The look a table gives the cells in it: its heading, its total, its first and last columns and
 * its banded rows, in one of the sixty styles Excel comes with or one the file has of its own.
 * A cell's own colours lie over it. The figures of a pivot table are dressed the same way.
 */
import type { CellLine, CellStyle, Merge } from './workbook'
import { LINES, placeOf } from './workbook'
import {
  type ColorReader,
  child,
  children,
  colorReader,
  isOn,
  type Package,
  themeColors,
  tinted,
} from './xml'

export type TableLook = Partial<
  Pick<CellStyle, 'bold' | 'color' | 'fill' | 'italic' | 'strike' | 'underline'>
> & { border: CellStyle['border'] }

/** Lines about a part of a table, and between the cells inside it. */
type Edges = Partial<
  Record<'bottom' | 'horizontal' | 'left' | 'right' | 'top' | 'vertical', CellLine>
>
type PartLook = Omit<TableLook, 'border'> & {
  edges?: Edges /** Rows or columns to a band. */
  size?: number
}
type PartName =
  | 'firstColumn'
  | 'firstColumnStripe'
  | 'firstHeaderCell'
  | 'firstRowStripe'
  | 'firstTotalCell'
  | 'headerRow'
  | 'lastColumn'
  | 'lastHeaderCell'
  | 'lastTotalCell'
  | 'secondColumnStripe'
  | 'secondRowStripe'
  | 'totalRow'
  | 'wholeTable'
type TableStyle = Partial<Record<PartName, PartLook>>
export type TableStyles = (name: string) => TableStyle | null

export type SheetTable = {
  area: Merge
  /** The columns, counted from the table's first, whose heading has a button to filter by. */
  filters: number[]
  /** Rows of headings and of totals, 0 when there are none. */
  headings: number
  /** What the file calls it: null for a pivot table, which is not edited as a table. */
  name: string | null
  /** Rows of a pivot table that stand for a group. */
  strong?: Set<number>
  shows: { columns: boolean; first: boolean; last: boolean; rows: boolean }
  style: TableStyle | null
  totals: number
}

const thin = (color: string): CellLine => ({ color, style: 'solid', width: 1 })
const medium = (color: string): CellLine => ({ color, style: 'solid', width: 2 })
const thick = (color: string): CellLine => ({ color, style: 'solid', width: 3 })
const double = (color: string): CellLine => ({ color, style: 'double', width: 3 })
const around = (line: CellLine): Edges => ({ bottom: line, left: line, right: line, top: line })
const between = (line: CellLine): Edges => ({ horizontal: line, vertical: line })

/** The styles Excel comes with, which a file only names. Each family is seven: black, then the six accents. */
function usualStyle(name: string, theme: Map<string, string>): TableStyle | null {
  const [, family = '', number = ''] = /^TableStyle(Light|Medium|Dark)(\d{1,2})$/.exec(name) ?? []
  const at = Number(number) - 1
  if (!family || at < 0) return null
  const ink = (named: string, tint = 0) => tinted(theme.get(named) ?? '000000', tint)
  const [paper, black] = [ink('lt1'), ink('dk1')]
  const accent = at % 7
  /** The style's own colour, or for the plain one, black. */
  const own = accent ? `accent${accent}` : 'dk1'
  const main = ink(own)
  const pale = accent ? ink(own, 0.8) : ink('lt1', -0.15)
  const deeper = accent ? ink(own, 0.6) : ink('lt1', -0.35)
  const soft = accent ? ink(own, 0.4) : black
  const banded = (look: PartLook) => ({ firstColumnStripe: look, firstRowStripe: look })
  const ends = (look: PartLook) => ({ firstColumn: look, lastColumn: look })
  const strong = { bold: true }
  const inverse = { bold: true, color: paper, fill: main }
  switch (`${family}${Math.floor(at / 7)}`) {
    case 'Light0': {
      const color = accent ? ink(own, -0.25) : black
      return {
        ...banded({ fill: pale }),
        ...ends({ ...strong, color }),
        headerRow: { ...strong, color, edges: { bottom: thin(main) } },
        totalRow: { ...strong, color, edges: { top: thin(main) } },
        wholeTable: { color, edges: { bottom: thin(main), top: thin(main) } },
      }
    }
    case 'Light1':
      return {
        ...ends(strong),
        firstColumnStripe: { edges: { left: thin(main), right: thin(main) } },
        firstRowStripe: { edges: { bottom: thin(main), top: thin(main) } },
        headerRow: inverse,
        totalRow: { ...strong, edges: { top: double(main) } },
        wholeTable: { color: black, edges: around(thin(main)) },
      }
    case 'Light2':
      return {
        ...banded({ fill: pale }),
        ...ends(strong),
        headerRow: { ...strong, edges: { bottom: medium(main) } },
        totalRow: { ...strong, edges: { top: double(main) } },
        wholeTable: { color: black, edges: { ...around(thin(main)), ...between(thin(main)) } },
      }
    case 'Medium0':
      return {
        ...banded({ fill: pale }),
        ...ends(strong),
        headerRow: inverse,
        totalRow: { ...strong, edges: { top: double(main) } },
        wholeTable: {
          color: black,
          edges: { ...around(thin(soft)), horizontal: thin(soft) },
        },
      }
    case 'Medium1':
      return {
        ...banded({ fill: deeper }),
        ...ends(inverse),
        headerRow: { ...inverse, edges: { bottom: thick(paper) } },
        totalRow: { ...inverse, edges: { top: thick(paper) } },
        wholeTable: { color: black, edges: between(thin(paper)), fill: pale },
      }
    case 'Medium2': {
      const line = medium(black)
      return {
        ...banded({ fill: ink('lt1', -0.15) }),
        ...ends(inverse),
        headerRow: { ...inverse, edges: { bottom: line } },
        totalRow: { edges: { top: double(black) } },
        wholeTable: {
          color: black,
          edges: {
            ...(accent ? {} : { ...around(thin(black)), ...between(thin(black)) }),
            bottom: line,
            top: line,
          },
        },
      }
    }
    case 'Medium3':
      return {
        ...banded({ fill: deeper }),
        ...ends(strong),
        headerRow: strong,
        totalRow: { ...strong, edges: { top: medium(main) } },
        wholeTable: {
          color: black,
          edges: { ...around(thin(soft)), ...between(thin(soft)) },
          fill: pale,
        },
      }
    case 'Dark0': {
      const side = accent ? ink(own, -0.25) : ink('dk1', 0.25)
      const line = medium(paper)
      return {
        ...banded({ fill: side }),
        firstColumn: { ...strong, edges: { right: line }, fill: side },
        headerRow: { ...strong, edges: { bottom: line }, fill: black },
        lastColumn: { ...strong, edges: { left: line }, fill: side },
        totalRow: {
          ...strong,
          edges: { top: line },
          fill: accent ? ink(own, -0.5) : ink('dk1', 0.15),
        },
        wholeTable: { color: paper, fill: accent ? main : ink('dk1', 0.45) },
      }
    }
    case 'Dark1': {
      // The last four take their colours in pairs: the body in one accent, its heading in the next.
      const pair = at - 7
      if (pair > 3) return null
      const body = pair ? `accent${pair * 2 - 1}` : 'dk1'
      return {
        ...banded({ fill: pair ? ink(body, 0.6) : ink('lt1', -0.35) }),
        ...ends(strong),
        headerRow: { bold: true, color: paper, fill: pair ? ink(`accent${pair * 2}`) : black },
        totalRow: { ...strong, edges: { top: double(black) } },
        wholeTable: { color: black, fill: pair ? ink(body, 0.8) : ink('lt1', -0.15) },
      }
    }
    default:
      return null
  }
}

/** A pivot table's usual style, and its six sisters: a pale heading and total, ruled off. */
function pivotStyle(name: string, theme: Map<string, string>): TableStyle | null {
  const at = Number(/^PivotStyleLight(\d+)$/.exec(name)?.[1] ?? 0) - 15
  if (at < 0 || at > 6) return null
  const ink = (tint: number) =>
    at
      ? tinted(theme.get(`accent${at}`) ?? '000000', tint)
      : tinted(theme.get('lt1') ?? 'FFFFFF', tint > 0.5 ? -0.15 : -0.35)
  const line = thin(ink(0.4))
  return {
    firstRowStripe: { edges: { bottom: line, top: line } },
    headerRow: { bold: true, edges: { bottom: line }, fill: ink(0.8) },
    totalRow: { bold: true, edges: { top: line }, fill: ink(0.8) },
  }
}

/** The looks a style's parts point to, with their lines, which conditional rules have no use for. */
function readLooks(styles: Element | null, colorOf: ColorReader): PartLook[] {
  return children(child(styles, 'dxfs'), 'dxf').map((node) => {
    const [font, lines] = [child(node, 'font'), child(node, 'border')]
    const pattern = child(child(node, 'fill'), 'patternFill')
    const look: PartLook = {}
    const color = colorOf(child(font, 'color'))
    const fill =
      pattern?.getAttribute('patternType') === 'none'
        ? null
        : (colorOf(child(pattern, 'bgColor')) ?? colorOf(child(pattern, 'fgColor')))
    if (color) look.color = color
    if (fill) look.fill = fill
    for (const [name, tag] of [
      ['bold', 'b'],
      ['italic', 'i'],
      ['strike', 'strike'],
      ['underline', 'u'],
    ] as const) {
      const on = child(font, tag)
      if (on) look[name] = isOn(on)
    }
    const edges: Edges = {}
    for (const side of ['bottom', 'horizontal', 'left', 'right', 'top', 'vertical'] as const) {
      const line = child(lines, side)
      const kind = LINES[line?.getAttribute('style') ?? '']
      if (kind) edges[side] = { ...kind, color: colorOf(child(line, 'color')) }
    }
    if (Object.keys(edges).length) look.edges = edges
    return look
  })
}

/** Finds a style by its name: the file's own, else one Excel comes with. */
export function readTableStyles(styles: Element | null, theme: Element | null): TableStyles {
  const colors = themeColors(theme)
  const looks = readLooks(styles, colorReader(theme))
  const known = new Map<string, TableStyle | null>(
    children(child(styles, 'tableStyles'), 'tableStyle').map((node) => [
      node.getAttribute('name') ?? '',
      Object.fromEntries(
        children(node, 'tableStyleElement').map((part) => [
          part.getAttribute('type') ?? '',
          {
            ...looks[Number(part.getAttribute('dxfId') ?? -1)],
            size: Number(part.getAttribute('size') ?? 1) || 1,
          },
        ]),
      ) as TableStyle,
    ]),
  )
  return (name) => {
    const had = known.get(name)
    if (had !== undefined) return had
    const made = usualStyle(name, colors) ?? pivotStyle(name, colors)
    known.set(name, made)
    return made
  }
}

const isYes = (node: Element | null, name: string): boolean =>
  ['1', 'true'].includes(node?.getAttribute(name) ?? '')

function areaOf(ref: string): Merge | null {
  const [start = '', end = start] = ref.replaceAll('$', '').split(':')
  const [from, to] = [placeOf(start), placeOf(end)]
  return [from.row, from.column, to.row, to.column].every(
    (one) => Number.isInteger(one) && one >= 0,
  )
    ? { bottom: to.row, left: from.column, right: to.column, top: from.row }
    : null
}

/** The tables of a sheet, and its pivot tables. */
export function readTables(zip: Package, sheetPath: string, styles: TableStyles): SheetTable[] {
  return zip.linksOf(sheetPath).flatMap((link): SheetTable[] => {
    if (link.type === 'pivotTable') return readPivot(zip.parse(link.path), styles)
    const node = link.type === 'table' ? zip.parse(link.path) : null
    const area = areaOf(node?.getAttribute('ref') ?? '')
    if (!node || !area) return []
    const look = child(node, 'tableStyleInfo')
    const filter = child(node, 'autoFilter')
    const bare = new Set(
      children(filter, 'filterColumn')
        .filter((one) => isYes(one, 'hiddenButton'))
        .map((one) => Number(one.getAttribute('colId'))),
    )
    return [
      {
        area,
        filters: filter
          ? Array.from({ length: area.right - area.left + 1 }, (_, at) => at).filter(
              (at) => !bare.has(at),
            )
          : [],
        headings: Number(node.getAttribute('headerRowCount') ?? 1),
        name: node.getAttribute('displayName') ?? node.getAttribute('name') ?? '',
        shows: {
          columns: isYes(look, 'showColumnStripes'),
          first: isYes(look, 'showFirstColumn'),
          last: isYes(look, 'showLastColumn'),
          rows: isYes(look, 'showRowStripes'),
        },
        style: styles(look?.getAttribute('name') ?? ''),
        totals: Number(node.getAttribute('totalsRowCount') ?? 0),
      },
    ]
  })
}

function readPivot(node: Element | null, styles: TableStyles): SheetTable[] {
  const place = child(node, 'location')
  const area = areaOf(place?.getAttribute('ref') ?? '')
  const look = child(node, 'pivotTableStyleInfo')
  const style = styles(look?.getAttribute('name') ?? '')
  if (!node || !area || !style) return []
  const headings = Math.max(1, Number(place?.getAttribute('firstDataRow') ?? 1))
  const lines = children(child(node, 'rowItems'), 'i')
  const hasGroups = children(child(node, 'rowFields'), 'field').length > 1
  const strong = new Set(
    lines.flatMap((line, at) => {
      const kind = line.getAttribute('t') ?? 'data'
      const isHead = kind === 'data' && hasGroups && !line.getAttribute('r')
      return (isHead && children(line, 'x').length === 1) || (kind !== 'data' && kind !== 'blank')
        ? [area.top + headings + at]
        : []
    }),
  )
  return [
    {
      area,
      filters: [],
      headings,
      name: null,
      shows: { columns: false, first: false, last: false, rows: isYes(look, 'showRowStripes') },
      strong,
      style,
      totals: lines.at(-1)?.getAttribute('t') === 'grand' ? 1 : 0,
    },
  ]
}

/** Which part has its way where two disagree: the later one. */
const ORDER: PartName[] = [
  'wholeTable',
  'firstColumnStripe',
  'secondColumnStripe',
  'firstRowStripe',
  'secondRowStripe',
  'lastColumn',
  'firstColumn',
  'headerRow',
  'totalRow',
  'firstHeaderCell',
  'lastHeaderCell',
  'firstTotalCell',
  'lastTotalCell',
]
type Part = { area: Merge; look: PartLook; say: number }
type Line = { line: CellLine; say: number }

/** The parts of a table a cell is in, those that have their way over the others last. */
function partsAt(table: SheetTable, row: number, column: number): Part[] {
  const { area, headings, shows, style, totals } = table
  if (!style) return []
  const out: Part[] = []
  const add = (name: PartName, where: Merge) => {
    const look = style[name]
    if (look) out.push({ area: where, look, say: ORDER.indexOf(name) })
  }
  const [bodyTop, bodyBottom] = [area.top + headings, area.bottom - totals]
  const isBody = row >= bodyTop && row <= bodyBottom
  add('wholeTable', area)
  /** The band a row or column is in, of the two kinds that follow each other. */
  const band = (one: PartName, other: PartName, at: number) => {
    const [first, second] = [style[one]?.size ?? 1, style[other]?.size ?? 1]
    const step = at % (first + second)
    return step < first
      ? { from: at - step, name: one, size: first }
      : { from: at - step + first, name: other, size: second }
  }
  if (shows.columns && isBody) {
    const { from, name, size } = band('firstColumnStripe', 'secondColumnStripe', column - area.left)
    const left = area.left + from
    add(name, {
      bottom: bodyBottom,
      left,
      right: Math.min(area.right, left + size - 1),
      top: bodyTop,
    })
  }
  if (shows.rows && isBody) {
    const { from, name, size } = band('firstRowStripe', 'secondRowStripe', row - bodyTop)
    const top = bodyTop + from
    add(name, { ...area, bottom: Math.min(bodyBottom, top + size - 1), top })
  }
  const [isFirst, isLast] = [
    shows.first && column === area.left,
    shows.last && column === area.right,
  ]
  if (isLast) add('lastColumn', { ...area, left: area.right })
  if (isFirst) add('firstColumn', { ...area, right: area.left })
  if (row < bodyTop) {
    add('headerRow', { ...area, bottom: bodyTop - 1 })
    const cell = { bottom: row, left: column, right: column, top: row }
    if (isFirst) add('firstHeaderCell', cell)
    if (isLast) add('lastHeaderCell', cell)
  } else if (row > bodyBottom) {
    add('totalRow', { ...area, top: bodyBottom + 1 })
    const cell = { bottom: row, left: column, right: column, top: row }
    if (isFirst) add('firstTotalCell', cell)
    if (isLast) add('lastTotalCell', cell)
  }
  return out
}

type Side = 'bottom' | 'left' | 'right' | 'top'
const SIDES: readonly Side[] = ['bottom', 'left', 'right', 'top']

/** What the tables of a sheet make of each of its cells, or null outside them. */
export function tableLooks(
  tables: SheetTable[],
): (row: number, column: number) => TableLook | null {
  const dressed = tables.filter((table) => table.style)
  if (!dressed.length) return () => null
  /** A cell's lines, each with how much say the part it comes from has. */
  const linesAt = (parts: Part[], row: number, column: number) => {
    const out: Partial<Record<Side, Line>> = {}
    for (const { area, look, say } of parts) {
      const { edges } = look
      if (!edges) continue
      const at = {
        bottom: row === area.bottom ? edges.bottom : edges.horizontal,
        left: column === area.left ? edges.left : edges.vertical,
        right: column === area.right ? edges.right : edges.vertical,
        top: row === area.top ? edges.top : edges.horizontal,
      }
      for (const side of SIDES) {
        const line = at[side]
        if (line) out[side] = { line, say }
      }
    }
    return out
  }
  const kept = new Map<string, TableLook | null>()
  const lookAt = (row: number, column: number): TableLook | null => {
    const table = dressed.find(
      ({ area }) =>
        row >= area.top && row <= area.bottom && column >= area.left && column <= area.right,
    )
    if (!table) return null
    const parts = partsAt(table, row, column)
    const out: TableLook = { border: {} }
    for (const { look } of parts) {
      const { edges, size, ...rest } = look
      Object.assign(out, rest)
    }
    if (table.strong?.has(row)) out.bold = true
    const lines = linesAt(parts, row, column)
    // A line two cells share is drawn once, by the one above it or to its left.
    const below =
      row < table.area.bottom ? linesAt(partsAt(table, row + 1, column), row + 1, column) : {}
    const beside =
      column < table.area.right ? linesAt(partsAt(table, row, column + 1), row, column + 1) : {}
    const stronger = (one?: Line, other?: Line) =>
      one && other ? (other.say > one.say ? other : one) : (one ?? other)
    const bottom = stronger(lines.bottom, below.top)
    const right = stronger(lines.right, beside.left)
    if (bottom) out.border.bottom = bottom.line
    if (right) out.border.right = right.line
    if (row === table.area.top && lines.top) out.border.top = lines.top.line
    if (column === table.area.left && lines.left) out.border.left = lines.left.line
    return out
  }
  return (row, column) => {
    const key = `${row}:${column}`
    const had = kept.get(key)
    if (had !== undefined) return had
    const out = lookAt(row, column)
    kept.set(key, out)
    return out
  }
}

/** A cell as it looks in its table: its own colours and lines, and the table's where it has none. */
export function dressed(own: CellStyle, look: TableLook | null): CellStyle {
  if (!look) return own
  return {
    ...own,
    bold: own.bold || Boolean(look.bold),
    border: { ...look.border, ...own.border },
    color: own.color ?? look.color ?? null,
    fill: own.fill ?? look.fill ?? null,
    italic: own.italic || Boolean(look.italic),
    strike: own.strike || Boolean(look.strike),
    underline: own.underline || Boolean(look.underline),
  }
}

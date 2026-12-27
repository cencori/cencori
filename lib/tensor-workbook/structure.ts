// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/**
 * Puts in, takes out and moves whole rows, columns and sheets of a workbook, with all that points
 * at them following: formulas on every sheet, names, charts, tables, colours, filters and notes.
 */
import { columnName } from './calc'
import {
  type CellChanges,
  figureWritten,
  type Place,
  putCell,
  sheetWith,
  whatFollowsMove,
} from './edit'
import {
  areaOf,
  areasAfter,
  formulaAfter,
  formulaRenamed,
  LAST_COLUMN,
  LAST_ROW,
  refAfter,
  refOf,
  type Shift,
  spanAfter,
} from './refs'
import type { Workbook } from './workbook'
import { movedFormula, placeOf, readWorkbook } from './workbook'
import {
  EditError,
  escaped,
  itemsOf,
  LAID_OUT,
  type Parts,
  partsOf,
  recalculated,
  relsOf,
  sheetPart,
  withAttribute,
  withoutAttribute,
  withSheetPart,
} from './write'
import { attribute, bookOf, decoded, openPackage, type Package } from './xml'

type Done = { book: Workbook; bytes: Uint8Array }
const keyOf = (sheet: number, row: number, column: number) => `${sheet}:${row}:${column}`
const FORMULA = /<f\b[^>]*?(?:\/>|>[\s\S]*?<\/f>)/
const openOf = (item: string): string => /^<[^>]*>/.exec(item)?.[0] ?? ''

/** Writes a sheet's rows afresh, each cell and row as `cell` and `row` give it back; '' drops it. */
function eachCell(
  xml: string,
  cell: (cell: string, row: number, column: number) => string,
  row: (open: string, row: number, cells: string) => string = (open, _, cells) =>
    `${open}${cells}</row>`,
): string {
  const found = /<sheetData\b[^>]*?(?:\/>|>([\s\S]*?)<\/sheetData>)/.exec(xml)
  if (!found) throw new EditError(LAID_OUT)
  let at = -1
  const rows = (found[1] ?? '').replace(
    /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g,
    (_, given: string, inside = '') => {
      const number = attribute(given, 'r')
      at = number ? Number(number) - 1 : at + 1
      let column = -1
      const cells = inside.replace(
        /<c\b([^>]*?)(?:\/>|>[\s\S]*?<\/c>)/g,
        (all: string, tag: string) => {
          const name = attribute(tag, 'r')
          column = name ? placeOf(name).column : column + 1
          return cell(
            name ? all : all.replace(/^<c\b/, `<c r="${columnName(column)}${at + 1}"`),
            at,
            column,
          )
        },
      )
      return row(number ? `<row${given}>` : `<row r="${at + 1}"${given}>`, at, cells)
    },
  )
  return `${xml.slice(0, found.index)}<sheetData>${rows}</sheetData>${xml.slice(found.index + found[0].length)}`
}

/** A formula kept once for many cells, written out in each: they are about to stop being alike. */
function unshared(xml: string): string {
  if (!/\st="shared"/.test(xml)) return xml
  const first = new Map<string, { column: number; formula: string; row: number }>()
  return eachCell(xml, (cell, row, column) => {
    const item = FORMULA.exec(cell)?.[0]
    const tag = item ? openOf(item) : ''
    if (!item || attribute(tag, 't') !== 'shared') return cell
    const id = attribute(tag, 'si') ?? ''
    const words = decoded(/>([\s\S]+)<\/f>$/.exec(item)?.[1] ?? '')
    if (words) first.set(id, { column, formula: words, row })
    const from = first.get(id)
    if (!from) return cell
    const own = words || movedFormula(from.formula, row - from.row, column - from.column)
    return cell.replace(item, () => `<f>${escaped(own)}</f>`)
  })
}

/** Every formula kept outside the cells: of rules, dropdowns, small charts in cells. */
const FORMULAS_BESIDE =
  /(<(?:\w+:)?(?:formula|formula1|formula2|f|calculatedColumnFormula|totalsRowFormula)\b[^>/]*>)([^<]+)(<\/)/g
const beside = (xml: string, change: (formula: string) => string): string =>
  xml.replace(
    FORMULAS_BESIDE,
    (_, open: string, words: string, end: string) =>
      `${open}${escaped(change(decoded(words)))}${end}`,
  )
/** The same for a sheet, whose cells are left alone. */
function besideCells(xml: string, change: (formula: string) => string): string {
  const start = xml.indexOf('<sheetData')
  const end = xml.lastIndexOf('</sheetData>')
  if (start < 0 || end < start) return beside(xml, change)
  return `${beside(xml.slice(0, start), change)}${xml.slice(start, end)}${beside(xml.slice(end), change)}`
}
const isChart = (path: string) => /^xl\/(?:charts|chartEx|drawings)\/[^/]+\.xml$/i.test(path)

/** Goes over every formula of the workbook but the ones in cells. `home` is the sheet each is read on. */
function everyFormulaBeside(
  parts: Parts,
  zip: Package,
  change: (formula: string, home: string) => string,
): void {
  const { bookPath, sheets } = bookOf(zip)
  for (const sheet of sheets) {
    const had = parts.text(sheet.path)
    const next = besideCells(had, (formula) => change(formula, sheet.name))
    if (next !== had) parts.put(sheet.path, next)
    for (const link of zip.linksOf(sheet.path)) {
      if (link.type !== 'table') continue
      parts.put(
        link.path,
        beside(parts.text(link.path), (formula) => change(formula, sheet.name)),
      )
    }
  }
  for (const path of parts.list().filter(isChart)) {
    const had = parts.text(path)
    const next = beside(had, (formula) => change(formula, '')).replace(
      /(\stextlink=")([^"]+)"/g,
      (_, start: string, words: string) => `${start}${escaped(change(decoded(words), ''))}"`,
    )
    if (next !== had) parts.put(path, next)
  }
  const book = parts.text(bookPath)
  const names = [...(sheetNodes(book) ?? [])].map((tag) => attribute(tag, 'name') ?? '')
  parts.put(
    bookPath,
    book.replace(
      /(<definedName\b([^>]*)>)([\s\S]*?)(<\/definedName>)/g,
      (_, open: string, tag: string, words: string, end: string) =>
        `${open}${escaped(change(decoded(words), names[Number(attribute(tag, 'localSheetId') ?? -1)] ?? ''))}${end}`,
    ),
  )
}
const sheetNodes = (book: string): string[] =>
  itemsOf(/<sheets\b[^>]*>[\s\S]*?<\/sheets>/.exec(book)?.[0] ?? '', 'sheet')

/** Puts the figures that moved into a file whose cells have just been moved, and opens it. */
function settled(
  parts: Parts,
  before: Workbook,
  origin: (at: Place, after: Workbook) => Place | null,
  touched: ReadonlySet<string>,
): Done {
  const half = parts.bytes()
  const after = readWorkbook(half)
  const zip = openPackage(half)
  const { bookPath, sheets } = bookOf(zip)
  recalculated(parts, bookPath)
  const changes = new Map<number, CellChanges>()
  for (const { at, done } of whatFollowsMove(
    before,
    after,
    (at) => origin(at, after),
    touched,
  ).values())
    putCell(changes, at, figureWritten(at, done))
  for (const [index, cells] of changes) {
    const path = sheets[index]?.path
    if (path) parts.put(path, sheetWith(parts.text(path), cells))
  }
  const bytes = parts.bytes()
  return { book: readWorkbook(bytes), bytes }
}

// ---- Rows and columns -----------------------------------------------------------------------

/** Columns' own widths and looks, as runs of columns alike. */
export type Run = { max: number; min: number; tag: string }
export const runsOf = (xml: string): Run[] =>
  [...(sheetPart(xml, 'cols') ?? '').matchAll(/<col\b[^>]*>/g)].map(([tag]) => ({
    max: Number(attribute(tag, 'max')),
    min: Number(attribute(tag, 'min')),
    tag,
  }))
export const withRuns = (xml: string, runs: Run[]): string =>
  withSheetPart(
    xml,
    'cols',
    runs.length
      ? `<cols>${runs
          .filter((run) => run.min <= run.max)
          .sort((one, other) => one.min - other.min)
          .map(({ max, min, tag }) =>
            withAttribute(withAttribute(tag, 'min', String(min)), 'max', String(max)),
          )
          .join('')}</cols>`
      : '',
  )

/** A filter or table's area after the shift, with each column's filter still on its own column. */
function filterAfter(item: string, shift: Shift): string {
  const area = areaOf(attribute(openOf(item), 'ref') ?? '')
  const ref = refAfter(attribute(openOf(item), 'ref') ?? '', shift).ref
  if (!area || ref === '#REF!') return ''
  const left = areaOf(ref)?.left ?? 0
  return item
    .replace(/^<autoFilter\b[^>]*>/, (tag) => withAttribute(tag, 'ref', ref))
    .replace(/(<sortState\b[^>]*>)[\s\S]*?<\/sortState>|<sortState\b[^>]*\/>/, '')
    .replace(/<filterColumn\b[^>]*?(?:\/>|>[\s\S]*?<\/filterColumn>)/g, (column) => {
      if (shift.of === 'rows') return column
      const at = area.left + Number(attribute(openOf(column), 'colId') ?? 0)
      const next = spanAfter(at, at, shift)
      return next
        ? column.replace(/^<[^>]*>/, (tag) => withAttribute(tag, 'colId', String(next[0] - left)))
        : ''
    })
}

/** Table's columns after the shift, with the headings any new ones need. */
function tableAfter(
  xml: string,
  shift: Shift,
): { headings: { column: number; row: number; words: string }[]; xml: string } | null {
  const open = /<table\b[^>]*>/.exec(xml)?.[0] ?? ''
  const area = areaOf(attribute(open, 'ref') ?? '')
  if (!area) return { headings: [], xml }
  const { ref } = refAfter(attribute(open, 'ref') ?? '', shift)
  if (ref === '#REF!') return null
  const hasHeading = attribute(open, 'headerRowCount') !== '0'
  const [end, first] = [shift.at + shift.count, area.top]
  if (shift.of === 'rows' && shift.isGone) {
    if (hasHeading && first >= shift.at && first < end)
      throw new EditError('A table keeps its heading row. Delete the whole table to remove it.')
    const below = first + (hasHeading ? 1 : 0)
    if (shift.at <= below && end > area.bottom - Number(attribute(open, 'totalsRowCount') ?? 0))
      throw new EditError('A table needs at least one row under its headings.')
  }
  const headings: { column: number; row: number; words: string }[] = []
  let next = xml
    .replace(open, () => withAttribute(open, 'ref', ref))
    .replace(/<autoFilter\b[^>]*?(?:\/>|>[\s\S]*?<\/autoFilter>)/, (item) =>
      filterAfter(item, shift),
    )
  if (shift.of === 'columns' && shift.at <= area.right && end > area.left) {
    let columns = itemsOf(xml, 'tableColumn')
    if (shift.isGone)
      columns = columns.filter((_, at) => area.left + at < shift.at || area.left + at >= end)
    else if (shift.at > area.left) {
      const names = new Set(columns.map((one) => attribute(openOf(one), 'name')?.toLowerCase()))
      let id = Math.max(0, ...columns.map((one) => Number(attribute(openOf(one), 'id') ?? 0)))
      let number = 1
      const added = Array.from({ length: shift.count }, (_, at) => {
        while (names.has(`column${number}`)) number += 1
        const words = `Column${number}`
        names.add(words.toLowerCase())
        id += 1
        if (hasHeading) headings.push({ column: shift.at + at, row: area.top, words })
        return `<tableColumn id="${id}" name="${words}"/>`
      })
      columns.splice(shift.at - area.left, 0, ...added)
    }
    next = next.replace(
      /<tableColumns\b[^>]*>[\s\S]*?<\/tableColumns>/,
      () => `<tableColumns count="${columns.length}">${columns.join('')}</tableColumns>`,
    )
  }
  return { headings, xml: next }
}

/** Where a picture or chart is pinned, after the shift. */
function anchorsAfter(xml: string, shift: Shift): string {
  const name = shift.of === 'rows' ? 'row' : 'col'
  return xml.replace(
    /<(\w+:)?(twoCellAnchor|oneCellAnchor)\b([^>]*)>([\s\S]*?)<\/\1\2>/g,
    (all, prefix = '', kind: string, given: string, inside: string) => {
      if (attribute(given, 'editAs') === 'absolute') return all
      const places = new RegExp(`(<${prefix}${name}>)(\\d+)(</${prefix}${name}>)`, 'g')
      const [from = 0, to = from] = [...inside.matchAll(places)].map((one) => Number(one[2]))
      const span = spanAfter(from, to, shift)
      if (!span) return ''
      const next = attribute(given, 'editAs') === 'oneCell' ? [span[0], span[0] + to - from] : span
      let at = 0
      const moved = inside.replace(places, (_, open: string, was: string, end: string) => {
        at += 1
        return `${open}${at > 2 ? was : next[at - 1]}${end}`
      })
      return `<${prefix}${kind}${given}>${moved}</${prefix}${kind}>`
    },
  )
}

function notesAfter(xml: string, name: string, shift: Shift): string {
  return xml.replace(new RegExp(`<${name}\\b[^>]*?(?:/>|>[\\s\\S]*?</${name}>)`, 'g'), (item) => {
    const { ref } = refAfter(attribute(openOf(item), 'ref') ?? '', shift)
    return ref === '#REF!' ? '' : item.replace(/^<[^>]*>/, (tag) => withAttribute(tag, 'ref', ref))
  })
}

/** The boxes the notes of older files are drawn in, which name their cell in a way of their own. */
function noteBoxesAfter(xml: string, shift: Shift): string {
  const name = shift.of === 'rows' ? 'Row' : 'Column'
  return xml.replace(/<v:shape\b[\s\S]*?<\/v:shape>/g, (shape) => {
    const at = Number(new RegExp(`<x:${name}>(\\d+)</x:${name}>`).exec(shape)?.[1] ?? Number.NaN)
    if (Number.isNaN(at)) return shape
    const next = spanAfter(at, at, shift)
    if (!next) return ''
    const by = next[0] - at
    return shape
      .replace(new RegExp(`(<x:${name}>)\\d+`), (_, open: string) => `${open}${next[0]}`)
      .replace(/(<x:Anchor>)([^<]*)/, (_, open: string, list: string) => {
        const places = list.split(',').map(Number)
        for (const place of shift.of === 'rows' ? [2, 6] : [0, 4])
          places[place] = Math.max(0, (places[place] ?? 0) + by)
        return `${open}${places.join(', ')}`
      })
  })
}

/** Rows or columns put in before a place, or taken out from it. */
export function shiftWorkbook(
  bytes: Uint8Array,
  before: Workbook,
  sheetName: string,
  shift: Shift,
): Done {
  const zip = openPackage(bytes)
  const parts = partsOf(zip)
  const { sheets } = bookOf(zip)
  const home = sheets.findIndex((sheet) => sheet.name === sheetName)
  const sheet = before.all[home]
  const path = sheets[home]?.path
  if (!sheet || !path || sheets.length !== before.all.length) throw new EditError(LAID_OUT)
  const isRows = shift.of === 'rows'
  const word = isRows ? 'rows' : 'columns'
  if (/<sheetProtection\b[^>]*\ssheet="(?:1|true)"/.test(parts.text(path)))
    throw new EditError('This sheet is protected. Unprotect it in Excel to change it.')
  const most = isRows ? sheet.rowCount : sheet.columnCount
  if (!shift.isGone && most + shift.count > (isRows ? LAST_ROW : LAST_COLUMN))
    throw new EditError(`There is no room for more ${word} on this sheet.`)

  const touched = new Set<string>()
  sheets.forEach((one, index) => {
    const isHome = index === home
    const had = parts.text(one.path)
    if (!/<worksheet\b/.test(had)) return
    const open = unshared(had)
    let moved = eachCell(
      open,
      (cell, row, column) => {
        const at = isHome ? spanAfter(isRows ? row : column, isRows ? row : column, shift) : [0]
        if (!at) return ''
        const [nextRow, nextColumn] = !isHome
          ? [row, column]
          : isRows
            ? [at[0] ?? row, column]
            : [row, at[0] ?? column]
        let next = cell
        const item = FORMULA.exec(cell)?.[0]
        if (item) {
          const after = formulaAfter(
            decoded(/>([\s\S]+)<\/f>$/.exec(item)?.[1] ?? ''),
            one.name,
            sheetName,
            shift,
          )
          if (after.isResized) touched.add(keyOf(index, nextRow, nextColumn))
          let tag = openOf(item)
          const ref = attribute(tag, 'ref')
          if (isHome && ref) {
            const area = refAfter(ref, shift)
            if (area.isResized)
              throw new EditError(`These ${word} cross an array formula. Change them in Excel.`)
            tag = withAttribute(tag, 'ref', area.ref)
          }
          next = next.replace(item, () =>
            after.formula ? `${tag}${escaped(after.formula)}</f>` : tag,
          )
        }
        return isHome
          ? next.replace(/^<c\b[^>]*>/, (tag) =>
              withAttribute(tag, 'r', `${columnName(nextColumn)}${nextRow + 1}`),
            )
          : next
      },
      (tag, row, cells) => {
        if (!isHome) return `${tag}${cells}</row>`
        const at = isRows ? spanAfter(row, row, shift) : [row]
        return at
          ? `${withAttribute(withoutAttribute(tag, 'spans'), 'r', String((at[0] ?? row) + 1))}${cells}</row>`
          : ''
      },
    )
    if (moved !== open || open !== had || isHome) parts.put(one.path, moved)
    if (!isHome) return

    // What is new is dressed as what it was put after.
    const dressed: CellChanges = new Map()
    const tags = new Map<number, (tag: string) => string>()
    if (!shift.isGone && shift.at > 0) {
      const like = shift.at - 1
      if (isRows) {
        for (let row = shift.at; row < shift.at + shift.count; row += 1) {
          const line = new Map<number, (old: string) => string>()
          for (const [column, cell] of sheet.cells.get(like) ?? [])
            if (cell.style)
              line.set(column, () => `<c r="${columnName(column)}${row + 1}" s="${cell.style}"/>`)
          dressed.set(row, line)
        }
      } else {
        for (const [row, line] of sheet.cells) {
          const style = line.get(like)?.style
          if (!style) continue
          const own = new Map<number, (old: string) => string>()
          for (let column = shift.at; column < shift.at + shift.count; column += 1)
            own.set(column, () => `<c r="${columnName(column)}${row + 1}" s="${style}"/>`)
          dressed.set(row, own)
        }
      }
    }

    const areas = (name: string, attributeName: string, keepsOne = true) => {
      const part = sheetPart(moved, name)
      if (!part) return
      const item = name === 'mergeCells' ? 'mergeCell' : name.replace(/s$/, '')
      const all = itemsOf(part, item).flatMap((one) => {
        const list = areasAfter(attribute(openOf(one), attributeName) ?? '', shift)
        return list && (keepsOne || list.includes(':'))
          ? [one.replace(/^<[^>]*>/, (tag) => withAttribute(tag, attributeName, list))]
          : []
      })
      moved = withSheetPart(
        moved,
        name,
        all.length
          ? `${openOf(part).replace(/\scount="\d+"/, ` count="${all.length}"`)}${all.join('')}</${name}>`
          : '',
      )
    }
    areas('mergeCells', 'ref', false)
    areas('dataValidations', 'sqref')
    areas('hyperlinks', 'ref')
    areas('ignoredErrors', 'sqref')
    areas('protectedRanges', 'sqref')
    const filter = sheetPart(moved, 'autoFilter')
    if (filter) moved = withSheetPart(moved, 'autoFilter', filterAfter(filter, shift))
    if (sheetPart(moved, 'sortState')) moved = withSheetPart(moved, 'sortState', '')
    const tail = moved.lastIndexOf('</sheetData>')
    let [front, back] = [moved.slice(0, tail), moved.slice(tail)]
    back = back
      .replace(/<conditionalFormatting\b[^>]*?>[\s\S]*?<\/conditionalFormatting>/g, (item) => {
        const list = areasAfter(attribute(openOf(item), 'sqref') ?? '', shift)
        return list ? item.replace(/^<[^>]*>/, (tag) => withAttribute(tag, 'sqref', list)) : ''
      })
      // Newer settings, each of which says after itself which cells it is for.
      .replace(
        /<(x14:(?:conditionalFormatting|dataValidation|sparkline))\b[^>]*>[\s\S]*?<\/\1>/g,
        (item) => {
          let isGone = false
          const next = item.replace(/(<xm:sqref>)([^<]*)/, (_, open: string, list: string) => {
            const after = areasAfter(list, shift)
            isGone = !after
            return `${open}${after}`
          })
          return isGone ? '' : next
        },
      )
      .replace(/(<(row|col)Breaks\b[^>]*>)([\s\S]*?)(<\/\2Breaks>)/g, (all, _open, kind) =>
        (kind === 'row') === isRows
          ? all.replace(/<brk\b[^>]*>/g, (tag: string) => {
              const at = Number(attribute(tag, 'id') ?? 0)
              const next = spanAfter(at, at, shift)
              return next ? withAttribute(tag, 'id', String(next[0])) : ''
            })
          : all,
      )
    // Where the sheet was scrolled to is let go; what is frozen stays frozen.
    front = front
      .replace(/<selection\b[^>]*?(?:\/>|><\/selection>)/g, '')
      .replace(/<sheetView\b[^>]*>/g, (tag) => withoutAttribute(tag, 'topLeftCell'))
      .replace(/<pane\b[^>]*>/, (tag) => {
        const name = isRows ? 'ySplit' : 'xSplit'
        const split = Number(attribute(tag, name) ?? 0)
        if (!split || !/state="frozen/.test(tag)) return tag
        const next = spanAfter(0, split - 1, shift)
        const size = next && shift.at < split ? next[1] + 1 : split
        if (!next) return ''
        const other = Number(attribute(tag, isRows ? 'xSplit' : 'ySplit') ?? 0)
        const [rows, columns] = isRows ? [size, other] : [other, size]
        return withAttribute(
          withAttribute(tag, name, String(size)),
          'topLeftCell',
          `${columnName(columns)}${rows + 1}`,
        )
      })
    moved = `${front}${back}`
    if (!isRows) {
      const runs = runsOf(moved).flatMap((run): Run[] => {
        const next = spanAfter(run.min - 1, run.max - 1, shift)
        return next ? [{ ...run, max: Math.min(LAST_COLUMN, next[1]) + 1, min: next[0] + 1 }] : []
      })
      const like = shift.isGone ? undefined : runs.find((run) => run.max === shift.at)
      // New columns are as wide as the one before them, unless a run already takes them in.
      if (like) like.max += shift.count
      if (sheetPart(moved, 'cols')) moved = withRuns(moved, runs)
    }

    for (const link of zip.linksOf(one.path)) {
      if (!link.path || !parts.has(link.path)) continue
      if (link.type === 'table') {
        const next = tableAfter(parts.text(link.path), shift)
        if (next) {
          parts.put(link.path, next.xml)
          for (const { column, row, words } of next.headings) {
            const line = dressed.get(row) ?? new Map<number, (old: string) => string>()
            dressed.set(row, line)
            const style = sheet.cells.get(row)?.get(column - 1)?.style
            line.set(
              column,
              () =>
                `<c r="${columnName(column)}${row + 1}"${style ? ` s="${style}"` : ''} t="inlineStr"><is><t>${words}</t></is></c>`,
            )
          }
          continue
        }
        parts.drop(link.path)
        unlisted(parts, link.path)
        const rels = relsOf(one.path)
        parts.put(
          rels,
          parts.text(rels).replace(new RegExp(`<Relationship\\b[^>]*\\sId="${link.id}"[^>]*>`), ''),
        )
        const left = itemsOf(sheetPart(moved, 'tableParts') ?? '', 'tablePart').filter(
          (item) => !item.includes(`"${link.id}"`),
        )
        moved = withSheetPart(
          moved,
          'tableParts',
          left.length ? `<tableParts count="${left.length}">${left.join('')}</tableParts>` : '',
        )
      } else if (link.type === 'drawing') {
        parts.put(link.path, anchorsAfter(parts.text(link.path), shift))
      } else if (link.type === 'comments') {
        parts.put(link.path, notesAfter(parts.text(link.path), 'comment', shift))
      } else if (link.type === 'threadedComment') {
        parts.put(link.path, notesAfter(parts.text(link.path), 'threadedComment', shift))
      } else if (link.type === 'vmlDrawing') {
        parts.put(link.path, noteBoxesAfter(parts.text(link.path), shift))
      } else if (link.type === 'pivotTable') {
        const xml = parts.text(link.path)
        const tag = /<location\b[^>]*>/.exec(xml)?.[0] ?? ''
        const next = refAfter(attribute(tag, 'ref') ?? '', shift)
        if (next.isResized)
          throw new EditError(`These ${word} cross a pivot table. Change them in Excel.`)
        parts.put(
          link.path,
          xml.replace(tag, () => withAttribute(tag, 'ref', next.ref)),
        )
      }
    }
    parts.put(one.path, sheetWith(moved, dressed, new Map(), tags))
  })

  everyFormulaBeside(
    parts,
    zip,
    (formula, on) => formulaAfter(formula, on, sheetName, shift).formula,
  )
  for (const path of parts.list()) {
    if (!/pivotCacheDefinition\d*\.xml$/.test(path)) continue
    parts.put(
      path,
      parts.text(path).replace(/<worksheetSource\b[^>]*>/, (tag) => {
        const ref = attribute(tag, 'ref')
        if (!ref || attribute(tag, 'sheet') !== sheetName) return tag
        const next = refAfter(ref, shift).ref
        return next === '#REF!' ? tag : withAttribute(tag, 'ref', next)
      }),
    )
  }
  const back: Shift = { ...shift, isGone: !shift.isGone }
  return settled(
    parts,
    before,
    (at) => {
      if (at.sheet !== home) return at
      const was = spanAfter(isRows ? at.row : at.column, isRows ? at.row : at.column, back)
      if (!was) return null
      return isRows ? { ...at, row: was[0] } : { ...at, column: was[0] }
    },
    touched,
  )
}

// ---- Sheets ---------------------------------------------------------------------------------

export type SheetChange =
  | { as: 'add'; name: string }
  | { as: 'color'; color: string | null }
  | { as: 'copy'; name: string }
  | { as: 'delete' }
  | { as: 'hide' }
  | { as: 'move'; to: number }
  | { as: 'rename'; name: string }
  | { as: 'show' }

/** Why a sheet cannot have this name, or null when it can. */
export function wrongName(book: Workbook, name: string, own?: string): string | null {
  if (!name.trim()) return 'A sheet needs a name.'
  if (name.length > 31) return 'A sheet’s name can have 31 letters at most.'
  if (/[\\/?*[\]:]/.test(name) || /^'|'$/.test(name))
    return 'A sheet’s name cannot have any of \\ / ? * [ ] : in it.'
  const isTaken = book.all.some(
    (sheet) => sheet.name !== own && sheet.name.toLowerCase() === name.toLowerCase(),
  )
  return isTaken ? 'There is already a sheet with that name.' : null
}

function unlisted(parts: Parts, path: string): void {
  parts.put(
    '[Content_Types].xml',
    parts
      .text('[Content_Types].xml')
      .replace(/<Override\b[^>]*>/g, (tag) =>
        attribute(tag, 'PartName') === `/${path}` ? '' : tag,
      ),
  )
}
function listed(parts: Parts, path: string, type: string): void {
  parts.put(
    '[Content_Types].xml',
    parts
      .text('[Content_Types].xml')
      .replace('</Types>', `<Override PartName="/${path}" ContentType="${type}"/></Types>`),
  )
}
const SHEET_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml'
const RELATIONS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

/** A path like this one that no part has yet: sheet3.xml after sheet2.xml. */
export function newPath(parts: Parts, like: string): string {
  const [, start = like, end = ''] = /^(.*?)\d*(\.\w+)$/.exec(like) ?? []
  let at = 1
  while (parts.has(`${start}${at}${end}`)) at += 1
  return `${start}${at}${end}`
}

/** Points a part at another, and gives the id it now knows it by. */
export function linked(parts: Parts, from: string, type: string, to: string): string {
  const path = relsOf(from)
  const had = parts.has(path)
    ? parts.text(path)
    : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>'
  const ids = [...had.matchAll(/\sId="rId(\d+)"/g)].map(([, id]) => Number(id))
  const id = `rId${Math.max(0, ...ids) + 1}`
  const item = `<Relationship Id="${id}" Type="${RELATIONS}/${type}" Target="/${to}"/>`
  parts.put(
    path,
    had.includes('</Relationships>')
      ? had.replace('</Relationships>', `${item}</Relationships>`)
      : had.replace(/<Relationships\b([^>]*)\/>/, `<Relationships$1>${item}</Relationships>`),
  )
  return id
}
export { listed }

/** A part and all it points to, copied, so that no two sheets hold the same chart or table. */
function copied(parts: Parts, zip: Package, path: string, names: Set<string>): string {
  const to = newPath(parts, path)
  const raw = parts.raw(path)
  if (!raw) throw new EditError(LAID_OUT)
  parts.put(to, /\.(?:xml|vml)$/.test(path) ? parts.text(path) : raw)
  const type = [...parts.text('[Content_Types].xml').matchAll(/<Override\b[^>]*>/g)]
    .map(([tag]) => tag)
    .find((tag) => attribute(tag, 'PartName') === `/${path}`)
  if (type) listed(parts, to, attribute(type, 'ContentType') ?? '')
  if (/<table\b/.test(parts.text(to).slice(0, 2_000)) && /tables?\//.test(to)) {
    const xml = parts.text(to)
    const open = /<table\b[^>]*>/.exec(xml)?.[0] ?? ''
    const base = attribute(open, 'displayName') ?? 'Table'
    let at = 2
    while (names.has(`${base}_${at}`.toLowerCase())) at += 1
    names.add(`${base}_${at}`.toLowerCase())
    const id = Number(/(\d+)\.xml$/.exec(to)?.[1] ?? 1) + 1_000
    parts.put(
      to,
      xml
        .replace(open, () =>
          withAttribute(
            withAttribute(withAttribute(open, 'id', String(id)), 'name', `${base}_${at}`),
            'displayName',
            `${base}_${at}`,
          ),
        )
        .replaceAll(`${escaped(base)}[`, `${escaped(base)}_${at}[`),
    )
  }
  const rels = relsOf(path)
  if (!parts.has(rels)) return to
  let links = parts.text(rels)
  for (const link of zip.linksOf(path)) {
    const isShared = !link.path || ['image', 'pivotCacheDefinition', 'media'].includes(link.type)
    const target = isShared ? link.path : copied(parts, zip, link.path, names)
    if (!target) continue
    links = links.replace(new RegExp(`<Relationship\\b[^>]*\\sId="${link.id}"[^>]*>`), (tag) =>
      withAttribute(tag, 'Target', `/${target}`),
    )
  }
  parts.put(relsOf(to), links)
  return to
}

function chartsRenamed(parts: Parts, drawing: string, from: string, to: string): void {
  for (const [tag] of parts.text(relsOf(drawing)).matchAll(/<Relationship\b[^>]*>/g)) {
    const path = (attribute(tag, 'Target') ?? '').replace(/^\//, '')
    if (!isChart(path) || !parts.has(path)) continue
    parts.put(
      path,
      beside(parts.text(path), (formula) => formulaRenamed(formula, from, to)),
    )
  }
}

/** Adds, names, moves, copies, hides, colours or takes out a sheet. */
export function changeSheet(
  bytes: Uint8Array,
  before: Workbook,
  sheetName: string,
  change: SheetChange,
): Done {
  const zip = openPackage(bytes)
  const parts = partsOf(zip)
  const { bookPath, sheets } = bookOf(zip)
  const home = sheets.find((sheet) => sheet.name === sheetName)
  const book = parts.text(bookPath)
  let nodes = sheetNodes(book)
  const nameOf = (tag: string) => attribute(tag, 'name')
  const node = nodes.find((tag) => nameOf(tag) === sheetName)
  if (!home || !node || /<workbookProtection\b[^>]*\slockStructure="(?:1|true)"/.test(book))
    throw new EditError(home && node ? 'This workbook’s sheets are protected.' : LAID_OUT)
  if ('name' in change) {
    const wrong = wrongName(before, change.name, change.as === 'rename' ? sheetName : undefined)
    if (wrong) throw new EditError(wrong)
  }
  const old = nodes
  const shown = nodes.filter((tag) => !/\sstate="(?:hidden|veryHidden)"/.test(tag))
  if ((change.as === 'delete' || change.as === 'hide') && shown.length === 1 && shown[0] === node)
    throw new EditError('A workbook needs at least one sheet to show.')
  const touched = new Set<string>()
  const prefix = /\s(\w+):id="/.exec(node)?.[1] ?? 'r'
  const entry = (name: string, path: string) => {
    const id = Math.max(0, ...nodes.map((tag) => Number(attribute(tag, 'sheetId') ?? 0))) + 1
    return `<sheet name="${escaped(name)}" sheetId="${id}" ${prefix}:id="${linked(parts, bookPath, 'worksheet', path)}"/>`
  }

  if (change.as === 'rename') {
    nodes = nodes.map((tag) => (tag === node ? withAttribute(tag, 'name', change.name) : tag))
  } else if (change.as === 'hide' || change.as === 'show') {
    nodes = nodes.map((tag) =>
      tag !== node
        ? tag
        : change.as === 'hide'
          ? withAttribute(tag, 'state', 'hidden')
          : withoutAttribute(tag, 'state'),
    )
  } else if (change.as === 'move') {
    // Counted among the sheets that show, which are the ones that are seen to move.
    const others = nodes.filter((tag) => tag !== node)
    const place = shown.filter((tag) => tag !== node)[change.to]
    others.splice(place ? others.indexOf(place) : others.length, 0, node)
    nodes = others
  } else if (change.as === 'delete') {
    nodes = nodes.filter((tag) => tag !== node)
    parts.drop(home.path)
    parts.drop(relsOf(home.path))
    unlisted(parts, home.path)
    const rels = relsOf(bookPath)
    const id = attribute(node, `${prefix}:id`)
    parts.put(
      rels,
      parts.text(rels).replace(new RegExp(`<Relationship\\b[^>]*\\sId="${id}"[^>]*>`), ''),
    )
    // Its tables and notes go with it; pictures and charts too, when nothing else has them.
    const left = new Set<string>()
    const follow = (path: string) => {
      for (const link of zip.linksOf(path)) {
        if (!link.path || left.has(link.path)) continue
        left.add(link.path)
        follow(link.path)
      }
    }
    follow('')
    left.delete(home.path)
    const used = new Set<string>()
    const use = (path: string) => {
      for (const link of zip.linksOf(path)) {
        if (!link.path || link.path === home.path || used.has(link.path)) continue
        used.add(link.path)
        use(link.path)
      }
    }
    use('')
    for (const path of left) {
      if (used.has(path)) continue
      parts.drop(path)
      parts.drop(relsOf(path))
      unlisted(parts, path)
    }
  } else if (change.as === 'add') {
    const path = newPath(parts, 'xl/worksheets/sheet1.xml')
    parts.put(
      path,
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>',
    )
    listed(parts, path, SHEET_TYPE)
    nodes.splice(nodes.indexOf(node) + 1, 0, entry(change.name, path))
  } else if (change.as === 'copy') {
    const names = new Set(
      parts
        .list()
        .filter((path) => /tables?\/[^/]+\.xml$/.test(path))
        .map(
          (path) =>
            attribute(
              /<table\b[^>]*>/.exec(parts.text(path))?.[0] ?? '',
              'displayName',
            )?.toLowerCase() ?? '',
        ),
    )
    const path = copied(parts, zip, home.path, names)
    // Its charts draw its own cells, not those of the sheet it was copied from.
    for (const link of openPackage(parts.bytes()).linksOf(path))
      if (link.type === 'drawing') chartsRenamed(parts, link.path, sheetName, change.name)
    parts.put(
      path,
      parts
        .text(path)
        .replace(/<sheetView\b[^>]*>/g, (tag) => withoutAttribute(tag, 'tabSelected')),
    )
    nodes.splice(nodes.indexOf(node) + 1, 0, entry(change.name, path))
  } else {
    const xml = parts.text(home.path)
    const color = change.color
      ? `<tabColor rgb="FF${change.color.replace('#', '').toUpperCase()}"/>`
      : ''
    const part = sheetPart(xml, 'sheetPr') ?? '<sheetPr/>'
    const inside = part
      .replace(/^<sheetPr\b[^>]*>|<\/sheetPr>$/g, '')
      .replace(/<tabColor\b[^>]*>/, '')
    const tag = openOf(part).replace(/\/?>$/, '>')
    parts.put(home.path, withSheetPart(xml, 'sheetPr', `${tag}${color}${inside}</sheetPr>`))
  }

  // Names kept for one sheet alone say which by its place in the list.
  const placeAfter = (at: number) => {
    const was = old[at]
    if (was === undefined) return -1
    if (was === node && change.as === 'rename')
      return nodes.findIndex((tag) => nameOf(tag) === change.name)
    return nodes.findIndex((tag) => nameOf(tag) === nameOf(was))
  }
  let next = book
    .replace(
      /(<sheets\b[^>]*>)[\s\S]*?(<\/sheets>)/,
      (_, open: string, end: string) => `${open}${nodes.join('')}${end}`,
    )
    .replace(/<definedName\b([^>]*)>[\s\S]*?<\/definedName>/g, (all, tag: string) => {
      const at = attribute(tag, 'localSheetId')
      if (at === null) return all
      const to = placeAfter(Number(at))
      return to < 0
        ? ''
        : all.replace(/^<[^>]*>/, (open) => withAttribute(open, 'localSheetId', String(to)))
    })
    .replace(/<definedNames\b[^>]*>\s*<\/definedNames>/, '')
  const front = nodes.findIndex((tag) => !/\sstate="(?:hidden|veryHidden)"/.test(tag))
  next = next.replace(/<workbookView\b[^>]*>/, (tag) => {
    const to = placeAfter(Number(attribute(tag, 'activeTab') ?? 0))
    const isShown = to >= 0 && !/\sstate="(?:hidden|veryHidden)"/.test(nodes[to] ?? '')
    return withAttribute(
      withAttribute(tag, 'activeTab', String(isShown ? to : front)),
      'firstSheet',
      '0',
    )
  })
  parts.put(bookPath, next)

  if (change.as === 'rename' || change.as === 'delete') {
    const to = change.as === 'rename' ? change.name : null
    const renamed = (formula: string) => formulaRenamed(formula, sheetName, to)
    const after = openPackage(parts.bytes())
    for (const [index, sheet] of bookOf(after).sheets.entries()) {
      const xml = parts.text(sheet.path)
      if (!/<worksheet\b/.test(xml)) continue
      const next = eachCell(unshared(xml), (cell, row, column) => {
        const item = FORMULA.exec(cell)?.[0]
        const words = /^(<f\b[^>]*>)([\s\S]+)<\/f>$/.exec(item ?? '')
        if (!item || !words) return cell
        const formula = decoded(words[2] ?? '')
        const now = renamed(formula)
        if (now === formula) return cell
        if (to === null) touched.add(keyOf(index, row, column))
        return cell.replace(item, () => `${words[1]}${escaped(now)}</f>`)
      })
      parts.put(
        sheet.path,
        next.replace(/<hyperlink\b[^>]*>/g, (tag) => {
          const place = attribute(tag, 'location')
          return place && to ? withAttribute(tag, 'location', renamed(place)) : tag
        }),
      )
    }
    everyFormulaBeside(parts, after, renamed)
    if (to)
      for (const path of parts.list())
        if (/pivotCacheDefinition\d*\.xml$/.test(path))
          parts.put(
            path,
            parts
              .text(path)
              .replace(/<worksheetSource\b[^>]*>/, (tag) =>
                attribute(tag, 'sheet') === sheetName ? withAttribute(tag, 'sheet', to) : tag,
              ),
          )
  }
  const origins = new Map(before.all.map((sheet, index) => [sheet.name, index]))
  return settled(
    parts,
    before,
    (at, after) => {
      const name = after.all[at.sheet]?.name ?? ''
      const from =
        ('name' in change && change.as !== 'add' && name === change.name ? sheetName : name) ?? ''
      const sheet = origins.get(from)
      return sheet === undefined ? null : { ...at, sheet }
    },
    touched,
  )
}
export { refOf }

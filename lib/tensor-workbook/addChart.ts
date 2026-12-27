// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/** Makes a chart of a block of cells, and puts it on the sheet beside them. */

import SSF from './vendor/ssf'
import { chartXml } from './chartXml'
import type { ChartKind, Source } from './drawings'
import { type Area, quoted, refOf } from './refs'
import { linked, listed, newPath } from './structure'
import type { Workbook, WorkbookSheet } from './workbook'
import { cellText, formatOf } from './workbook'
import { EditError, type Parts, sheetPart, withSheetPart } from './write'
import type { Package } from './xml'

export type ChartChoice = Extract<
  ChartKind,
  'area' | 'bar' | 'column' | 'doughnut' | 'line' | 'pie' | 'scatter'
>
const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006'
const RELATIONS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const MOST_SERIES = 12

export function addChart(
  parts: Parts,
  zip: Package,
  path: string,
  book: Workbook,
  sheet: WorkbookSheet,
  area: Area,
  kind: ChartChoice,
  hasHeading: boolean,
  { stack, title }: { stack?: 'percent' | 'stacked'; title?: string } = {},
): void {
  const at = (row: number, column: number) => sheet.cells.get(row)?.get(column)
  const top = area.top + (hasHeading ? 1 : 0)
  const bottom = Math.min(area.bottom, sheet.rowCount - 1)
  const isFigures = (column: number) => {
    let count = 0
    for (let row = top; row <= bottom; row += 1) {
      const cell = at(row, column)
      if (!cell || cell.value === null) continue
      if (typeof cell.value !== 'number') return false
      count += 1
    }
    return count > 0
  }
  const isDates = (column: number) => SSF.is_date(formatOf(book, at(top, column)?.style ?? 0))
  const columns = Array.from({ length: area.right - area.left + 1 }, (_, on) => area.left + on)
  const first = area.left
  const isScatter = kind === 'scatter'
  const named =
    columns.length > 1 && (!isFigures(first) || isDates(first) || isScatter) ? first : null
  const figures = columns
    .filter((column) => column !== named && isFigures(column) && !isDates(column))
    .slice(0, kind === 'pie' || kind === 'doughnut' ? 1 : MOST_SERIES)
  if (!figures.length) throw new EditError('Choose cells with figures in them to make a chart.')
  const source = (column: number, from = top, to = bottom): Source => {
    const cells = Array.from({ length: to - from + 1 }, (_, on) => at(from + on, column))
    const place = refOf({ bottom: to, left: column, right: column, top: from }).replace(
      /([A-Z]+)(\d+)/g,
      '$$$1$$$2',
    )
    return {
      format: formatOf(book, cells[0]?.style ?? 0),
      kept: cells.map((cell) =>
        typeof cell?.value === 'number' && (column !== named || isScatter)
          ? cell.value
          : cellText(book, cell),
      ),
      ref: `${quoted(sheet.name)}!${place}`,
    } as Source
  }
  const nothing = { format: null, kept: [], ref: '' } as unknown as Source
  const headingOf = (column: number) => String(at(area.top, column)?.value ?? '')
  const chart = chartXml({
    categories: named === null ? nothing : source(named),
    kind,
    series: figures.map((column) => ({
      name: hasHeading ? source(column, area.top, area.top) : nothing,
      values: source(column),
    })),
    ...(stack ? { stack } : {}),
    title: title ?? (hasHeading && figures.length === 1 ? headingOf(figures[0] ?? first) : ''),
  })
  const chartPath = newPath(parts, 'xl/charts/chart1.xml')
  parts.put(chartPath, chart)
  listed(parts, chartPath, 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml')

  const known = zip.linksOf(path).find((link) => link.type === 'drawing')?.path
  const drawing = known ?? newPath(parts, 'xl/drawings/drawing1.xml')
  if (!known) {
    parts.put(
      drawing,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="${DRAWING}/spreadsheetDrawing" xmlns:a="${DRAWING}/main"></xdr:wsDr>`,
    )
    listed(parts, drawing, 'application/vnd.openxmlformats-officedocument.drawing+xml')
    const id = linked(parts, path, 'drawing', drawing)
    parts.put(
      path,
      withSheetPart(parts.text(path), 'drawing', `<drawing xmlns:r="${RELATIONS}" r:id="${id}"/>`),
    )
  }
  const id = linked(parts, drawing, 'chart', chartPath)
  const xml = parts.text(drawing)
  const number =
    Math.max(
      1,
      ...[...xml.matchAll(/<\w+:cNvPr\b[^>]*\sid="(\d+)"/g)].map(([, one]) => Number(one)),
    ) + 1
  // Beside the cells, and under any chart already there.
  const left = area.right + 2
  const past = sheet.drawings
    .filter((one) => (one.to?.column ?? one.from.column + 8) >= left)
    .reduce((most, one) => Math.max(most, (one.to?.row ?? one.from.row + 16) + 2), area.top)
  const place = (name: string, column: number, row: number) =>
    `<xdr:${name}><xdr:col>${column}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:${name}>`
  const anchor = `<xdr:twoCellAnchor xmlns:xdr="${DRAWING}/spreadsheetDrawing" xmlns:a="${DRAWING}/main">${place('from', left, past)}${place('to', left + 7, past + 16)}<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${number}" name="Chart ${number - 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="${DRAWING}/chart"><c:chart xmlns:c="${DRAWING}/chart" xmlns:r="${RELATIONS}" r:id="${id}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`
  const end = /<\/(?:\w+:)?wsDr>\s*$/.exec(xml)
  if (end) parts.put(drawing, `${xml.slice(0, end.index)}${anchor}${xml.slice(end.index)}`)
  else parts.put(drawing, xml.replace(/<((?:\w+:)?wsDr)\b([^>]*)\/>/, `<$1$2>${anchor}</$1>`))
  if (!sheetPart(parts.text(path), 'drawing')) throw new EditError('The chart could not be added.')
}

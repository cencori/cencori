// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/** The charts, pictures and boxes of words of an old .xls, written out as the parts of an .xlsx. */
import { escaped } from './write'
import type { ChartBook } from './xlsCharts'
import { chartXmlOf } from './xlsCharts'
import type { Entry } from './xlsRecords'
import type { Picture, Shape, SheetShapes, Spot } from './xlsShapes'

export type Files = Record<string, string | Uint8Array>
/** How wide each column is and how high each row, in Excel's own pixels. */
export type Sizes = { height: (row: number) => number; width: (column: number) => number }

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const DRAWING =
  'xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
const EMU = 9525
export const relsXml = (links: { id: string; outside?: boolean; to: string; type: string }[]) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${links
    .map(
      ({ id, outside, to, type }) =>
        `<Relationship Id="${id}" Type="${type.includes('://') ? type : `${R}/${type}`}" Target="${escaped(to)}"${outside ? ' TargetMode="External"' : ''}/>`,
    )
    .join('')}</Relationships>`

const SHAPES: Record<number, string> = {
  1: 'rect',
  2: 'roundRect',
  3: 'ellipse',
  4: 'diamond',
  5: 'triangle',
  6: 'rtTriangle',
  7: 'parallelogram',
  8: 'trapezoid',
  9: 'hexagon',
  10: 'octagon',
  11: 'plus',
  12: 'star5',
  13: 'rightArrow',
  15: 'homePlate',
  16: 'cube',
  20: 'line',
  22: 'can',
  23: 'donut',
  32: 'straightConnector1',
  33: 'bentConnector2',
  34: 'bentConnector3',
  55: 'chevron',
  56: 'pentagon',
  61: 'wedgeRectCallout',
  62: 'wedgeRoundRectCallout',
  63: 'wedgeEllipseCallout',
  66: 'leftArrow',
  67: 'downArrow',
  68: 'upArrow',
  69: 'leftRightArrow',
  70: 'upDownArrow',
  72: 'irregularSeal1',
  96: 'smileyFace',
  202: 'rect',
}
const LINES = new Set([20, 32, 33, 34])
const [CHART, NOTE] = [5, 25]
/** Things that are pressed or chosen from. A filter's own arrow (20) is one, and drawn as such. */
const isControl = ({ kind, object }: Shape): boolean =>
  kind === 201 && object?.kind !== 8 && object?.kind !== CHART

type Corner = { column: number; row: number; x: number; y: number }
/** Finds a distance in pixels among columns or rows. */
function placed(distance: number, size: (at: number) => number, last: number): [number, number] {
  let [at, left] = [0, Math.max(0, distance)]
  while (at < last && left >= size(at)) {
    left -= size(at)
    at += 1
  }
  return [at, Math.min(left, size(at))]
}
const reach = (until: number, share: number, size: (at: number) => number): number => {
  let sum = share * size(until)
  for (let at = 0; at < until; at += 1) sum += size(at)
  return sum
}

function cornersOf(shape: Shape, sizes: Sizes): [Corner, Corner] {
  const plain = (spot: Spot): Corner => ({
    column: spot.column,
    row: spot.row,
    x: spot.across * sizes.width(spot.column),
    y: spot.down * sizes.height(spot.row),
  })
  if (!shape.box) return [plain(shape.from), plain(shape.to)]
  const [left, right] = [shape.from, shape.to].map((one) =>
    reach(one.column, one.across, sizes.width),
  ) as [number, number]
  const [top, bottom] = [shape.from, shape.to].map((one) =>
    reach(one.row, one.down, sizes.height),
  ) as [number, number]
  const corner = (across: number, down: number): Corner => {
    const [column, x] = placed(left + across * (right - left), sizes.width, 255)
    const [row, y] = placed(top + down * (bottom - top), sizes.height, 65_535)
    return { column, row, x, y }
  }
  const { height, width, x, y } = shape.box
  return [corner(x, y), corner(x + width, y + height)]
}

const cornerXml = (tag: string, { column, row, x, y }: Corner) =>
  `<xdr:${tag}><xdr:col>${column}</xdr:col><xdr:colOff>${Math.round(x * EMU)}</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>${Math.round(y * EMU)}</xdr:rowOff></xdr:${tag}>`
const solid = (color: string | null) =>
  color
    ? `<a:solidFill><a:srgbClr val="${color.slice(1).toUpperCase()}"/></a:solidFill>`
    : '<a:noFill/>'

export type Made = {
  /** Something that lies on the sheet and could not be read. */
  isShort: boolean
  /** The words of its notes, by the object each one is. */
  notes: Map<number, string>
  /** Whether the sheet has anything drawn on it. */
  hasDrawing: boolean
}

/** Writes a sheet's drawing, and the charts and pictures on it, among the files of the workbook. */
export function putDrawing(
  files: Files,
  number: number,
  { charts, shapes }: SheetShapes,
  pictures: (Picture | null)[],
  book: ChartBook,
  sizes: Sizes,
): Made {
  const links: Parameters<typeof relsXml>[0] = []
  const notes = new Map<number, string>()
  const media = new Map<number, string>()
  const anchors: string[] = []
  const drawnCharts = new Set<number>()
  let isShort = false
  const link = (type: string, to: string): string => {
    const id = `rId${links.length + 1}`
    links.push({ id, to, type })
    return id
  }
  const chartId = (entries: Entry[] | undefined): string | null => {
    let xml: string | null = null
    try {
      xml = entries ? chartXmlOf(entries, book) : null
    } catch {
      // One that cannot be read leaves the rest of the sheet as it is.
    }
    if (!xml) return null
    const at = Object.keys(files).filter((path) => path.startsWith('xl/charts/')).length + 1
    files[`xl/charts/chart${at}.xml`] = xml
    return link('chart', `../charts/chart${at}.xml`)
  }
  shapes.forEach((shape, at) => {
    const { kind, object } = shape
    if (object?.kind === NOTE) {
      notes.set(object.id, shape.text)
      return
    }
    if (isControl(shape)) {
      if (object?.kind !== 20 && !shape.isHidden) isShort = true
      return
    }
    const [from, to] = cornersOf(shape, sizes)
    const isChart = object?.kind === CHART
    const usual = isChart ? 'Chart' : kind === 75 ? 'Picture' : LINES.has(kind) ? 'Line' : 'Shape'
    const about = `<xdr:cNvPr id="${at + 2}" name="${usual} ${at + 1}"${shape.label ? ` descr="${escaped(shape.label)}"` : ''}${shape.isHidden ? ' hidden="1"' : ''}/>`
    const turned = `${shape.turn ? ` rot="${Math.round(shape.turn * 60_000)}"` : ''}${shape.isTurned.across ? ' flipH="1"' : ''}${shape.isTurned.down ? ' flipV="1"' : ''}`
    const [left, top] = [
      reach(from.column, 0, sizes.width) + from.x,
      reach(from.row, 0, sizes.height) + from.y,
    ]
    const [width, height] = [
      reach(to.column, 0, sizes.width) + to.x - left,
      reach(to.row, 0, sizes.height) + to.y - top,
    ]
    const where = `<a:xfrm${turned}><a:off x="${Math.round(left * EMU)}" y="${Math.round(top * EMU)}"/><a:ext cx="${Math.max(0, Math.round(width * EMU))}" cy="${Math.max(0, Math.round(height * EMU))}"/></a:xfrm>`
    let inside: string
    if (isChart) {
      drawnCharts.add(object.id)
      const id = chartId(charts.get(object.id))
      if (!id) {
        isShort = true
        return
      }
      inside = `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr>${about}<xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${R}" r:id="${id}"/></a:graphicData></a:graphic></xdr:graphicFrame>`
    } else if (kind === 75 || object?.kind === 8) {
      const picture = pictures[shape.picture - 1]
      if (!picture) {
        isShort = true
        return
      }
      let id = media.get(shape.picture)
      if (!id) {
        const path = `image${shape.picture}.${picture.type}`
        files[`xl/media/${path}`] = picture.bytes
        id = link('image', `../media/${path}`)
        media.set(shape.picture, id)
      }
      inside = `<xdr:pic><xdr:nvPicPr>${about}<xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip xmlns:r="${R}" r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr>${where}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${shape.line ? `<a:ln w="9525">${solid(shape.line)}</a:ln>` : ''}</xdr:spPr></xdr:pic>`
    } else {
      const look = `<xdr:spPr>${where}<a:prstGeom prst="${SHAPES[kind] ?? 'rect'}"><a:avLst/></a:prstGeom>${LINES.has(kind) ? '' : solid(shape.fill)}<a:ln w="9525">${solid(shape.line)}</a:ln></xdr:spPr>`
      if (LINES.has(kind))
        inside = `<xdr:cxnSp macro=""><xdr:nvCxnSpPr>${about}<xdr:cNvCxnSpPr/></xdr:nvCxnSpPr>${look}</xdr:cxnSp>`
      else {
        const lines = shape.text
          .split('\n')
          .map((line) =>
            line
              ? `<a:p><a:r><a:rPr lang="en-US" sz="1000"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:rPr><a:t>${escaped(line)}</a:t></a:r></a:p>`
              : '<a:p><a:endParaRPr lang="en-US" sz="1000"/></a:p>',
          )
          .join('')
        inside = `<xdr:sp macro="" textlink=""><xdr:nvSpPr>${about}<xdr:cNvSpPr${kind === 202 ? ' txBox="1"' : ''}/></xdr:nvSpPr>${look}<xdr:txBody><a:bodyPr vertOverflow="clip" wrap="square"/><a:lstStyle/>${lines}</xdr:txBody></xdr:sp>`
      }
    }
    anchors.push(
      `<xdr:twoCellAnchor>${cornerXml('from', from)}${cornerXml('to', to)}${inside}<xdr:clientData/></xdr:twoCellAnchor>`,
    )
  })
  // One whose shape is missing has no place to be drawn at.
  for (const id of charts.keys()) if (!drawnCharts.has(id)) isShort = true
  if (anchors.length) {
    files[`xl/drawings/drawing${number}.xml`] =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr ${DRAWING}>${anchors.join('')}</xdr:wsDr>`
    if (links.length) files[`xl/drawings/_rels/drawing${number}.xml.rels`] = relsXml(links)
  }
  return { hasDrawing: anchors.length > 0, isShort, notes }
}

/** A sheet that is nothing but a chart, as one lying on an empty sheet. */
export const onlyChart = (entries: Entry[]): SheetShapes => {
  const spot = (column: number, row: number): Spot => ({ across: 0, column, down: 0, row })
  return {
    charts: new Map([[1, entries]]),
    shapes: [
      {
        box: null,
        fill: null,
        from: spot(0, 0),
        isHidden: false,
        isTurned: { across: false, down: false },
        kind: 201,
        label: '',
        line: null,
        object: { id: 1, kind: CHART },
        picture: 0,
        text: '',
        to: spot(14, 30),
        turn: 0,
      },
    ],
  }
}

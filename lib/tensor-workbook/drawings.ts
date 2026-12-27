// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/** What lies over a sheet's cells: its charts, pictures and boxes of words, read from the file. */

import { CHART_KINDS_EX, readChartEx } from './chartEx'
import type { Pin } from './place'
import type { Workbook, WorkbookSheet } from './workbook'
import { cellText, placeOf, shownAs } from './workbook'
import { child, children, type Package } from './xml'

export { type ChartWanted, chartXml } from './chartXml'

/** A corner: a cell, and how far into it in pixels. */
export type Corner = { column: number; row: number; x: number; y: number }
/** Where a chart finds its words or figures: in the sheets, or as they were when it was saved. */
export type Source = {
  /** The format its figures were kept with, for when the sheets no longer have them. */
  format?: string
  kept: (number | string | null)[]
  /** Categories in groups (a year over its months): the words above, nearest first. */
  outer?: (string | null)[][]
  ref: string | null
}
export type ChartKind =
  | 'area'
  | 'bar'
  | 'box'
  | 'bubble'
  | 'column'
  | 'doughnut'
  | 'funnel'
  | 'histogram'
  | 'line'
  | 'map'
  | 'pie'
  | 'radar'
  | 'scatter'
  | 'stock'
  | 'sunburst'
  | 'surface'
  | 'treemap'
  | 'waterfall'
/** A line as it is drawn: its colour, its width in pixels and its dashes. */
export type Stroke = { color: string; dash?: string; width: number }
export type Gradient = { angle: number; stops: { at: number; color: string }[] }
export type MarkerShape =
  | 'circle'
  | 'dash'
  | 'diamond'
  | 'dot'
  | 'plus'
  | 'square'
  | 'star'
  | 'triangle'
  | 'x'
export type Marker = { fill: string | null; line: string | null; shape: MarkerShape; size: number }
/** What is written on the marks themselves. */
export type Labels = {
  at: 'above' | 'base' | 'below' | 'center' | 'end' | 'left' | 'outside' | 'right' | null
  color?: string
  format: string | null
  hidden: Set<number>
  /** Words of its own for one mark. */
  own: Map<number, string>
  parts: ('category' | 'name' | 'share' | 'size' | 'value')[]
  separator: string
}
export type Trend = {
  back: number
  color: string
  dash?: string
  forward: number
  intercept: number | null
  kind: 'average' | 'exponential' | 'linear' | 'logarithmic' | 'polynomial' | 'power'
  name: string | null
  /** The power of a polynomial, or how many points a moving average takes. */
  order: number
  showsEquation: boolean
  showsFit: boolean
  width: number
}
export type ErrorBars = {
  amount: number
  color: string
  hasCaps: boolean
  isAcross: boolean
  kind: 'cust' | 'fixedVal' | 'percentage' | 'stdDev' | 'stdErr'
  minus: Source | null
  plus: Source | null
  sides: 'both' | 'minus' | 'plus'
}
export type ChartSeries = {
  categories: Source
  color: string
  name: Source
  /** Colours given to single slices or bars. */
  points: Map<number, string>
  values: Source
  /** The size of each bubble, or of each part of a treemap, or the second figure of a map. */
  sizes?: Source
  /** What a map colours its places by, where that is words and not figures. */
  words?: Source
  dash?: string
  errors?: ErrorBars[]
  /** How far slices stand out from the middle, in hundredths of the radius; -1 is all of them. */
  apart?: Map<number, number>
  gradient?: Gradient
  /** No fill at all: the unseen series under a floating bar. */
  isHollow?: boolean
  /** The line between the points; the group's own rule where this is not said. */
  hasLine?: boolean
  isSmooth?: boolean
  labels?: Labels
  marker?: Marker | null
  outline?: Stroke
  trends?: Trend[]
  /** The line's width in pixels. */
  width?: number
}
export type ChartGroup = {
  hasLine: boolean
  isSecond: boolean
  kind: ChartKind
  series: ChartSeries[]
  stack: 'percent' | 'stacked' | null
  /** The gap between the bars of two categories and how far those of one lie over each other, in hundredths of a bar. */
  gap?: number
  overlap?: number
  /** The hole of a doughnut in hundredths of it, and where its first slice starts in degrees. */
  hole?: number
  turn?: number
  bubbleScale?: number
  isWidthSized?: boolean
  /** A radar's rings filled in. */
  isFilled?: boolean
  /** Each bar or slice a colour of its own. */
  isVaried?: boolean
  /** A line from the highest to the lowest of the series, and a box from the first to the last. */
  highLow?: Stroke
  upDown?: { down: string; gap: number; line: string; up: string }
  drops?: Stroke
  /** The smallest slices drawn apart, as a bar or a pie of their own. */
  second?: {
    by: 'cust' | 'percent' | 'pos' | 'val'
    kind: 'bar' | 'pie'
    limit: number | null
    own: number[]
    size: number
  }
  /** What the newer kinds are told. */
  bins?: {
    count: number | null
    isLeftClosed: boolean
    over: number | null
    size: number | null
    under: number | null
  }
  isByCategory?: boolean
  hasShareLine?: boolean
  totals?: number[]
  hasConnectors?: boolean
  map?: {
    /** For the lowest figure, the middle and the highest, where they are said. */
    colors?: (string | null)[]
    /** How the world is laid flat: mercator, miller, albers or robinson. */
    flat?: string
    isNamed: boolean
    /** world, dataOnly, or what is fitted to the figures. */
    shows?: string
  }
  box?: {
    hasLine: boolean
    hasMean: boolean
    hasOutliers: boolean
    hasPoints: boolean
    isInclusive: boolean
  }
}
export type ChartAxis = {
  /** Where the other axis meets this one's figures, when it is not at nothing. */
  base: number | null
  format: string | null
  hasGrid: boolean
  hasMinorGrid: boolean
  isBetween: boolean | null
  isDate: boolean
  isDeleted: boolean
  isReversed: boolean
  /** Its labels stand at the far end of the other axis. */
  isFar: boolean
  isLabelled: boolean
  log: number | null
  major: number | null
  max: number | null
  min: number | null
  /** How the labels are turned, in degrees; null when that is left to the room there is. */
  turn: number | null
  title: Source | null
  /** Figures are shown in thousands, millions; and its name. */
  unit: number
  unitName: string | null
}
export type Chart = {
  accents: string[]
  /** Without them (an .xls, say) the chart is drawn with plain ones. */
  axes?: {
    across: ChartAxis | null
    across2: ChartAxis | null
    up: ChartAxis | null
    up2: ChartAxis | null
  }
  blanks?: 'gap' | 'span' | 'zero'
  fill?: string | null
  format: string | null
  groups: ChartGroup[]
  hasBorder?: boolean
  hasLegend: boolean
  /** Names left out of the legend, by place. */
  hiddenNames?: Set<number>
  ink?: string | null
  isTitleOver?: boolean
  /** Rows the reader has hidden or filtered out are left out of the chart. */
  skipsHidden?: boolean
  /** Where the names of the series stand; the right, unless the file says otherwise. */
  legendAt: 'bottom' | 'left' | 'right' | 'top'
  legendInCorner?: boolean
  plotFill?: string | null
  title: Source | null
  titleSize?: number
  titleIsBold?: boolean
}
export type Drawing = {
  from: Corner
  /** Where it is kept, for one that can be moved. */
  pin?: Pin
  size: { height: number; width: number } | null
  to: Corner | null
} & (
  | { chart: Chart; kind: 'chart' }
  | { kind: 'other'; label: string }
  | { kind: 'picture'; label: string; url: string }
  | { fill: string | null; kind: 'words'; text: string }
)
/** What a chart is read with: the theme's colours, and the workbook's names for cells. */
export type Reading = { names: Map<string, string>; theme: Map<string, string> }

/** Office measures drawings in units of which there are 9,525 to a pixel. */
export const pixels = (units: string | null | undefined): number => Number(units ?? 0) / 9525
const PICTURES: Record<string, string> = {
  bmp: 'image/bmp',
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  svg: 'image/svg+xml',
  webp: 'image/webp',
}

export const deep = (node: Element | null | undefined, name: string): Element | null =>
  [...(node?.getElementsByTagName('*') ?? [])].find((one) => one.localName === name) ?? null
export const everyDeep = (node: Element | null | undefined, name: string): Element[] =>
  [...(node?.getElementsByTagName('*') ?? [])].filter((one) => one.localName === name)
const linkIn = (node: Element | null, name: string): string | null =>
  [...(node?.attributes ?? [])].find((one) => one.localName === name && one.name.includes(':'))
    ?.value ?? null

function dataUrl(bytes: Uint8Array, type: string): string {
  let words = ''
  for (let at = 0; at < bytes.length; at += 8192) {
    words += String.fromCharCode(...bytes.subarray(at, at + 8192))
  }
  return `data:${type};base64,${btoa(words)}`
}

export function readDrawings(zip: Package, sheet: string, theme: Map<string, string>): Drawing[] {
  const parts = zip.linksOf(sheet).filter((link) => link.type === 'drawing')
  if (!parts.length) return []
  const names = new Map<string, string>()
  // Excel names the cells of its newer charts itself: _xlchart.v1.4.
  const bookPath = zip.linksOf('').find((link) => link.type === 'officeDocument')?.path
  for (const one of everyDeep(zip.parse(bookPath ?? 'xl/workbook.xml'), 'definedName'))
    names.set((one.getAttribute('name') ?? '').toLowerCase(), one.textContent ?? '')
  const reading = { names, theme }
  return parts.flatMap((link) => {
    const links = zip.linksOf(link.path)
    return children(zip.parse(link.path))
      .filter((one) => one.localName.endsWith('Anchor'))
      .flatMap((anchor, at) =>
        readAnchor(zip, anchor, links, reading).map((one) => {
          const id = one.kind === 'chart' ? linkIn(deep(anchor, 'chart'), 'id') : null
          const chart = links.find((part) => part.id === id)?.path
          return { ...one, pin: { at, path: link.path, ...(chart ? { chart } : {}) } }
        }),
      )
  })
}

function readAnchor(
  zip: Package,
  anchor: Element,
  links: ReturnType<Package['linksOf']>,
  reading: Reading,
): Drawing[] {
  const { theme } = reading
  // What only a newer Excel knows is kept beside something older ones can show in its place.
  const newer = child(child(anchor, 'AlternateContent'), 'Choice')
  const isNewer = newer && (deep(newer, 'chart') || child(newer, 'sp') || child(newer, 'pic'))
  const holder = isNewer ? newer : (child(child(anchor, 'AlternateContent'), 'Fallback') ?? anchor)
  const corner = (node: Element | null): Corner | null => {
    if (!node) return null
    const read = (name: string) => child(node, name)?.textContent
    return {
      column: Number(read('col') ?? 0),
      row: Number(read('row') ?? 0),
      x: pixels(read('colOff')),
      y: pixels(read('rowOff')),
    }
  }
  const place = child(anchor, 'pos')
  const from = corner(child(anchor, 'from')) ?? {
    column: 0,
    row: 0,
    x: pixels(place?.getAttribute('x')),
    y: pixels(place?.getAttribute('y')),
  }
  const reach = child(anchor, 'ext')
  const where = {
    from,
    size: reach
      ? { height: pixels(reach.getAttribute('cy')), width: pixels(reach.getAttribute('cx')) }
      : null,
    to: corner(child(anchor, 'to')),
  }
  if (!where.size && !where.to) return []
  const label =
    deep(holder, 'cNvPr')?.getAttribute('descr') ||
    deep(holder, 'cNvPr')?.getAttribute('name') ||
    ''
  if (deep(holder, 'cNvPr')?.getAttribute('hidden') === '1') return []
  const picture = child(holder, 'pic')
  if (picture) {
    const path = links.find((link) => link.id === linkIn(deep(picture, 'blip'), 'embed'))?.path
    const type = PICTURES[path?.split('.').pop()?.toLowerCase() ?? '']
    const bytes = path ? zip.files[path] : undefined
    return bytes && type
      ? [{ ...where, kind: 'picture', label, url: dataUrl(bytes, type) }]
      : [{ ...where, kind: 'other', label: label || 'Picture' }]
  }
  const id = linkIn(deep(child(holder, 'graphicFrame'), 'chart'), 'id')
  const chartPath = links.find((link) => link.id === id)?.path
  if (chartPath) {
    const root = zip.parse(chartPath)
    const chart = CHART_KINDS_EX.test(root?.namespaceURI ?? '')
      ? readChartEx(root, reading)
      : readChart(root, reading)
    return [
      chart
        ? { ...where, chart, kind: 'chart' }
        : { ...where, kind: 'other', label: label || 'Chart' },
    ]
  }
  const shape = child(holder, 'sp')
  if (shape) {
    const text = everyDeep(child(shape, 'txBody'), 'p')
      .map((line) =>
        everyDeep(line, 't')
          .map((one) => one.textContent)
          .join(''),
      )
      .join('\n')
    const fill = child(child(shape, 'spPr'), 'solidFill')
    return text.trim() || fill
      ? [{ ...where, fill: fill ? shapeColor(fill, theme) : null, kind: 'words', text }]
      : []
  }
  return child(holder, 'cxnSp') ? [] : [{ ...where, kind: 'other', label: label || 'Drawing' }]
}

const ALIASES: Record<string, string> = { bg1: 'lt1', bg2: 'lt2', tx1: 'dk1', tx2: 'dk2' }
const PLAIN_NAMES: Record<string, string> = {
  black: '000000',
  blue: '0000FF',
  gray: '808080',
  green: '008000',
  orange: 'FFA500',
  red: 'FF0000',
  white: 'FFFFFF',
  yellow: 'FFFF00',
}

/** One colour of a drawing, made lighter, darker or thinner as the file asks: theme blue at 60%. */
function colorOf(node: Element | undefined, theme: Map<string, string>): string | null {
  if (!node) return null
  const name = node.getAttribute('val') ?? ''
  const hex =
    node.localName === 'srgbClr'
      ? name
      : node.localName === 'schemeClr'
        ? theme.get(ALIASES[name] ?? name)
        : node.localName === 'sysClr'
          ? node.getAttribute('lastClr')
          : PLAIN_NAMES[name]
  if (!hex || !/^[0-9a-f]{6}$/i.test(hex)) return null
  let parts = [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
  let clear = 1
  for (const one of children(node)) {
    const by = Number(one.getAttribute('val') ?? 0) / 100_000
    const [high, low] = [Math.max(...parts), Math.min(...parts)]
    const light = (high + low) / 2
    // Lightness moved with the hue kept: the way from the middle grey keeps its share.
    const relit = (next: number) => {
      const room = 1 - Math.abs(2 * light - 1)
      const spread = room ? (1 - Math.abs(2 * next - 1)) / room : 0
      return parts.map((part) => next + (part - light) * spread)
    }
    if (one.localName === 'alpha') clear = by
    else if (one.localName === 'lumMod') parts = relit(Math.min(1, light * by))
    else if (one.localName === 'lumOff') parts = relit(Math.max(0, Math.min(1, light + by)))
    else if (one.localName === 'tint') parts = parts.map((part) => part * by + 1 - by)
    else if (one.localName === 'shade') parts = parts.map((part) => part * by)
    else if (one.localName === 'satMod')
      parts = parts.map((part) => Math.max(0, Math.min(1, light + (part - light) * by)))
  }
  const bytes = clear < 1 ? [...parts, clear] : parts
  // A colour the file gives as it is stays written as it was.
  return children(node).length
    ? `#${bytes
        .map((part) =>
          Math.round(Math.max(0, Math.min(1, part)) * 255)
            .toString(16)
            .padStart(2, '0'),
        )
        .join('')}`
    : `#${hex}`
}

export const shapeColor = (fill: Element | null, theme: Map<string, string>): string | null =>
  colorOf(children(fill).find((one) => one.localName.endsWith('Clr')) ?? undefined, theme)

/** The one colour that stands best for a shape's fill: its own, a pattern's, or a gradient's first. */
export function fillOf(look: Element | null, theme: Map<string, string>): string | null {
  const pattern = child(child(look, 'pattFill'), 'fgClr')
  return (
    shapeColor(child(look, 'solidFill'), theme) ??
    shapeColor(pattern, theme) ??
    gradientOf(look, theme)?.stops[0]?.color ??
    null
  )
}

function gradientOf(look: Element | null, theme: Map<string, string>): Gradient | undefined {
  const fill = child(look, 'gradFill')
  const stops = children(child(fill, 'gsLst')).flatMap((one) => {
    const color = shapeColor(one, theme)
    return color ? [{ at: Number(one.getAttribute('pos') ?? 0) / 100_000, color }] : []
  })
  return stops.length > 1
    ? {
        angle: Number(child(fill, 'lin')?.getAttribute('ang') ?? 0) / 60_000,
        stops: stops.sort((one, other) => one.at - other.at),
      }
    : undefined
}

const DASHES: Record<string, string> = {
  dash: '4 3',
  dashDot: '4 3 1 3',
  dot: '1 2',
  lgDash: '8 3',
  lgDashDot: '8 3 1 3',
  lgDashDotDot: '8 3 1 3 1 3',
  sysDash: '3 1',
  sysDashDot: '3 1 1 1',
  sysDashDotDot: '3 1 1 1 1 1',
  sysDot: '1 1',
}
const isBare = (look: Element | null): boolean => child(child(look, 'ln'), 'noFill') !== null
/** A shape's line, null when it has none or none is said. */
export function strokeOf(
  look: Element | null,
  theme: Map<string, string>,
  usual?: string,
): Stroke | null {
  const line = child(look, 'ln')
  if (child(line, 'noFill')) return null
  const color = fillOf(line, theme) ?? usual
  if (!color) return null
  const width = line?.getAttribute('w') ? Math.max(0.75, pixels(line.getAttribute('w'))) : 1
  // Dashes are as long as the line is thick, times these.
  const dash = DASHES[child(line, 'prstDash')?.getAttribute('val') ?? '']
    ?.split(' ')
    .map((one) => Number((Number(one) * width).toFixed(1)))
    .join(' ')
  return { color, width, ...(dash ? { dash } : {}) }
}

export const valueIn = (node: Element | null, name: string): string | null =>
  child(node, name)?.getAttribute('val') ?? null
export const numberIn = (node: Element | null, name: string): number | null => {
  const value = valueIn(node, name)
  return value && Number.isFinite(Number(value)) ? Number(value) : null
}
const saysYes = (node: Element | null, name: string): boolean => {
  const one = child(node, name)
  return one !== null && !['0', 'false'].includes(one.getAttribute('val') ?? '1')
}

/** Cells by the name the workbook gives them, else as they are written. */
export function refOf(text: string | null | undefined, names: Map<string, string>): string | null {
  const ref = text?.trim().replace(/^=/, '')
  if (!ref) return null
  return names.get(ref.replace(/^.*!/, '').toLowerCase()) ?? ref
}

function sourceOf(node: Element | null | undefined, reading: Reading): Source {
  const levels = everyDeep(node, 'lvl')
  const read = (from: Element | null | undefined): Source['kept'] => {
    const kept: Source['kept'] = []
    for (const point of everyDeep(from, 'pt')) {
      const value = child(point, 'v')?.textContent ?? null
      const holder = point.parentElement?.localName
      const isNumber = holder !== 'strCache' && holder !== 'strLit' && holder !== 'lvl'
      const at = Number(point.getAttribute('idx') ?? kept.length)
      kept[at] = value !== null && isNumber ? Number(value) : value
    }
    return Array.from(kept, (one) => one ?? null)
  }
  const kept = read(levels[0] ?? node)
  const plain = kept.length ? null : (child(node, 'v')?.textContent ?? null)
  const format = deep(node, 'formatCode')?.textContent
  return {
    kept: plain !== null ? [plain] : kept,
    ref: refOf(deep(node, 'f')?.textContent, reading.names),
    ...(format && format !== 'General' ? { format } : {}),
    ...(levels.length > 1
      ? { outer: levels.slice(1).map((one) => read(one).map((word) => word as string | null)) }
      : {}),
  }
}

const KINDS: Record<string, ChartKind> = {
  area3DChart: 'area',
  areaChart: 'area',
  bar3DChart: 'column',
  barChart: 'column',
  bubbleChart: 'bubble',
  doughnutChart: 'doughnut',
  line3DChart: 'line',
  lineChart: 'line',
  ofPieChart: 'pie',
  pie3DChart: 'pie',
  pieChart: 'pie',
  radarChart: 'radar',
  scatterChart: 'scatter',
  stockChart: 'stock',
  surface3DChart: 'surface',
  surfaceChart: 'surface',
}

const PLACES: Record<string, Labels['at']> = {
  b: 'below',
  ctr: 'center',
  inBase: 'base',
  inEnd: 'end',
  l: 'left',
  outEnd: 'outside',
  r: 'right',
  t: 'above',
}
const PARTS: [string, Labels['parts'][number]][] = [
  ['showSerName', 'name'],
  ['showCatName', 'category'],
  ['showVal', 'value'],
  ['showBubbleSize', 'size'],
  ['showPercent', 'share'],
]
const wordsIn = (node: Element | null): string =>
  everyDeep(node, 'p')
    .map((line) =>
      everyDeep(line, 't')
        .map((one) => one.textContent)
        .join(''),
    )
    .join('\n')

function labelsOf(node: Element | null, theme: Map<string, string>): Labels | undefined {
  if (!node || saysYes(node, 'delete')) return undefined
  const own = new Map<number, string>()
  const hidden = new Set<number>()
  // Labels given to single points count for all when nothing is said of the rest.
  const partsOf = (from: Element | null) =>
    PARTS.filter(([name]) => saysYes(from, name)).map(([, part]) => part)
  const parts = partsOf(node)
  for (const one of children(node, 'dLbl')) {
    const at = numberIn(one, 'idx') ?? 0
    const words = wordsIn(child(child(one, 'tx'), 'rich'))
    if (saysYes(one, 'delete')) hidden.add(at)
    else if (words) own.set(at, words)
  }
  if (!parts.length && !own.size) return undefined
  const code = child(node, 'numFmt')
  const color = fillOf(deep(child(node, 'txPr'), 'defRPr'), theme)
  return {
    at: PLACES[valueIn(node, 'dLblPos') ?? ''] ?? null,
    format:
      code && !['1', 'true'].includes(code.getAttribute('sourceLinked') ?? '')
        ? code.getAttribute('formatCode')
        : null,
    hidden,
    own,
    parts,
    separator: child(node, 'separator')?.textContent ?? ', ',
    ...(color ? { color } : {}),
  }
}

const TRENDS: Record<string, Trend['kind']> = {
  exp: 'exponential',
  linear: 'linear',
  log: 'logarithmic',
  movingAvg: 'average',
  poly: 'polynomial',
  power: 'power',
}
const SHAPES: Record<string, MarkerShape> = {
  circle: 'circle',
  dash: 'dash',
  diamond: 'diamond',
  dot: 'dot',
  plus: 'plus',
  square: 'square',
  star: 'star',
  triangle: 'triangle',
  x: 'x',
}

/** The colour of a series by its place: the theme's six, then the same six darker, then lighter. */
export function seriesColor(accents: string[], at: number): string {
  const base = accents[at % 6] ?? '#4472C4'
  const turn = Math.floor(at / 6) % 3
  if (!turn) return base
  return `#${[1, 3, 5]
    .map((from) => Number.parseInt(base.slice(from, from + 2), 16))
    .map((part) => Math.round(turn === 1 ? part * 0.6 : part + (255 - part) * 0.4))
    .map((part) => part.toString(16).padStart(2, '0'))
    .join('')}`
}
export const accentsOf = (theme: Map<string, string>): string[] =>
  [1, 2, 3, 4, 5, 6].map((at) => `#${theme.get(`accent${at}`)}`)

function readSeries(
  series: Element,
  group: Element,
  kind: ChartKind,
  count: number,
  accents: string[],
  reading: Reading,
): ChartSeries {
  const { theme } = reading
  const look = child(series, 'spPr')
  const isPaired = kind === 'scatter' || kind === 'bubble'
  const isLine = kind === 'line' || kind === 'radar' || kind === 'scatter' || kind === 'stock'
  const usual = seriesColor(accents, numberIn(series, 'idx') ?? count)
  const color =
    (isLine
      ? (fillOf(child(look, 'ln'), theme) ??
        fillOf(child(child(series, 'marker'), 'spPr'), theme) ??
        (group.localName === 'radarChart' ? fillOf(look, theme) : null))
      : fillOf(look, theme)) ?? usual
  const stroke = strokeOf(look, theme, color)
  const mark = child(series, 'marker')
  const symbol = valueIn(mark, 'symbol')
  const style = valueIn(group, 'scatterStyle')
  const isMarked =
    symbol !== null
      ? symbol !== 'none'
      : kind === 'line'
        ? mark !== null || saysYes(group, 'marker')
        : kind === 'scatter'
          ? !/^(?:line|smooth)$/i.test(style ?? '')
          : kind === 'radar'
            ? valueIn(group, 'radarStyle') === 'marker'
            : false
  const markLook = child(mark, 'spPr')
  const marker: Marker | null = isMarked
    ? {
        fill: child(markLook, 'noFill') ? null : (fillOf(markLook, theme) ?? color),
        line: isBare(markLook) ? null : fillOf(child(markLook, 'ln'), theme),
        shape: SHAPES[symbol ?? ''] ?? 'circle',
        size: Math.max(3, Math.min(40, ((numberIn(mark, 'size') ?? 5) * 4) / 3)),
      }
    : null
  const apart = new Map<number, number>()
  const all = numberIn(series, 'explosion')
  if (all) apart.set(-1, all)
  const points = new Map<number, string>()
  for (const point of children(series, 'dPt')) {
    const at = numberIn(point, 'idx') ?? 0
    const fill = fillOf(child(point, 'spPr'), theme)
    if (fill) points.set(at, fill)
    const out = numberIn(point, 'explosion')
    if (out !== null) apart.set(at, out)
  }
  const gradient = isLine ? undefined : gradientOf(look, theme)
  const labels =
    labelsOf(child(series, 'dLbls'), theme) ??
    (child(series, 'dLbls') ? undefined : labelsOf(child(group, 'dLbls'), theme))
  const trends = children(series, 'trendline').map((one): Trend => {
    const line = strokeOf(child(one, 'spPr'), theme, color)
    const trend = TRENDS[valueIn(one, 'trendlineType') ?? ''] ?? 'linear'
    return {
      back: numberIn(one, 'backward') ?? 0,
      color: line?.color ?? color,
      forward: numberIn(one, 'forward') ?? 0,
      intercept: numberIn(one, 'intercept'),
      kind: trend,
      name: child(one, 'name')?.textContent ?? null,
      order: numberIn(one, trend === 'average' ? 'period' : 'order') ?? 2,
      showsEquation: saysYes(one, 'dispEq'),
      showsFit: saysYes(one, 'dispRSqr'),
      width: line?.width ?? 1.5,
      ...(line?.dash ? { dash: line.dash } : {}),
    }
  })
  const errors = children(series, 'errBars').map(
    (one): ErrorBars => ({
      amount: numberIn(one, 'val') ?? 0,
      color: strokeOf(child(one, 'spPr'), theme)?.color ?? '#404040',
      hasCaps: !saysYes(one, 'noEndCap'),
      isAcross: valueIn(one, 'errDir') === 'x',
      kind: (valueIn(one, 'errValType') as ErrorBars['kind'] | null) ?? 'fixedVal',
      minus: child(one, 'minus') ? sourceOf(child(one, 'minus'), reading) : null,
      plus: child(one, 'plus') ? sourceOf(child(one, 'plus'), reading) : null,
      sides: (valueIn(one, 'errBarType') as ErrorBars['sides'] | null) ?? 'both',
    }),
  )
  return {
    categories: sourceOf(child(series, isPaired ? 'xVal' : 'cat'), reading),
    color,
    name: sourceOf(child(series, 'tx'), reading),
    points,
    values: sourceOf(child(series, isPaired ? 'yVal' : 'val'), reading),
    marker,
    ...(child(series, 'bubbleSize')
      ? { sizes: sourceOf(child(series, 'bubbleSize'), reading) }
      : {}),
    ...(apart.size ? { apart } : {}),
    ...(gradient ? { gradient } : {}),
    ...(!isLine && child(look, 'noFill') ? { isHollow: true } : {}),
    ...(isLine && (isBare(look) || (kind === 'stock' && !child(look, 'ln')))
      ? { hasLine: false }
      : isLine && child(look, 'ln')
        ? { hasLine: true }
        : {}),
    ...(isLine && child(look, 'ln')?.getAttribute('w') && stroke
      ? { width: Math.min(12, stroke.width) }
      : {}),
    ...(isLine && stroke?.dash ? { dash: stroke.dash } : {}),
    ...(!isLine && child(look, 'ln') && stroke ? { outline: stroke } : {}),
    ...(saysYes(series, 'smooth') ? { isSmooth: true } : {}),
    ...(labels ? { labels } : {}),
    ...(trends.length ? { trends } : {}),
    ...(errors.length ? { errors } : {}),
  }
}

const UNITS: Record<string, [number, string]> = {
  billions: [1e9, 'Billions'],
  hundredMillions: [1e8, 'x 100,000,000'],
  hundreds: [100, 'Hundreds'],
  hundredThousands: [1e5, 'x 100,000'],
  millions: [1e6, 'Millions'],
  tenMillions: [1e7, 'x 10,000,000'],
  tenThousands: [1e4, 'x 10,000'],
  thousands: [1000, 'Thousands'],
  trillions: [1e12, 'Trillions'],
}

function titleOf(heading: Element | null, reading: Reading): Source | null {
  const words = wordsIn(child(child(heading, 'tx'), 'rich'))
  if (words) return { kept: [words], ref: null }
  return heading && deep(heading, 'f') ? sourceOf(heading, reading) : null
}

/** An axis; `met` is the one it crosses, which says how far up this one starts. */
function readAxis(axis: Element, met: Element | undefined, reading: Reading): ChartAxis {
  const scale = child(axis, 'scaling')
  const isBackwards = (one: Element | null | undefined) =>
    valueIn(child(one, 'scaling'), 'orientation') === 'maxMin'
  const code = child(axis, 'numFmt')
  const units = child(axis, 'dispUnits')
  const [unit, unitName] = UNITS[valueIn(units, 'builtInUnit') ?? ''] ?? [
    numberIn(units, 'custUnit') ?? 1,
    null,
  ]
  const turned = deep(child(axis, 'txPr'), 'bodyPr')?.getAttribute('rot')
  const between = valueIn(axis, 'crossBetween') ?? valueIn(met ?? null, 'crossBetween')
  const labels = valueIn(axis, 'tickLblPos')
  return {
    base: met ? numberIn(met, 'crossesAt') : null,
    format:
      code && !['1', 'true'].includes(code.getAttribute('sourceLinked') ?? '')
        ? code.getAttribute('formatCode')
        : null,
    hasGrid:
      child(axis, 'majorGridlines') !== null &&
      !isBare(child(child(axis, 'majorGridlines'), 'spPr')),
    hasMinorGrid: child(axis, 'minorGridlines') !== null,
    isBetween: between === null ? null : between === 'between',
    isDate: axis.localName === 'dateAx',
    isDeleted: saysYes(axis, 'delete'),
    isFar: ((valueIn(axis, 'crosses') === 'max') !== isBackwards(met)) !== (labels === 'high'),
    isLabelled: labels !== 'none',
    isReversed: isBackwards(axis),
    log: numberIn(scale, 'logBase'),
    major: numberIn(axis, 'majorUnit'),
    max: numberIn(scale, 'max'),
    min: numberIn(scale, 'min'),
    title: titleOf(child(axis, 'title'), reading),
    turn: turned && Math.abs(Number(turned)) <= 5_400_000 ? Number(turned) / 60_000 : null,
    unit: unit || 1,
    unitName: child(units, 'dispUnitsLbl') ? unitName : null,
  }
}

/** A chart, or null when it is of a kind not drawn here. */
function readChart(root: Element | null, reading: Reading): Chart | null {
  const { theme } = reading
  const chart = child(root, 'chart')
  const plot = child(chart, 'plotArea')
  const accents = accentsOf(theme)
  const axes = new Map(
    children(plot)
      .filter((one) => /^(?:cat|date|ser|val)Ax$/.test(one.localName))
      .map((one) => [valueIn(one, 'axId') ?? '', one]),
  )
  const axesOf = (node: Element) => {
    const mine = children(node, 'axId').flatMap(
      (one) => axes.get(one.getAttribute('val') ?? '') ?? [],
    )
    const values = mine.filter((one) => one.localName === 'valAx')
    const isPaired = /^(?:scatter|bubble)Chart$/.test(node.localName)
    // Of a scatter's two, the one along the bottom is named first, when it does not say.
    const across = isPaired
      ? (values.find((one) => /^[bt]$/.test(valueIn(one, 'axPos') ?? '')) ?? values[0])
      : mine.find((one) => /^(?:cat|date)Ax$/.test(one.localName))
    return { across, up: values.find((one) => one !== across) }
  }
  const groups: ChartGroup[] = []
  let first: ReturnType<typeof axesOf> | null = null
  let other: ReturnType<typeof axesOf> | null = null
  let count = 0
  for (const node of children(plot)) {
    if (!node.localName.endsWith('Chart')) continue
    const known = KINDS[node.localName]
    if (!known) return null
    const kind = known === 'column' && valueIn(node, 'barDir') === 'bar' ? 'bar' : known
    const grouping = valueIn(node, 'grouping')
    const mine = axesOf(node)
    first ??= mine
    const isSecond = Boolean(mine.up && first.up && mine.up !== first.up)
    if (isSecond) other ??= mine
    const line = (name: string) => {
      const one = child(node, name)
      return one ? (strokeOf(child(one, 'spPr'), theme, '#404040') ?? undefined) : undefined
    }
    const [highLow, drops] = [line('hiLowLines'), line('dropLines')]
    const boxes = child(node, 'upDownBars')
    const lookOf = (name: string) => child(child(boxes, name), 'spPr')
    const split = valueIn(node, 'splitType')
    const group: ChartGroup = {
      hasLine: kind !== 'scatter' || /line|smooth/i.test(valueIn(node, 'scatterStyle') ?? ''),
      isSecond,
      kind,
      series: children(node, 'ser').map((series) => {
        count += 1
        return readSeries(series, node, kind, count - 1, accents, reading)
      }),
      stack: grouping === 'stacked' ? 'stacked' : grouping === 'percentStacked' ? 'percent' : null,
      isVaried: saysYes(node, 'varyColors'),
      ...(highLow ? { highLow } : {}),
      ...(drops ? { drops } : {}),
      ...(boxes
        ? {
            upDown: {
              down: fillOf(lookOf('downBars'), theme) ?? '#404040',
              gap: numberIn(boxes, 'gapWidth') ?? 150,
              line: strokeOf(lookOf('upBars'), theme, '#404040')?.color ?? '#404040',
              up: fillOf(lookOf('upBars'), theme) ?? '#FFFFFF',
            },
          }
        : {}),
      ...(kind === 'radar' && valueIn(node, 'radarStyle') === 'filled' ? { isFilled: true } : {}),
      ...(node.localName === 'ofPieChart'
        ? {
            second: {
              by: split === 'percent' || split === 'val' || split === 'cust' ? split : 'pos',
              kind: valueIn(node, 'ofPieType') === 'bar' ? 'bar' : 'pie',
              limit: numberIn(node, 'splitPos'),
              own: children(child(node, 'custSplit')).map((one) => Number(one.getAttribute('val'))),
              size: numberIn(node, 'secondPieSize') ?? 75,
            },
          }
        : {}),
      ...(valueIn(node, 'sizeRepresents') === 'w' ? { isWidthSized: true } : {}),
    }
    const [gap, overlap, hole, turn, scale] = [
      numberIn(node, 'gapWidth'),
      numberIn(node, 'overlap'),
      numberIn(node, 'holeSize'),
      numberIn(node, 'firstSliceAng'),
      numberIn(node, 'bubbleScale'),
    ]
    if (gap !== null) group.gap = gap
    if (overlap !== null) group.overlap = overlap
    if (hole !== null) group.hole = hole
    if (turn !== null) group.turn = turn
    if (scale !== null) group.bubbleScale = scale
    groups.push(group)
  }
  if (!groups.some((group) => group.series.length)) return null
  const heading = child(chart, 'title')
  const only = groups.length === 1 && groups[0]?.series.length === 1 ? groups[0].series[0] : null
  const isUntitled = saysYes(chart, 'autoTitleDeleted')
  const title = titleOf(heading, reading) ?? (heading || !isUntitled ? (only?.name ?? null) : null)
  const read = (axis: Element | undefined, met: Element | undefined) =>
    axis ? readAxis(axis, met, reading) : null
  const legend = child(chart, 'legend')
  const side = valueIn(legend, 'legendPos')
  const look = child(root, 'spPr')
  const blanks = valueIn(chart, 'dispBlanksAs')
  const up = read(first?.up, first?.across)
  const letters = deep(child(heading, 'tx'), 'rPr') ?? deep(heading, 'defRPr')
  const size = Number(letters?.getAttribute('sz') ?? deep(heading, 'defRPr')?.getAttribute('sz'))
  return {
    accents,
    axes: {
      across: read(first?.across, first?.up),
      across2: read(other?.across, other?.up),
      up,
      up2: read(other?.up, other?.across),
    },
    blanks: blanks === 'zero' || blanks === 'span' ? blanks : 'gap',
    fill: child(look, 'noFill') ? null : fillOf(look, theme),
    format: up?.format ?? null,
    groups,
    hasBorder: !isBare(look),
    hasLegend: legend !== null,
    hiddenNames: new Set(
      children(legend, 'legendEntry')
        .filter((one) => saysYes(one, 'delete'))
        .map((one) => numberIn(one, 'idx') ?? 0),
    ),
    ink: fillOf(deep(child(root, 'txPr'), 'defRPr'), theme),
    isTitleOver: saysYes(heading, 'overlay'),
    legendAt: side === 'b' ? 'bottom' : side === 't' ? 'top' : side === 'l' ? 'left' : 'right',
    legendInCorner: side === 'tr',
    plotFill: child(child(plot, 'spPr'), 'noFill') ? null : fillOf(child(plot, 'spPr'), theme),
    skipsHidden: valueIn(chart, 'plotVisOnly') !== '0',
    title,
    titleIsBold: ['1', 'true'].includes(letters?.getAttribute('b') ?? ''),
    ...(size ? { titleSize: Math.max(11, Math.min(32, size / 75)) } : {}),
  }
}

export type Found = { format: number | string; text: string; value: number | null }
type Block = { bottom: number; left: number; right: number; sheet: WorkbookSheet; top: number }

/** The cells a source names, null when they are in another file or no longer there. */
function blocksOf(book: Workbook, ref: string | null): Block[] {
  // [2]Sheet1!A1 is in a file of its own: the sheet here of the same name is not it.
  if (!ref || ref.includes('[')) return []
  return [
    ...ref.matchAll(
      /(?:'((?:[^']|'')+)'|([^\s'!,()]+))!\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?/gi,
    ),
  ].flatMap(([, quoted, plain, left = 'A', top, right = left, bottom = top]) => {
    const name = (quoted?.replaceAll("''", "'") ?? plain ?? '').toLowerCase()
    const sheet = book.all.find((one) => one.name.toLowerCase() === name)
    if (!sheet) return []
    const [from, to] = [placeOf(`${left}${top}`), placeOf(`${right}${bottom}`)]
    return [{ bottom: to.row, left: from.column, right: to.column, sheet, top: from.row }]
  })
}

function readBlock(book: Workbook, block: Block, skipsHidden: boolean): Found[][] {
  const out: Found[][] = []
  const { sheet } = block
  for (let row = block.top; row <= Math.min(block.bottom, sheet.rowCount - 1); row += 1) {
    if (skipsHidden && sheet.heights.get(row) === 0) continue
    const line: Found[] = []
    for (let column = block.left; column <= block.right; column += 1) {
      if (skipsHidden && sheet.widthOf(column) === 0) continue
      const cell = sheet.cells.get(row)?.get(column)
      line.push({
        format: book.styles[cell?.style ?? 0]?.format ?? 0,
        text: cellText(book, cell),
        value: typeof cell?.value === 'number' && !cell.unknown ? cell.value : null,
      })
    }
    out.push(line)
  }
  return out
}

/** The words and figures a chart points to, as the sheets have them now. */
export function found(book: Workbook, source: Source, skipsHidden = false): Found[] {
  const blocks = blocksOf(book, source.ref)
  const out = blocks.flatMap((block) => readBlock(book, block, skipsHidden).flat())
  // All of its rows filtered away is nothing to draw, and not what was there when it was saved.
  if (out.length || blocks.length) return out
  return source.kept.map((one) => ({
    format: source.format ?? 0,
    text:
      typeof one === 'number' && source.format
        ? shownAs(source.format, one, book.date1904)
        : String(one ?? ''),
    value: typeof one === 'number' && Number.isFinite(one) ? one : null,
  }))
}

/**
 * Categories in groups, a year over its months: each level's words, the nearest to the marks
 * first. A word stands for the empty ones after it.
 */
export function foundLevels(
  book: Workbook,
  source: Source,
  count: number,
  skipsHidden = false,
): Found[][] {
  const [block, ...more] = blocksOf(book, source.ref)
  const plain = (text: string | null): Found => ({ format: 0, text: text ?? '', value: null })
  if (!block || more.length) {
    const outer = (source.outer ?? []).map((level) =>
      Array.from({ length: count }, (_, at) => plain(level[at] ?? null)),
    )
    return [found(book, source, skipsHidden), ...outer.map(carried)]
  }
  const lines = readBlock(book, block, skipsHidden)
  const width = lines[0]?.length ?? 0
  if (width < 2 || lines.length < 2) return [lines.flat()]
  const isDown = lines.length === count || width !== count
  const levels = isDown
    ? Array.from({ length: width }, (_, at) => lines.map((line) => line[at] ?? plain(null)))
    : lines
  return [...levels].reverse().map((level, at) => (at ? carried(level) : level))
}

const carried = (level: Found[]): Found[] => {
  let last: Found | undefined
  return level.map((one) => {
    if (one.text || !last) last = one
    return last
  })
}

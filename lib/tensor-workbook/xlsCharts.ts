// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/**
 * The charts of an old .xls, written out the way an .xlsx keeps one: they are then read and drawn
 * by what reads those, and go into the file as they are when it is saved as .xlsx.
 */

import { escaped } from './write'
import { type Entry, ERRORS, type FormulaBook, formulaWords, letters, wordsAt } from './xlsRecords'

/** A record and, when it opens a block, the records inside. */
type Node = { entry: Entry; id: number; inside: Node[] }
type ChartFont = { color: string | null; isBold: boolean; isItalic: boolean; size: number }
export type ChartBook = FormulaBook & {
  colorAt: (index: number) => string | null
  fontAt: (at: number) => ChartFont | null
  formatAt: (index: number) => string
}

const [BEGIN, END] = [0x1033, 0x1034]
const NONE = '<a:noFill/>'

function treeOf(entries: Entry[]): Node[] {
  const top: Node[] = []
  const open: Node[][] = [top]
  for (const entry of entries) {
    const into = open.at(-1) ?? top
    if (entry.id === BEGIN) open.push(into.at(-1)?.inside ?? [])
    else if (entry.id === END) {
      if (open.length > 1) open.pop()
    } else into.push({ entry, id: entry.id, inside: [] })
  }
  return top
}

const one = (nodes: Node[], id: number): Node | undefined => nodes.find((node) => node.id === id)
const every = (nodes: Node[], id: number): Node[] => nodes.filter((node) => node.id === id)
const value = (name: string, what: number | string) => `<c:${name} val="${what}"/>`
const flag = (name: string, on: boolean) => value(name, on ? 1 : 0)

const solid = (color: string) => `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`
const rgbAt = (entry: Entry, at: number): string =>
  [0, 1, 2]
    .map((by) => (entry.data[at + by] ?? 0).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()

const DASHES: Record<number, string> = {
  1: 'dash',
  2: 'sysDot',
  3: 'dashDot',
  4: 'lgDashDotDot',
}

/** A line: null when the file leaves it to Excel, and nothing to draw when it is turned off. */
function lineXml(node: Node | undefined, usual?: string): string | null {
  if (!node) return usual ? `<a:ln w="9525">${solid(usual)}</a:ln>` : null
  const { entry } = node
  const kind = entry.view.getUint16(4, true)
  const isAuto = Boolean(entry.view.getUint16(8, true) & 1)
  if (kind === 5) return `<a:ln>${NONE}</a:ln>`
  if (isAuto && !usual) return null
  const weight = entry.view.getInt16(6, true)
  const width = weight < 0 ? 3175 : [9525, 12_700, 25_400, 38_100][Math.min(3, weight)]
  const dash = DASHES[kind]
  return `<a:ln w="${width}">${solid(isAuto && usual ? usual : rgbAt(entry, 0))}${dash ? `<a:prstDash val="${dash}"/>` : ''}</a:ln>`
}

function fillXml(node: Node | undefined, usual?: string): string | null {
  if (!node) return usual ? solid(usual) : null
  const { entry } = node
  const kind = entry.view.getUint16(8, true)
  if (entry.view.getUint16(10, true) & 1) return usual ? solid(usual) : null
  return kind ? solid(rgbAt(entry, 0)) : NONE
}

const lookXml = (parts: (string | null)[]): string => {
  const inside = parts.filter(Boolean).join('')
  return inside ? `<c:spPr>${inside}</c:spPr>` : ''
}
const frameXml = (node: Node | undefined): string =>
  node ? lookXml([fillXml(one(node.inside, 0x100a)), lineXml(one(node.inside, 0x1007))]) : ''

// ---- What a series points to ----------------------------------------------------------------

type Kept = Map<number, number | string>
/** Which of a series' four links: its name, its values, its categories, its bubbles. */
type Link = 0 | 1 | 2 | 3

function linkOf(
  series: Node,
  which: Link,
  book: ChartBook,
): { format: string; ref: string | null } {
  const entry = every(series.inside, 0x1051).find(({ entry }) => entry.data[0] === which)?.entry
  if (!entry || entry.data.length < 8) return { format: 'General', ref: null }
  const size = entry.view.getUint16(6, true)
  const words =
    entry.data[1] === 2 && size
      ? formulaWords(entry.data, 8, size, { column: 0, row: 0 }, book)
      : null
  return { format: book.formatAt(entry.view.getUint16(4, true)), ref: words?.slice(1) ?? null }
}

/** The figures a chart was saved with: by what they are for, then by series, then by point. */
function keptIn(top: Node[]): Map<number, Map<number, Kept>> {
  const out = new Map<number, Map<number, Kept>>()
  let into = new Map<number, Kept>()
  for (const { entry, id } of top) {
    const { data, view } = entry
    if (id === 0x1065) {
      into = out.get(view.getUint16(0, true)) ?? new Map()
      out.set(view.getUint16(0, true), into)
      continue
    }
    if (id !== 0x203 && id !== 0x204 && id !== 0x205) continue
    const [point, series] = [view.getUint16(0, true), view.getUint16(2, true)]
    const kept = into.get(series) ?? new Map()
    into.set(series, kept)
    if (id === 0x203) kept.set(point, view.getFloat64(6, true))
    else if (id === 0x204) kept.set(point, wordsAt(entry, 6, true))
    else kept.set(point, data[7] ? (ERRORS[data[6] ?? 0] ?? '#N/A') : (data[6] ?? 0))
  }
  return out
}

function sourceXml(
  tag: string,
  link: { format: string; ref: string | null },
  kept: Kept | undefined,
  count: number,
  isFigures: boolean,
): string {
  const values = [...(kept ?? [])].sort(([a], [b]) => a - b)
  if (!link.ref && !values.length) return ''
  const isWords = !isFigures && values.some(([, one]) => typeof one === 'string')
  const points = values
    .filter(([, one]) => isWords || typeof one === 'number')
    .map(([at, one]) => `<c:pt idx="${at}"><c:v>${escaped(String(one))}</c:v></c:pt>`)
    .join('')
  const size = Math.max(count, (values.at(-1)?.[0] ?? -1) + 1)
  const inside = `${isWords ? '' : `<c:formatCode>${escaped(link.format)}</c:formatCode>`}${value('ptCount', size)}${points}`
  const kind = isWords ? 'str' : 'num'
  const held = link.ref
    ? `<c:${kind}Ref><c:f>${escaped(link.ref)}</c:f><c:${kind}Cache>${inside}</c:${kind}Cache></c:${kind}Ref>`
    : `<c:${kind}Lit>${inside}</c:${kind}Lit>`
  return `<c:${tag}>${held}</c:${tag}>`
}

// ---- Words on a chart -----------------------------------------------------------------------

/** The words of a title or label, null when it has none of its own. */
function saidIn(node: Node | undefined): string | null {
  const entry = node && one(node.inside, 0x100d)?.entry
  if (!entry) return null
  return letters(entry.data, 4, entry.data[2] ?? 0, Boolean((entry.data[3] ?? 0) & 1))
}
/** The settings of the letters a piece of a chart is written in. */
function inkXml(node: Node | undefined, book: ChartBook): string {
  const entry = node && one(node.inside, 0x1026)?.entry
  const font = entry ? book.fontAt(entry.view.getUint16(0, true)) : null
  const settings = font
    ? ` sz="${Math.round(font.size * 100)}" b="${font.isBold ? 1 : 0}" i="${font.isItalic ? 1 : 0}"`
    : ''
  return `${settings}>${font?.color ? solid(font.color.slice(1)) : ''}`
}
const richXml = (words: string, ink: string, turn = 0): string =>
  `<c:tx><c:rich><a:bodyPr${turn ? ` rot="${turn * 60_000}" vert="horz"` : ''}/><a:lstStyle/>${words
    .split('\n')
    .map(
      (line) =>
        `<a:p><a:pPr><a:defRPr${ink}</a:defRPr></a:pPr><a:r><a:rPr lang="en-US"${ink}</a:rPr><a:t>${escaped(line)}</a:t></a:r></a:p>`,
    )
    .join('')}</c:rich></c:tx>`

/** Which way words are turned: up the page is -90 degrees. */
function turnOf(node: Node | undefined): number {
  const turn = node && node.entry.data.length >= 32 ? node.entry.view.getUint16(30, true) : 0
  return turn > 0 && turn <= 90 ? -turn : turn > 90 && turn <= 180 ? turn - 90 : 0
}

function titleXml(node: Node | undefined, book: ChartBook, usualTurn = 0): string {
  if (!node) return ''
  const words = saidIn(node)
  const link = linkOf(node, 0, book)
  // One the reader has deleted is still there, marked so.
  if (node.entry.view.getUint16(24, true) & 0x40) return ''
  if (!words && !link.ref) return ''
  const turn = turnOf(node) || usualTurn
  const text = link.ref
    ? `<c:tx><c:strRef><c:f>${escaped(link.ref)}</c:f><c:strCache>${value('ptCount', 1)}<c:pt idx="0"><c:v>${escaped(words ?? '')}</c:v></c:pt></c:strCache></c:strRef></c:tx>`
    : richXml(words ?? '', inkXml(node, book), turn)
  // One that takes its words from a cell says how they look apart from them.
  const look = link.ref
    ? `<c:txPr><a:bodyPr${turn ? ` rot="${turn * 60_000}" vert="horz"` : ''}/><a:lstStyle/><a:p><a:pPr><a:defRPr${inkXml(node, book)}</a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`
    : ''
  return `<c:title>${text}${flag('overlay', false)}${frameXml(one(node.inside, 0x1032))}${look}</c:title>`
}

/** What a label says: value, share, category and so on. */
type Says = {
  category: boolean
  name: boolean
  share: boolean
  size: boolean
  value: boolean
}
function saysOf(node: Node): Says | null {
  const extra = one(node.inside, 0x86b)?.entry
  // Newer than Excel 2000: a record of its own says each apart.
  if (extra && extra.data.length >= 14) {
    const flags = extra.view.getUint16(12, true)
    return {
      category: Boolean(flags & 2),
      name: Boolean(flags & 1),
      share: Boolean(flags & 8),
      size: Boolean(flags & 16),
      value: Boolean(flags & 4),
    }
  }
  if (node.id !== 0x1025 || node.entry.data.length < 26) return null
  const flags = node.entry.view.getUint16(24, true)
  const isBoth = Boolean(flags & 0x0800)
  return {
    category: isBoth || Boolean(flags & 0x4000),
    name: false,
    share: isBoth || Boolean(flags & 0x1000),
    size: Boolean(flags & 0x2000),
    value: Boolean(flags & 4),
  }
}
function attachedSays(node: Node | undefined): Says | null {
  if (!node) return null
  const flags = node.entry.view.getUint16(0, true)
  return {
    category: Boolean(flags & (4 | 16)),
    name: Boolean(flags & 64),
    share: Boolean(flags & (2 | 4)),
    size: Boolean(flags & 32),
    value: Boolean(flags & 1),
  }
}
const saysXml = (says: Says): string =>
  flag('showLegendKey', false) +
  flag('showVal', says.value) +
  flag('showCatName', says.category) +
  flag('showSerName', says.name) +
  flag('showPercent', says.share) +
  flag('showBubbleSize', says.size)
const isSaid = (says: Says | null): says is Says =>
  says !== null && Object.values(says).some(Boolean)

const BESIDE = [null, null, null, 'ctr', null, 't', 'b', 'l', 'r']
/** Where labels may stand by the kind of chart: anywhere else, and Excel says the file is damaged. */
const PLACES: Record<string, (string | null)[]> = {
  bar: [null, 'outEnd', 'inEnd', 'ctr', 'inBase'],
  bubble: BESIDE,
  line: BESIDE,
  pie: [null, 'outEnd', 'inEnd', 'ctr', null, null, null, null, null, 'bestFit'],
  scatter: BESIDE,
}

// ---- The kinds of chart ---------------------------------------------------------------------

type Kind = 'area' | 'bar' | 'bubble' | 'line' | 'ofPie' | 'pie' | 'radar' | 'scatter' | 'surface'
type Group = {
  bar: Node[]
  is3D: boolean
  /** Bars one behind another, into the page. */
  isDeep: boolean
  isMarked: boolean
  isVaried: boolean
  kind: Kind
  look: Node | undefined
  node: Node
  shape: Entry
}
const KINDS: Record<number, Kind> = {
  4119: 'bar',
  4120: 'line',
  4121: 'pie',
  4122: 'area',
  4123: 'scatter',
  4158: 'radar',
  4159: 'surface',
  4160: 'radar',
  4193: 'ofPie',
}

function groupOf(node: Node): Group | null {
  const shape = node.inside.find((part) => KINDS[part.id])
  if (!shape) return null
  const known = KINDS[shape.id] as Kind
  const flags = shape.entry.view
  const isBubble =
    known === 'scatter' && shape.entry.data.length >= 6 && Boolean(flags.getUint16(4, true) & 1)
  const look = one(node.inside, 0x1006)
  const marker = look && one(look.inside, 0x1009)?.entry
  const deep = one(node.inside, 0x103a)?.entry
  return {
    bar: every(node.inside, 0x103d),
    is3D: Boolean(deep),
    isDeep: Boolean(
      deep &&
        (known === 'line' ||
          known === 'surface' ||
          (known === 'bar' &&
            !(deep.view.getUint16(12, true) & 2) &&
            !(flags.getUint16(4, true) & 6)) ||
          (known === 'area' && !(flags.getUint16(0, true) & 3))),
    ),
    isMarked: marker?.view.getUint16(8, true) !== 0,
    isVaried: Boolean(node.entry.view.getUint16(16, true) & 1),
    kind: isBubble ? 'bubble' : known,
    look,
    node,
    shape: shape.entry,
  }
}

type Series = {
  after: string
  counts: number[]
  isExtra: boolean
  labels: Node[]
  looks: Node[]
  node: Node
  place: number
}

const TRENDS = ['poly', 'exp', 'log', 'power', 'movingAvg']
/** A series that stands for another's trend, or for how far off its figures may be. */
function extraXml(series: Node, book: ChartBook, name: string): string {
  const look = every(series.inside, 0x1006).find(({ entry }) => entry.view.getUint16(0, true) > 999)
  const shape = lookXml([lineXml(look && one(look.inside, 0x1007), '000000')])
  const trend = one(series.inside, 0x104b)?.entry
  if (trend) {
    const { data, view } = trend
    const kind = TRENDS[data[0] ?? 0] ?? 'poly'
    const order = data[1] ?? 1
    const isLine = kind === 'poly' && order <= 1
    const crosses = view.getFloat64(2, true)
    const [forward, backward] = [view.getFloat64(12, true), view.getFloat64(20, true)]
    return `<c:trendline>${name ? `<c:name>${escaped(name)}</c:name>` : ''}${shape}${value('trendlineType', isLine ? 'linear' : kind)}${kind === 'poly' && !isLine ? value('order', order) : ''}${kind === 'movingAvg' ? value('period', order) : ''}${forward ? value('forward', forward) : ''}${backward ? value('backward', backward) : ''}${Number.isFinite(crosses) ? value('intercept', crosses) : ''}${flag('dispRSqr', Boolean(data[11]))}${flag('dispEq', Boolean(data[10]))}</c:trendline>`
  }
  const error = one(series.inside, 0x105b)?.entry
  if (!error) return ''
  const { data, view } = error
  const side = data[0] ?? 3
  const isUp = side === 1 || side === 3
  const kind = [null, 'percentage', 'fixedVal', 'stdDev', 'cust', 'stdErr'][data[1] ?? 2]
  const own =
    kind === 'cust'
      ? sourceXml(isUp ? 'plus' : 'minus', linkOf(series, 1, book), undefined, 0, true)
      : ''
  return `<c:errBars>${value('errDir', side <= 2 ? 'x' : 'y')}${value('errBarType', isUp ? 'plus' : 'minus')}${value('errValType', kind ?? 'fixedVal')}${flag('noEndCap', !data[2])}${own}${kind === 'cust' || kind === 'stdErr' ? '' : value('val', view.getFloat64(4, true))}${shape}</c:errBars>`
}

/** A bar in the round may be a box, a cylinder, or come to a point. */
function roundness(node: Node | undefined): string {
  const [round, point] = [node?.entry.data[0] ?? 0, node?.entry.data[1] ?? 0]
  if (!point) return round ? 'cylinder' : 'box'
  return `${round ? 'cone' : 'pyramid'}${point === 2 ? 'ToMax' : ''}`
}

const MARKERS = [
  'none',
  'square',
  'diamond',
  'triangle',
  'x',
  'star',
  'dash',
  'dash',
  'circle',
  'plus',
]
/** The signs Excel gave the lines of a chart in turn, when none was chosen. */
const USUAL_MARKERS = [2, 1, 3, 4, 5, 8, 9, 6, 7]

function markerXml(
  node: Node | undefined,
  isMarked: boolean,
  place: number,
  color: string,
): string {
  const entry = node?.entry
  const isAuto = !entry || Boolean(entry.view.getUint16(10, true) & 1)
  const chosen = entry?.view.getUint16(8, true) ?? 0
  if (entry ? chosen === 0 && !isAuto : !isMarked)
    return `<c:marker>${value('symbol', 'none')}</c:marker>`
  if (entry && isAuto && chosen === 0 && !isMarked)
    return `<c:marker>${value('symbol', 'none')}</c:marker>`
  const kind = isAuto ? (USUAL_MARKERS[place % 9] ?? 1) : chosen
  const flags = entry?.view.getUint16(10, true) ?? 0
  const size =
    entry && entry.data.length >= 20 ? Math.round(entry.view.getUint32(16, true) / 20) : 5
  const fill = flags & 0x10 ? NONE : solid(isAuto || !entry ? color : rgbAt(entry, 4))
  const line = flags & 0x20 ? NONE : solid(isAuto || !entry ? color : rgbAt(entry, 0))
  return `<c:marker>${value('symbol', MARKERS[kind] ?? 'circle')}${value('size', Math.max(2, Math.min(72, size)))}<c:spPr>${fill}<a:ln w="9525">${line}</a:ln></c:spPr></c:marker>`
}

const NAMESPACES =
  'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'

/** Where lines, fills and marks keep a colour in full, and beside it its number in the palette. */
const COLOURS: Record<number, [number, number][]> = {
  4103: [[0, 10]],
  4105: [
    [0, 12],
    [4, 14],
  ],
  4106: [
    [0, 12],
    [4, 14],
  ],
}
/** Some programs write only the number, and leave the colour itself black. */
function coloured(entry: Entry, book: ChartBook): Entry {
  let data = entry.data
  for (const [at, number] of COLOURS[entry.id] ?? []) {
    if (data.length < number + 2 || rgbAt(entry, at) !== '000000') continue
    const color = book.colorAt(entry.view.getUint16(number, true))
    if (!color || /^#0{6}$/.test(color)) continue
    if (data === entry.data) data = data.slice()
    for (const by of [0, 1, 2])
      data[at + by] = Number.parseInt(color.slice(1 + by * 2, 3 + by * 2), 16)
  }
  return data === entry.data
    ? entry
    : { ...entry, data, view: new DataView(data.buffer, data.byteOffset, data.byteLength) }
}

/** A chart, from its own run of records, as the part an .xlsx keeps it in; null when it holds none. */
export function chartXmlOf(entries: Entry[], book: ChartBook): string | null {
  const top = treeOf(entries.map((entry) => coloured(entry, book)))
  const chart = one(top, 0x1002)
  if (!chart) return null
  const kept = keptIn(top)
  const parents = every(chart.inside, 0x1041)
  const placed = parents.flatMap((parent) =>
    every(parent.inside, 0x1014).map((node) => ({ group: groupOf(node), parent })),
  )
  const texts = every(chart.inside, 0x1025)
  const linked = (text: Node) => one(text.inside, 0x1027)?.entry
  const all = every(chart.inside, 0x1003).map((node, at): Series => {
    const { view } = node.entry
    return {
      after: '',
      counts: [view.getUint16(4, true), view.getUint16(6, true)],
      isExtra: Boolean(one(node.inside, 0x104b) ?? one(node.inside, 0x105b)),
      labels: texts.filter((text) => {
        const link = linked(text)
        return link?.view.getUint16(0, true) === 4 && link.view.getUint16(2, true) === at
      }),
      looks: every(node.inside, 0x1006),
      node,
      place: at,
    }
  })
  for (const [at, series] of all.entries()) {
    if (!series.isExtra) continue
    const owner = one(series.node.inside, 0x104a)?.entry.view.getUint16(0, true) ?? 0
    const home = all[owner - 1] ?? all[at - 1]
    if (home) home.after += extraXml(series.node, book, saidIn(series.node) ?? '')
  }

  const lineColor = (at: number) => (book.colorAt(32 + (at % 24)) ?? '#000000').slice(1)
  const fillColor = (at: number) => (book.colorAt(24 + (at % 32)) ?? '#9999FF').slice(1)

  const seriesXml = (series: Series, group: Group): string => {
    const { kind } = group
    const look = series.looks.find(({ entry }) => entry.view.getUint16(0, true) === 0xffff)
    const order = look?.entry.view.getUint16(4, true) ?? series.place
    // What the group says for all its series stands where one says nothing of its own.
    const part = (id: number, from = look) =>
      (from && one(from.inside, id)) ?? (group.look && one(group.look.inside, id))
    const isLine = kind === 'line' || kind === 'scatter' || kind === 'radar'
    const isFilledRadar = kind === 'radar' && group.shape.id === 0x1040
    const usual = isLine && !isFilledRadar ? lineColor(order) : fillColor(order)
    const isRound = kind === 'pie' || kind === 'ofPie'
    const points = series.looks
      .filter(({ entry }) => entry.view.getUint16(0, true) !== 0xffff)
      .map((point) => {
        const at = point.entry.view.getUint16(0, true)
        const shape = isLine
          ? lookXml([lineXml(one(point.inside, 0x1007))])
          : lookXml([
              fillXml(one(point.inside, 0x100a), isRound ? fillColor(at) : undefined),
              lineXml(one(point.inside, 0x1007)),
            ])
        const mark =
          isLine && one(point.inside, 0x1009)
            ? markerXml(one(point.inside, 0x1009), group.isMarked, order, usual)
            : ''
        const out = one(point.inside, 0x100b)?.entry.view.getUint16(0, true) ?? 0
        return shape || mark || out
          ? {
              at,
              xml: `<c:dPt>${value('idx', at)}${mark}${kind === 'bar' ? flag('invertIfNegative', false) : ''}${out ? value('explosion', out) : ''}${shape}</c:dPt>`,
            }
          : null
      })
      .filter((point) => point !== null)
    // Slices left to Excel take the colours of its old palette, not those of a newer theme.
    const isEachOwn = isRound || (group.isVaried && kind === 'bar' && all.length === 1)
    if (isEachOwn && !fillXml(part(0x100a))) {
      const known = new Set(points.map((point) => point.at))
      for (let at = 0; at < Math.min(series.counts[1] ?? 0, 200); at += 1) {
        if (known.has(at)) continue
        points.push({
          at,
          xml: `<c:dPt>${value('idx', at)}${lookXml([solid(fillColor(at)), lineXml(undefined, '000000')])}</c:dPt>`,
        })
      }
    }
    points.sort((one, other) => one.at - other.at)
    const shape = isLine
      ? lookXml([isFilledRadar ? fillXml(part(0x100a), usual) : null, lineXml(part(0x1007), usual)])
      : lookXml([
          isEachOwn ? fillXml(part(0x100a)) : fillXml(part(0x100a), usual),
          lineXml(part(0x1007), '000000'),
        ])
    const labels = kind === 'surface' ? '' : labelsXml(series, group, part(0x100c))
    const isSmooth = Boolean((part(0x105d)?.entry.view.getUint16(0, true) ?? 0) & 1)
    const words = saidIn(series.node)
    const name = sourceXml(
      'tx',
      linkOf(series.node, 0, book),
      words === null ? undefined : new Map([[0, words]]),
      1,
      false,
    )
      .replace('<c:strLit><c:ptCount val="1"/><c:pt idx="0">', '')
      .replace('</c:pt></c:strLit>', '')
    const held = (which: number) => kept.get(which)?.get(series.place)
    const isPaired = kind === 'scatter' || kind === 'bubble'
    const [across, up] = [linkOf(series.node, 2, book), linkOf(series.node, 1, book)]
    const count = series.counts[1] ?? 0
    const head = `${value('idx', order)}${value('order', series.place)}${name}${shape}`
    const marker =
      kind === 'line' || kind === 'scatter' || (kind === 'radar' && !isFilledRadar)
        ? markerXml(part(0x1009), group.isMarked, order, usual)
        : ''
    const [trends, errors] = [
      series.after.match(/<c:trendline>.*?<\/c:trendline>/g)?.join('') ?? '',
      paired(series.after.match(/<c:errBars>.*?<\/c:errBars>/g) ?? []),
    ]
    const explosion = part(0x100b)?.entry.view.getUint16(0, true) ?? 0
    return `<c:ser>${head}${marker}${kind === 'bar' || kind === 'bubble' ? flag('invertIfNegative', false) : ''}${isRound && explosion ? value('explosion', explosion) : ''}${kind === 'surface' ? '' : points.map((point) => point.xml).join('')}${labels}${kind === 'pie' || kind === 'ofPie' || kind === 'radar' || kind === 'surface' ? '' : trends + errors}${sourceXml(isPaired ? 'xVal' : 'cat', across, held(2), series.counts[0] ?? 0, false)}${sourceXml(isPaired ? 'yVal' : 'val', up, held(1), count, true)}${kind === 'bubble' ? `${sourceXml('bubbleSize', linkOf(series.node, 3, book), held(3), count, true)}${flag('bubble3D', Boolean((part(0x105d)?.entry.view.getUint16(0, true) ?? 0) & 2))}` : ''}${kind === 'line' || kind === 'scatter' ? flag('smooth', isSmooth) : ''}${kind === 'bar' && group.is3D ? value('shape', roundness(part(0x105f))) : ''}</c:ser>`
  }

  function labelsXml(series: Series, group: Group, attached: Node | undefined): string {
    const usual = attachedSays(attached)
    const wide = series.labels.filter((text) => linked(text)?.view.getUint16(4, true) === 0xffff)
    const single = series.labels.filter((text) => linked(text)?.view.getUint16(4, true) !== 0xffff)
    const says = (wide[0] && saysOf(wide[0])) ?? usual
    const { data, view } = group.shape
    const isStacked = group.kind === 'bar' && Boolean(view.getUint16(4, true) & 6)
    const isRing = group.kind === 'pie' && data.length >= 4 && view.getUint16(2, true) > 0
    const places = isRing ? [] : (PLACES[group.kind === 'ofPie' ? 'pie' : group.kind] ?? [])
    const placeXml = (text: Node | undefined) => {
      const at = text ? places[text.entry.view.getUint16(28, true) & 15 || 0] : null
      return at && !(isStacked && at === 'outEnd') && !(group.is3D && group.kind !== 'pie')
        ? value('dLblPos', at)
        : ''
    }
    const own = single
      .map((text) => {
        const at = linked(text)?.view.getUint16(4, true) ?? 0
        const words = saidIn(text)
        const mine = saysOf(text) ?? says
        if (text.entry.view.getUint16(24, true) & 0x40)
          return { at, xml: `<c:dLbl>${value('idx', at)}${flag('delete', true)}</c:dLbl>` }
        if (!words && !isSaid(mine)) return { at, xml: '' }
        const shown = mine ?? {
          category: false,
          name: false,
          share: false,
          size: false,
          value: true,
        }
        return {
          at,
          xml: `<c:dLbl>${value('idx', at)}${words ? `<c:layout/>${richXml(words, inkXml(text, book))}` : ''}${placeXml(text)}${saysXml(shown)}</c:dLbl>`,
        }
      })
      .sort((one, other) => one.at - other.at)
      .map(({ xml }) => xml)
      .join('')
    if (!own && !isSaid(says)) return ''
    const none = { category: false, name: false, share: false, size: false, value: false }
    const format = wide[0] && one(wide[0].inside, 0x104e)?.entry
    const code = format
      ? `<c:numFmt formatCode="${escaped(book.formatAt(format.view.getUint16(0, true)))}" sourceLinked="0"/>`
      : ''
    return `<c:dLbls>${own}${code}${placeXml(wide[0])}${saysXml(isSaid(says) ? says : none)}</c:dLbls>`
  }

  // ---- Each group of series, and its axes ---------------------------------------------------

  const groupXml = (group: Group, index: number, ids: string): string => {
    const mine = all.filter((series) => {
      const link = one(series.node.inside, 0x1045)?.entry
      return !series.isExtra && (link?.view.getUint16(0, true) ?? 0) === index
    })
    if (!mine.length) return ''
    const { kind, shape } = group
    const { data, view } = shape
    const flagsAt = (at: number) => (data.length >= at + 2 ? view.getUint16(at, true) : 0)
    const list = mine.map((series) => seriesXml(series, group)).join('')
    const varied = flag('varyColors', group.isVaried || kind === 'pie' || kind === 'ofPie')
    const grouping = (at: number, stacked: number, share: number, usual: string) =>
      value(
        'grouping',
        flagsAt(at) & share ? 'percentStacked' : flagsAt(at) & stacked ? 'stacked' : usual,
      )
    const lines = every(group.node.inside, 0x101c).map((node) => {
      // The look of such a line is the record right after it.
      const next = group.node.inside[group.node.inside.indexOf(node) + 1]
      return {
        kind: node.entry.view.getUint16(0, true),
        look: lookXml([lineXml(next?.id === 0x1007 ? next : undefined, '000000')]),
      }
    })
    const lineOf = (which: number, name: string) => {
      const found = lines.find((line) => line.kind === which)
      return found ? `<c:${name}>${found.look}</c:${name}>` : ''
    }
    const depth = group.is3D ? '3D' : ''
    switch (kind) {
      case 'bar': {
        const flags = flagsAt(4)
        const isStacked = Boolean(flags & 6)
        const overlap = -view.getInt16(0, true)
        const look3D = one((group.look ?? mine[0]?.looks[0])?.inside ?? [], 0x105f)
        return `<c:bar${depth}Chart>${value('barDir', flags & 1 ? 'bar' : 'col')}${grouping(4, 2, 4, group.isDeep ? 'standard' : 'clustered')}${varied}${list}${value('gapWidth', view.getUint16(2, true))}${depth ? value('shape', roundness(look3D)) : `${value('overlap', overlap || (isStacked ? 100 : 0))}${lineOf(2, 'serLines')}`}${ids}</c:bar${depth}Chart>`
      }
      case 'area':
        return `<c:area${depth}Chart>${grouping(0, 1, 2, 'standard')}${varied}${list}${lineOf(0, 'dropLines')}${ids}</c:area${depth}Chart>`
      case 'line': {
        const [up, down] = group.bar
        const boxes = up
          ? `<c:upDownBars>${value('gapWidth', up.entry.view.getUint16(0, true))}<c:upBars>${frameLook(up, 'FFFFFF')}</c:upBars><c:downBars>${frameLook(down, '000000')}</c:downBars></c:upDownBars>`
          : ''
        const high = lineOf(1, 'hiLowLines')
        if (high && (mine.length === 3 || mine.length === 4) && !depth)
          return `<c:stockChart>${list}${lineOf(0, 'dropLines')}${high}${boxes}${ids}</c:stockChart>`
        return `<c:line${depth}Chart>${grouping(0, 1, 2, 'standard')}${varied}${list}${lineOf(0, 'dropLines')}${depth ? '' : `${high}${boxes}${flag('marker', true)}`}${ids}</c:line${depth}Chart>`
      }
      case 'pie': {
        const [turn, hole] = [view.getUint16(0, true), view.getUint16(2, true)]
        return hole
          ? `<c:doughnutChart>${varied}${list}${value('firstSliceAng', turn % 361)}${value('holeSize', Math.max(1, Math.min(90, hole)))}</c:doughnutChart>`
          : `<c:pie${depth}Chart>${varied}${list}${depth ? '' : value('firstSliceAng', turn % 361)}</c:pie${depth}Chart>`
      }
      case 'ofPie': {
        const split = ['pos', 'val', 'percent', 'cust'][view.getUint16(2, true)] ?? 'pos'
        const limit =
          split === 'pos'
            ? view.getInt16(4, true)
            : split === 'percent'
              ? view.getInt16(6, true)
              : split === 'val' && data.length >= 20
                ? view.getFloat64(12, true)
                : null
        return `<c:ofPieChart>${value('ofPieType', data[0] === 2 ? 'bar' : 'pie')}${varied}${list}${value('gapWidth', view.getUint16(10, true) || 100)}${value('splitType', split)}${limit === null ? '' : value('splitPos', limit)}${value('secondPieSize', view.getUint16(8, true) || 75)}${lineOf(2, 'serLines')}</c:ofPieChart>`
      }
      case 'radar':
        return `<c:radarChart>${value('radarStyle', shape.id === 0x1040 ? 'filled' : 'marker')}${varied}${list}${ids}</c:radarChart>`
      case 'scatter':
        return `<c:scatterChart>${value('scatterStyle', /<c:smooth val="1"/.test(list) ? 'smoothMarker' : 'lineMarker')}${varied}${list}${ids}</c:scatterChart>`
      case 'bubble':
        return `<c:bubbleChart>${varied}${list}${value('bubbleScale', Math.max(1, Math.min(300, view.getUint16(0, true))))}${flag('showNegBubbles', Boolean(flagsAt(4) & 2))}${value('sizeRepresents', view.getUint16(2, true) === 2 ? 'w' : 'area')}${ids}</c:bubbleChart>`
      default: {
        // Seen from straight above it is a map of heights, which has no depth of its own.
        const seen = one(group.node.inside, 0x103a)?.entry.view.getInt16(2, true)
        const from = depth && seen !== 90 ? depth : ''
        return `<c:surface${from}Chart>${flag('wireframe', !(flagsAt(0) & 1))}${list}${ids}</c:surface${from}Chart>`
      }
    }
  }

  const frameLook = (node: Node | undefined, usual: string) =>
    lookXml([
      fillXml(node && one(node.inside, 0x100a), usual),
      lineXml(node && one(node.inside, 0x1007), '000000'),
    ])

  /** What stands beside an axis: 2 the figures', 3 the categories', 7 the one into the page. */
  const titleFor = (which: number, isSecond: boolean): Node | undefined => {
    const parent = parents[isSecond ? 1 : 0]
    return (parent ? every(parent.inside, 0x1025) : []).find(
      (text) => linked(text)?.view.getUint16(0, true) === which,
    )
  }
  const plots: string[] = []
  const axes: string[] = []
  let index = 0
  for (const [at, parent] of parents.entries()) {
    const isSecond = parent.entry.view.getUint16(0, true) === 1
    const [acrossId, upId, deepId] = [1, 2, 3].map((one) => 500_000 + at * 10 + one) as [
      number,
      number,
      number,
    ]
    const groups = placed.filter((one) => one.parent === parent)
    let needsAxes = false
    let needsDepth = false
    let isPaired = false
    let isFlat = false
    for (const { group } of groups) {
      if (group) {
        const isRound = group.kind === 'pie' || group.kind === 'ofPie'
        needsAxes ||= !isRound
        isPaired ||= group.kind === 'scatter' || group.kind === 'bubble'
        isFlat ||= group.kind === 'bar' && Boolean(group.shape.view.getUint16(4, true) & 1)
        const { isDeep } = group
        needsDepth ||= isDeep
        const ids = `${value('axId', acrossId)}${value('axId', upId)}${isDeep ? value('axId', deepId) : group.is3D && !isRound ? value('axId', 0) : ''}`
        plots.push(groupXml(group, index, ids))
      }
      index += 1
    }
    if (!needsAxes) continue
    const own = every(parent.inside, 0x101d)
    const find = (kind: number) => own.find(({ entry }) => entry.view.getUint16(0, true) === kind)
    const across = isPaired ? (own[0] ?? undefined) : find(0)
    const up = isPaired ? own[1] : find(1)
    const common = {
      isFlat,
      isPaired,
      isSecond,
    }
    axes.push(
      axisXml({ ...common, id: acrossId, isUp: false, met: up, metId: upId, node: across }),
      axisXml({ ...common, id: upId, isUp: true, met: across, metId: acrossId, node: up }),
    )
    if (needsDepth)
      axes.push(
        `<c:serAx>${value('axId', deepId)}<c:scaling>${value('orientation', 'minMax')}</c:scaling>${flag('delete', false)}${value('axPos', 'b')}${value('majorTickMark', 'out')}${value('minorTickMark', 'none')}${value('tickLblPos', 'nextTo')}${value('crossAx', acrossId)}${value('crosses', 'autoZero')}</c:serAx>`,
      )
  }
  if (!plots.some(Boolean)) return null

  function axisXml({
    id,
    isFlat,
    isPaired,
    isSecond,
    isUp,
    met,
    metId,
    node,
  }: {
    id: number
    isFlat: boolean
    isPaired: boolean
    isSecond: boolean
    isUp: boolean
    met: Node | undefined
    metId: number
    node: Node | undefined
  }): string {
    const range = node && one(node.inside, 0x101f)?.entry
    const steps = node && one(node.inside, 0x1020)?.entry
    const tick = node && one(node.inside, 0x101e)?.entry
    const dates = node && one(node.inside, 0x1062)?.entry
    const isFigures = isUp || isPaired
    // Which way round, and where on the other axis this one stands: that is kept with the other.
    const flags = range?.view.getUint16(40, true) ?? 0x1f
    const isTurned = isFigures
      ? Boolean(flags & 0x40)
      : Boolean((steps?.view.getUint16(6, true) ?? 0) & 4)
    const metRange = met && one(met.inside, 0x101f)?.entry
    const metSteps = met && one(met.inside, 0x1020)?.entry
    const metFlags = metRange?.view.getUint16(40, true) ?? 0
    const isAtEnd = metRange
      ? Boolean(metFlags & 0x80)
      : Boolean((metSteps?.view.getUint16(6, true) ?? 0) & 2)
    const crossing = metRange && !(metFlags & 0x10) ? metRange.view.getFloat64(32, true) : null
    const crossed = metSteps?.view.getUint16(0, true) ?? 1
    const crosses = isAtEnd
      ? value('crosses', 'max')
      : crossing !== null
        ? value('crossesAt', metFlags & 0x20 ? 10 ** crossing : crossing)
        : crossed > 1
          ? value('crossesAt', crossed)
          : value('crosses', isSecond && isUp ? 'max' : 'autoZero')
    const scale = (bit: number, at: number, name: string) => {
      if (!range || flags & bit) return ''
      const held = range.view.getFloat64(at, true)
      return value(name, flags & 0x20 ? 10 ** held : held)
    }
    const scaling = isFigures
      ? `${flags & 0x20 ? value('logBase', 10) : ''}${value('orientation', isTurned ? 'maxMin' : 'minMax')}${scale(2, 8, 'max')}${scale(1, 0, 'min')}`
      : value('orientation', isTurned ? 'maxMin' : 'minMax')
    // The lines of an axis each follow the record that says which of them it is.
    const lines = new Map<number, Node | undefined>()
    node?.inside.forEach((part, at) => {
      const next = node.inside[at + 1]
      if (part.id === 0x1021)
        lines.set(part.entry.view.getUint16(0, true), next?.id === 0x1007 ? next : undefined)
    })
    // The second axis along the bottom is there for its figures, and as a rule is not shown.
    const own = lines.get(0)?.entry
    const isGone =
      isSecond && !isUp && own?.view.getUint16(4, true) === 5 && !(own.view.getUint16(8, true) & 4)
    const grid = (which: number, name: string) =>
      lines.has(which)
        ? `<c:${name}>${lookXml([lineXml(lines.get(which), '000000')])}</c:${name}>`
        : ''
    const format = node && one(node.inside, 0x104e)?.entry
    const code = format ? book.formatAt(format.view.getUint16(0, true)) : null
    const marks = ['none', 'in', 'out', 'cross']
    const labels = ['none', 'low', 'high', 'nextTo'][tick?.data[2] ?? 3] ?? 'nextTo'
    const turned = tick && tick.data.length >= 30 ? tick.view.getUint16(28, true) : 0
    const isLeftAlone = !tick || Boolean(tick.view.getUint16(24, true) & 0x20)
    const turn =
      isLeftAlone || !turned || turned === 0xff ? 0 : turned <= 90 ? -turned : turned - 90
    const isAcrossPage = isUp === isFlat
    const side = isAcrossPage ? (isSecond ? 't' : 'b') : isSecond ? 'r' : 'l'
    const isDates = !isFigures && dates && Boolean(dates.view.getUint16(16, true) & 0x10)
    const tag = isFigures ? 'valAx' : isDates ? 'dateAx' : 'catAx'
    const tail = isFigures
      ? `${value('crossBetween', isPaired || (met && metSteps && !(metSteps.view.getUint16(6, true) & 1)) ? 'midCat' : 'between')}${scale(4, 16, 'majorUnit')}${scale(8, 24, 'minorUnit')}`
      : isDates
        ? flag('auto', false)
        : `${flag('auto', true)}${value('lblAlgn', 'ctr')}${value('lblOffset', 100)}${steps && steps.view.getUint16(2, true) > 1 ? value('tickLblSkip', steps.view.getUint16(2, true)) : ''}${steps && steps.view.getUint16(4, true) > 1 ? value('tickMarkSkip', steps.view.getUint16(4, true)) : ''}${flag('noMultiLvlLbl', false)}`
    return `<c:${tag}>${value('axId', id)}<c:scaling>${scaling}</c:scaling>${flag('delete', !node || isGone)}${value('axPos', side)}${grid(1, 'majorGridlines')}${grid(2, 'minorGridlines')}${titleXml(titleFor(isUp ? 2 : 3, isSecond), book, isAcrossPage ? 0 : -90)}<c:numFmt formatCode="${escaped(code ?? 'General')}" sourceLinked="${code ? 0 : 1}"/>${value('majorTickMark', marks[tick?.data[0] ?? 2] ?? 'out')}${value('minorTickMark', marks[tick?.data[1] ?? 0] ?? 'none')}${value('tickLblPos', labels)}${lookXml([lineXml(lines.get(0), '000000')])}${turn ? `<c:txPr><a:bodyPr rot="${turn * 60_000}" vert="horz"/><a:lstStyle/><a:p><a:pPr><a:defRPr/></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>` : ''}${value('crossAx', metId)}${crosses}${tail}</c:${tag}>`
  }

  const heading = titleXml(
    texts.find((text) => linked(text)?.view.getUint16(0, true) === 1),
    book,
  )
  const legend = parents
    .map((parent) => {
      const groups = every(parent.inside, 0x1014)
      return groups.map((group) => one(group.inside, 0x1015)).find(Boolean)
    })
    .find(Boolean)
  const legendAt = legend
    ? (['b', 'tr', 't', 'r', 'l'][legend.entry.data[16] ?? 3] ?? sideOf(legend.entry))
    : null
  const unnamed = all.filter((series) =>
    every(series.node.inside, 0x1043).some(({ entry }) => entry.view.getUint16(2, true) & 1),
  )
  const deep = placed.map(({ group }) => group && one(group.node.inside, 0x103a)).find(Boolean)
  const view3D = deep
    ? `<c:view3D>${value('rotX', Math.max(-90, Math.min(90, deep.entry.view.getInt16(2, true))))}${value('rotY', Math.max(0, Math.min(360, deep.entry.view.getInt16(0, true))))}${flag('rAngAx', !(deep.entry.view.getUint16(12, true) & 1))}</c:view3D>`
    : ''
  const settings = one(chart.inside, 0x1044)?.entry
  const blanks = ['gap', 'zero', 'span'][settings?.data[2] ?? 0] ?? 'gap'
  const primary = parents[0]
  const plotFrame = primary && one(primary.inside, 0x1035) ? one(primary.inside, 0x1032) : undefined
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<c:chartSpace ${NAMESPACES}>${flag('roundedCorners', false)}<c:chart>${heading}${flag('autoTitleDeleted', !heading)}${view3D}<c:plotArea><c:layout/>${plots.join('')}${axes.join('')}${frameXml(plotFrame)}</c:plotArea>${legendAt ? `<c:legend>${value('legendPos', legendAt)}${unnamed.map((series) => `<c:legendEntry>${value('idx', series.place)}${flag('delete', true)}</c:legendEntry>`).join('')}${flag('overlay', false)}${frameXml(one(legend?.inside ?? [], 0x1032))}</c:legend>` : ''}${flag('plotVisOnly', Boolean((settings?.view.getUint16(0, true) ?? 2) & 2))}${value('dispBlanksAs', blanks)}</c:chart>${frameXml(one(chart.inside, 0x1032))}</c:chartSpace>`
}

/** A legend put where the reader wanted it stands at whichever side it is nearest to. */
function sideOf(entry: Entry): string {
  const [x, y] = [entry.view.getInt32(0, true) / 4000, entry.view.getInt32(4, true) / 4000]
  return y > 0.75 ? 'b' : y < 0.12 && x < 0.6 ? 't' : x < 0.2 ? 'l' : 'r'
}

/** The two halves of an error bar, which are kept apart in an .xls, as the one thing they are. */
function paired(bars: string[]): string {
  const out: string[] = []
  for (const bar of bars) {
    const other = bar.includes('errBarType val="plus"')
      ? bar.replace('errBarType val="plus"', 'errBarType val="minus"')
      : bar.replace('errBarType val="minus"', 'errBarType val="plus"')
    const twin = out.indexOf(other)
    if (twin >= 0) out[twin] = other.replace(/errBarType val="\w+"/, 'errBarType val="both"')
    else out.push(bar)
  }
  // A series has at most one across and one up.
  const seen = new Set<string>()
  return out
    .filter((bar) => {
      const way = /errDir val="(\w)"/.exec(bar)?.[1] ?? ''
      return !seen.has(way) && seen.add(way)
    })
    .join('')
}

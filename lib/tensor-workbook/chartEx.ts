// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/** The charts newer than Excel 2013: waterfall, funnel, treemap and the rest, kept in a form of their own. */
import type {
  Chart,
  ChartAxis,
  ChartGroup,
  ChartKind,
  ChartSeries,
  Labels,
  Reading,
  Source,
} from './drawings'
import { accentsOf, deep, everyDeep, fillOf, refOf, seriesColor, shapeColor } from './drawings'
import { child, children } from './xml'

export const CHART_KINDS_EX = /chartex/i
const KINDS: Record<string, ChartKind> = {
  boxWhisker: 'box',
  clusteredColumn: 'histogram',
  funnel: 'funnel',
  regionMap: 'map',
  sunburst: 'sunburst',
  treemap: 'treemap',
  waterfall: 'waterfall',
}
const PLACES: Record<string, Labels['at']> = {
  ctr: 'center',
  inBase: 'base',
  inEnd: 'end',
  outEnd: 'outside',
}
const isYes = (value: string | null | undefined): boolean => value === '1' || value === 'true'
const numberOf = (value: string | null | undefined): number | null =>
  value && Number.isFinite(Number(value)) ? Number(value) : null

function sourceOf(node: Element | null | undefined, reading: Reading): Source {
  const isNumber = node?.localName === 'numDim'
  const levels = children(node, 'lvl').map((level) => {
    const kept: Source['kept'] = []
    for (const point of children(level, 'pt')) {
      const words = point.textContent ?? ''
      kept[Number(point.getAttribute('idx') ?? kept.length)] = isNumber ? Number(words) : words
    }
    return Array.from(kept, (one) => one ?? null)
  })
  const plain = child(node, 'v')?.textContent
  const format = child(node, 'lvl')?.getAttribute('formatCode')
  return {
    kept: levels[0] ?? (plain ? [plain] : []),
    ref: refOf(child(node, 'f')?.textContent, reading.names),
    ...(format && format !== 'General' ? { format } : {}),
    ...(levels.length > 1
      ? { outer: levels.slice(1).map((level) => level.map((one) => one as string | null)) }
      : {}),
  }
}

function titleOf(node: Element | null, reading: Reading): Source | null {
  if (!node) return null
  const rich = everyDeep(child(child(node, 'tx'), 'rich'), 't')
    .map((one) => one.textContent)
    .join('')
  if (rich) return { kept: [rich], ref: null }
  const data = child(child(node, 'tx'), 'txData')
  return data ? sourceOf(data, reading) : null
}

function axisOf(node: Element | undefined, reading: Reading): ChartAxis | null {
  if (!node) return null
  const scale = child(node, 'valScaling')
  const number = (name: string) => numberOf(scale?.getAttribute(name))
  const code = child(node, 'numFmt')
  return {
    base: null,
    format:
      code && !isYes(code.getAttribute('sourceLinked')) ? code.getAttribute('formatCode') : null,
    hasGrid: child(node, 'majorGridlines') !== null,
    hasMinorGrid: child(node, 'minorGridlines') !== null,
    isBetween: true,
    isDate: false,
    isDeleted: isYes(node.getAttribute('hidden')),
    isFar: false,
    isLabelled: child(node, 'tickLabels') !== null,
    isReversed: false,
    log: null,
    major: number('majorUnit'),
    max: number('max'),
    min: number('min'),
    title: titleOf(child(node, 'title'), reading),
    turn: null,
    unit: 1,
    unitName: null,
  }
}

function labelsOf(node: Element | null, isTree: boolean): Labels | undefined {
  if (!node) return undefined
  const shows = child(node, 'visibility')
  const parts: Labels['parts'] = []
  if (isYes(shows?.getAttribute('seriesName'))) parts.push('name')
  if (isYes(shows?.getAttribute('categoryName') ?? (isTree ? '1' : null))) parts.push('category')
  if (isYes(shows?.getAttribute('value') ?? (isTree ? null : '1'))) parts.push('value')
  const code = child(node, 'numFmt')
  return parts.length
    ? {
        at: PLACES[node.getAttribute('pos') ?? ''] ?? null,
        format:
          code && !isYes(code.getAttribute('sourceLinked'))
            ? code.getAttribute('formatCode')
            : null,
        hidden: new Set(
          children(node, 'dataLabelHidden').map((one) => Number(one.getAttribute('idx') ?? -1)),
        ),
        own: new Map(),
        parts,
        separator: child(node, 'separator')?.textContent ?? ', ',
      }
    : undefined
}

export function readChartEx(root: Element | null, reading: Reading): Chart | null {
  const { theme } = reading
  const chart = child(root, 'chart')
  const plot = child(chart, 'plotArea')
  const region = child(plot, 'plotAreaRegion')
  const accents = accentsOf(theme)
  const data = new Map(
    children(child(root, 'chartData'), 'data').map((one) => [one.getAttribute('id') ?? '', one]),
  )
  const all = children(region, 'series')
  const groups = new Map<ChartKind, ChartGroup>()
  let count = 0
  for (const node of all) {
    const layout = node.getAttribute('layoutId') ?? ''
    // The line of a pareto stands on the bars of another series, and has nothing of its own.
    if (layout === 'paretoLine') continue
    if (isYes(node.getAttribute('hidden'))) continue
    const kind = KINDS[layout]
    if (!kind) return null
    const from = data.get(child(node, 'dataId')?.getAttribute('val') ?? '0')
    const numbers = children(from, 'numDim')
    const numbersOf = (type: string) => numbers.find((one) => one.getAttribute('type') === type)
    const told = child(node, 'layoutPr')
    const colored = children(from, 'strDim').find((one) => one.getAttribute('type') === 'colorStr')
    const look = child(node, 'spPr')
    const isTree = kind === 'treemap' || kind === 'sunburst'
    const labels = labelsOf(child(node, 'dataLabels'), isTree)
    const points = new Map<number, string>()
    for (const point of children(node, 'dataPt')) {
      const fill = fillOf(child(point, 'spPr'), theme)
      if (fill) points.set(Number(point.getAttribute('idx') ?? 0), fill)
    }
    const series: ChartSeries = {
      categories: sourceOf(
        children(from, 'strDim').find((one) => one.getAttribute('type') !== 'colorStr'),
        reading,
      ),
      color:
        fillOf(look, theme) ??
        seriesColor(accents, numberOf(node.getAttribute('formatIdx')) ?? count),
      name: sourceOf(child(child(node, 'tx'), 'txData'), reading),
      points,
      values: sourceOf(
        numbersOf(kind === 'map' ? 'colorVal' : isTree ? 'size' : 'val') ?? numbers[0],
        reading,
      ),
      ...(labels ? { labels } : {}),
      ...(colored ? { words: sourceOf(colored, reading) } : {}),
    }
    count += 1
    const known = groups.get(kind)
    if (known) {
      known.series.push(series)
      continue
    }
    const bins = child(told, 'binning')
    const shows = child(told, 'visibility')
    const gap = all.length
      ? numberOf(deep(child(plot, 'axis'), 'catScaling')?.getAttribute('gapWidth'))
      : null
    groups.set(kind, {
      hasLine: false,
      isSecond: false,
      kind,
      series: [series],
      stack: null,
      ...(gap !== null ? { gap: gap * 100 } : {}),
      ...(kind === 'histogram'
        ? {
            hasShareLine: all.some((one) => one.getAttribute('layoutId') === 'paretoLine'),
            isByCategory: child(told, 'aggregation') !== null || !bins,
            bins: {
              count: numberOf(child(bins, 'binCount')?.getAttribute('val')),
              isLeftClosed: bins?.getAttribute('intervalClosed') === 'l',
              over: numberOf(bins?.getAttribute('overflow')),
              size: numberOf(child(bins, 'binSize')?.getAttribute('val')),
              under: numberOf(bins?.getAttribute('underflow')),
            },
          }
        : {}),
      ...(kind === 'map'
        ? {
            map: {
              flat: child(told, 'geography')?.getAttribute('projectionType') ?? undefined,
              isNamed: ['bestFitOnly', 'showAll'].includes(
                child(told, 'regionLabelLayout')?.getAttribute('val') ?? '',
              ),
              shows: child(told, 'geography')?.getAttribute('viewedRegionType') ?? undefined,
              ...(child(node, 'valueColors')
                ? {
                    colors: ['minColor', 'midColor', 'maxColor'].map((name) =>
                      shapeColor(child(child(node, 'valueColors'), name), theme),
                    ),
                  }
                : {}),
            },
          }
        : {}),
      ...(kind === 'waterfall'
        ? {
            hasConnectors: shows?.getAttribute('connectorLines') !== '0',
            totals: children(child(told, 'subtotals'), 'idx').map((one) =>
              Number(one.getAttribute('val') ?? -1),
            ),
          }
        : {}),
      ...(kind === 'box'
        ? {
            box: {
              hasLine: isYes(shows?.getAttribute('meanLine')),
              hasMean: shows?.getAttribute('meanMarker') !== '0',
              hasOutliers: shows?.getAttribute('outliers') !== '0',
              hasPoints: isYes(shows?.getAttribute('nonoutliers')),
              isInclusive:
                child(told, 'statistics')?.getAttribute('quartileMethod') === 'inclusive',
            },
          }
        : {}),
    })
  }
  if (!groups.size) return null
  const axes = children(plot, 'axis')
  const across = axes.find((one) => child(one, 'catScaling'))
  const values = axes.filter((one) => child(one, 'valScaling'))
  const legend = child(chart, 'legend')
  const side = legend?.getAttribute('pos')
  const heading = child(chart, 'title')
  const up = axisOf(values[0], reading)
  return {
    accents,
    axes: {
      across: axisOf(across, reading),
      across2: null,
      up,
      up2: axisOf(values[1], reading),
    },
    fill: fillOf(child(root, 'spPr'), theme),
    format: up?.format ?? null,
    groups: [...groups.values()],
    hasLegend: legend !== null,
    isTitleOver: isYes(heading?.getAttribute('overlay')),
    legendAt: side === 'b' ? 'bottom' : side === 'l' ? 'left' : side === 'r' ? 'right' : 'top',
    skipsHidden: true,
    // Its title with no words of its own reads as Excel shows it.
    title: heading ? (titleOf(heading, reading) ?? { kept: ['Chart Title'], ref: null }) : null,
  }
}

// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/** Writes a chart as the file keeps one, for the kinds a reader can ask for. */
import type { ChartKind, Source } from './drawings'

export type ChartWanted = {
  /** The words along the bottom, or the figures across for a scatter. */
  categories: Source
  kind: Extract<ChartKind, 'area' | 'bar' | 'column' | 'doughnut' | 'line' | 'pie' | 'scatter'>
  legendAt?: 'bottom' | 'left' | 'none' | 'right' | 'top'
  series: { color?: string; name: Source; values: Source }[]
  stack?: 'percent' | 'stacked' | null
  title?: string
  /** What is written beside each axis. */
  acrossTitle?: string
  upTitle?: string
}

const escaped = (text: string): string =>
  text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the ones XML cannot hold at all
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

const C = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const value = (name: string, what: number | string) => `<c:${name} val="${what}"/>`

/** Cells and what was in them when the chart was made, which Excel shows until it has read them. */
function dataXml(source: Source, isWords: boolean): string {
  const [ref, cache, literal] = isWords
    ? ['strRef', 'strCache', 'strLit']
    : ['numRef', 'numCache', 'numLit']
  const points =
    (isWords ? '' : `<c:formatCode>${escaped(source.format ?? 'General')}</c:formatCode>`) +
    value('ptCount', source.kept.length) +
    source.kept
      .map((one, at) =>
        one === null || one === '' || (!isWords && !Number.isFinite(Number(one)))
          ? ''
          : `<c:pt idx="${at}"><c:v>${escaped(String(one))}</c:v></c:pt>`,
      )
      .join('')
  return source.ref
    ? `<c:${ref}><c:f>${escaped(source.ref)}</c:f><c:${cache}>${points}</c:${cache}></c:${ref}>`
    : `<c:${literal}>${points}</c:${literal}>`
}

const INK =
  '<a:solidFill><a:schemeClr val="tx1"><a:lumMod val="65000"/><a:lumOff val="35000"/></a:schemeClr></a:solidFill>'
const PALE =
  '<a:solidFill><a:schemeClr val="tx1"><a:lumMod val="15000"/><a:lumOff val="85000"/></a:schemeClr></a:solidFill>'
const text = (size: number, turn = '') =>
  `<c:txPr><a:bodyPr${turn}/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}" b="0">${INK}</a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`
const titleXml = (words: string, size: number, turn = '') =>
  `<c:title><c:tx><c:rich><a:bodyPr${turn}/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}" b="0">${INK}</a:defRPr></a:pPr><a:r><a:rPr lang="en-US" sz="${size}" b="0">${INK}</a:rPr><a:t>${escaped(words)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`

/** A whole chart part (xl/charts/chartN.xml), which readDrawings reads back as it was asked for. */
export function chartXml(wanted: ChartWanted): string {
  const { categories, kind, series, stack = null } = wanted
  const isRound = kind === 'pie' || kind === 'doughnut'
  const isFlat = kind === 'bar'
  const isBar = kind === 'bar' || kind === 'column'
  const isScatter = kind === 'scatter'
  const isWords = !categories.kept.length || categories.kept.some((one) => typeof one === 'string')
  const fill = (color: string) => `<a:solidFill>${color}</a:solidFill>`
  const hue = (color: string | undefined, at: number) =>
    color && /^#[0-9a-f]{6}$/i.test(color)
      ? `<a:srgbClr val="${color.slice(1).toUpperCase()}"/>`
      : `<a:schemeClr val="accent${(at % 6) + 1}"/>`
  const written = series.map((one, at) => {
    const color = hue(one.color, at)
    const look = isRound
      ? ''
      : isScatter
        ? '<c:spPr><a:ln w="19050"><a:noFill/></a:ln></c:spPr>'
        : kind === 'line'
          ? `<c:spPr><a:ln w="28575" cap="rnd">${fill(color)}<a:round/></a:ln></c:spPr>`
          : `<c:spPr>${fill(color)}</c:spPr>`
    const marker = isScatter
      ? `<c:marker>${value('symbol', 'circle')}${value('size', 6)}<c:spPr>${fill(color)}</c:spPr></c:marker>`
      : kind === 'line'
        ? `<c:marker>${value('symbol', 'none')}</c:marker>`
        : ''
    // Slices are told apart by colour, each named here since a pie has no series to colour.
    const slices = isRound
      ? one.values.kept
          .map(
            (_, slice) =>
              `<c:dPt>${value('idx', slice)}<c:bubble3D val="0"/><c:spPr>${fill(hue(undefined, slice))}<a:ln w="19050">${fill('<a:schemeClr val="bg1"/>')}</a:ln></c:spPr></c:dPt>`,
          )
          .join('')
      : ''
    return [
      `<c:ser>${value('idx', at)}${value('order', at)}`,
      one.name.kept.length || one.name.ref
        ? `<c:tx>${one.name.ref ? dataXml(one.name, true) : `<c:v>${escaped(String(one.name.kept[0] ?? ''))}</c:v>`}</c:tx>`
        : '',
      look,
      isBar ? value('invertIfNegative', 0) : '',
      marker,
      slices,
      categories.kept.length || categories.ref
        ? `<c:${isScatter ? 'xVal' : 'cat'}>${dataXml(categories, isWords)}</c:${isScatter ? 'xVal' : 'cat'}>`
        : '',
      `<c:${isScatter ? 'yVal' : 'val'}>${dataXml(one.values, false)}</c:${isScatter ? 'yVal' : 'val'}>`,
      isScatter || kind === 'line' ? value('smooth', 0) : '',
      '</c:ser>',
    ].join('')
  })
  const axisIds = value('axId', 111111111) + value('axId', 222222222)
  const grouping = value(
    'grouping',
    stack === 'percent' ? 'percentStacked' : stack ? 'stacked' : isBar ? 'clustered' : 'standard',
  )
  const inside = written.join('')
  const body = isRound
    ? `<c:${kind}Chart>${value('varyColors', 1)}${inside}${value('firstSliceAng', 0)}${kind === 'doughnut' ? value('holeSize', 60) : ''}</c:${kind}Chart>`
    : isBar
      ? `<c:barChart>${value('barDir', isFlat ? 'bar' : 'col')}${grouping}${value('varyColors', 0)}${inside}${value('gapWidth', stack ? 100 : 80)}${stack ? value('overlap', 100) : ''}${axisIds}</c:barChart>`
      : isScatter
        ? `<c:scatterChart>${value('scatterStyle', 'lineMarker')}${value('varyColors', 0)}${inside}${axisIds}</c:scatterChart>`
        : `<c:${kind}Chart>${grouping}${value('varyColors', 0)}${inside}${kind === 'line' ? value('marker', 1) : ''}${axisIds}</c:${kind}Chart>`
  const line = `<c:spPr><a:ln w="9525">${PALE}</a:ln></c:spPr>`
  const bare = '<c:spPr><a:ln><a:noFill/></a:ln></c:spPr>'
  const sideways = ' rot="-5400000" vert="horz"'
  const axis = (isAcross: boolean) => {
    const words = isAcross ? wanted.acrossTitle : wanted.upTitle
    const isValue = !isAcross || isScatter
    const isLow = isAcross !== isFlat
    const tag = isValue ? 'valAx' : 'catAx'
    return [
      `<c:${tag}>${value('axId', isAcross ? 111111111 : 222222222)}<c:scaling>${value('orientation', 'minMax')}</c:scaling>`,
      `${value('delete', 0)}${value('axPos', isLow ? 'b' : 'l')}`,
      isAcross ? '' : `<c:majorGridlines>${line}</c:majorGridlines>`,
      words ? titleXml(words, 1000, isLow ? '' : sideways) : '',
      `<c:numFmt formatCode="${stack === 'percent' && !isAcross ? '0%' : 'General'}" sourceLinked="${stack === 'percent' && !isAcross ? 0 : 1}"/>`,
      `${value('majorTickMark', 'none')}${value('minorTickMark', 'none')}${value('tickLblPos', isAcross ? 'low' : 'nextTo')}`,
      isAcross ? line : bare,
      text(900),
      `${value('crossAx', isAcross ? 222222222 : 111111111)}${value('crosses', 'autoZero')}`,
      isValue
        ? value('crossBetween', isScatter || kind === 'area' ? 'midCat' : 'between')
        : `${value('auto', 1)}${value('lblAlgn', 'ctr')}${value('lblOffset', 100)}${value('noMultiLvlLbl', 0)}`,
      `</c:${tag}>`,
    ].join('')
  }
  const place = wanted.legendAt ?? (isRound || series.length > 1 ? 'right' : 'none')
  const legend =
    place === 'none'
      ? ''
      : `<c:legend>${value('legendPos', place[0] as string)}${value('overlay', 0)}${text(900)}</c:legend>`
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n',
    `<c:chartSpace xmlns:c="${C}" xmlns:a="${A}" xmlns:r="${R}">${value('roundedCorners', 0)}<c:chart>`,
    wanted.title ? titleXml(wanted.title, 1400) : '',
    value('autoTitleDeleted', wanted.title ? 0 : 1),
    `<c:plotArea><c:layout/>${body}${isRound ? '' : axis(true) + axis(false)}</c:plotArea>`,
    legend,
    `${value('plotVisOnly', 1)}${value('dispBlanksAs', 'gap')}</c:chart>`,
    `<c:spPr>${fill('<a:schemeClr val="bg1"/>')}<a:ln w="9525">${PALE}</a:ln></c:spPr></c:chartSpace>`,
  ].join('')
}

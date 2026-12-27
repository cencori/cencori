// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/**
 * Conditional formatting: the colours, bars and signs a cell takes by what is in it ("red when
 * overdue"). The rules are read with the sheet and worked out for a cell only when it is drawn.
 */

import { evaluator } from './evaluate'
import { treeOf } from './tree'
import type { CellStyle, CellValue, Merge, SheetCell, Workbook, WorkbookSheet } from './workbook'
import { movedFormula, placeOf } from './workbook'
import { type ColorReader, child, children, isOn } from './xml'

export type RuleLook = Partial<
  Pick<CellStyle, 'bold' | 'color' | 'fill' | 'italic' | 'strike' | 'underline'>
>
type Point = { type: string; value: string | null }
export type Rule = {
  areas: Merge[]
  formulas: string[]
  kind: string
  look: RuleLook
  operator: string
  /** Bars and scales: their points and colours, or the name of their signs. */
  marks: {
    colors: string[]
    isAuto: boolean
    /** A bar of one even colour, where Excel's first ones fade. */
    isPlain: boolean
    points: Point[]
    showsValue: boolean
    signs: string
    turned: boolean
  }
  /** The rule's other settings: rank, percent, bottom, text and the like. */
  read: (name: string) => string | null
  stops: boolean
}
export type RuleResult = {
  bar?: { color: string; isPlain: boolean; width: number }
  hidesValue?: boolean
  look: RuleLook
  sign?: { color: string; text: string; turn?: number }
}

/** The looks rules point to by number. */
export function readRuleLooks(styles: Element | null, colorOf: ColorReader): RuleLook[] {
  return children(child(styles, 'dxfs'), 'dxf').map((node) => {
    const font = child(node, 'font')
    const pattern = child(child(node, 'fill'), 'patternFill')
    const look: RuleLook = {}
    const color = colorOf(child(font, 'color'))
    // A rule's plain fill is kept as its ground, where a cell's own is kept as its face.
    const fill =
      colorOf(child(pattern, 'bgColor')) ??
      (pattern?.getAttribute('patternType') === 'solid' ? colorOf(child(pattern, 'fgColor')) : null)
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
    return look
  })
}

export function readRules(xml: string, looks: RuleLook[], colorOf: ColorReader): Rule[] {
  const found: { priority: number; rule: Rule }[] = []
  // Kept apart from the rule itself, at the end of the sheet, under the rule's own id.
  const plain = new Set(
    [...xml.matchAll(/<(?:\w+:)?cfRule\b[^>]*\sid="([^"]+)"[^>]*>\s*<(?:\w+:)?dataBar\b([^>]*)>/g)]
      .filter(([, , settings = '']) => /\sgradient="(?:0|false)"/.test(settings))
      .map(([, id = '']) => id),
  )
  for (const [part] of xml.matchAll(
    /<conditionalFormatting\b[^>]*>[\s\S]*?<\/conditionalFormatting>/g,
  )) {
    // Parsed apart from the sheet, whose names for newer settings (x14:) it still uses.
    const root = treeOf(
      `<r>${part.replace(/<(\/?)\w+:/g, '<$1').replace(/\s\w+:(\w+)="/g, ' $1="')}</r>`,
    )
    for (const block of children(root, 'conditionalFormatting')) {
      const areas = (block.getAttribute('sqref') ?? '').split(/\s+/).flatMap((ref) => {
        const [start = '', end = start] = ref.replaceAll('$', '').split(':')
        const [from, to] = [placeOf(start), placeOf(end)]
        if (!start) return []
        return [
          {
            bottom: Number.isNaN(to.row) || to.row < 0 ? 1_048_575 : to.row,
            left: Math.max(0, from.column),
            right: to.column < 0 ? 16_383 : to.column,
            top: Math.max(0, from.row || 0),
          },
        ]
      })
      for (const node of children(block, 'cfRule')) {
        const marks = child(node, 'colorScale') ?? child(node, 'dataBar') ?? child(node, 'iconSet')
        found.push({
          priority: Number(node.getAttribute('priority') ?? 0),
          rule: {
            areas,
            formulas: children(node, 'formula').map((one) => one.textContent ?? ''),
            kind: node.getAttribute('type') ?? '',
            look: looks[Number(node.getAttribute('dxfId') ?? -1)] ?? {},
            marks: {
              colors: children(marks, 'color').map((one) => colorOf(one) ?? '#808080'),
              isAuto: child(node, 'extLst') !== null,
              isPlain: plain.has(child(node, 'extLst')?.textContent?.trim() ?? ''),
              points: children(marks, 'cfvo').map((one) => ({
                type: one.getAttribute('type') ?? 'num',
                value: one.getAttribute('val'),
              })),
              showsValue: !['0', 'false'].includes(marks?.getAttribute('showValue') ?? ''),
              signs: marks?.getAttribute('iconSet') ?? '3TrafficLights1',
              turned: ['1', 'true'].includes(marks?.getAttribute('reverse') ?? ''),
            },
            operator: node.getAttribute('operator') ?? '',
            read: (name) => node.getAttribute(name),
            stops: ['1', 'true'].includes(node.getAttribute('stopIfTrue') ?? ''),
          },
        })
      }
    }
  }
  return found.sort((one, other) => one.priority - other.priority).map(({ rule }) => rule)
}

/** Which way round two values go, as Excel puts them: numbers, then words, then yes and no. */
function compared(one: CellValue, other: CellValue): number {
  const rank = (value: CellValue) =>
    typeof value === 'boolean' ? 2 : typeof value === 'string' ? 1 : 0
  if (rank(one) !== rank(other)) return rank(one) - rank(other)
  if (typeof one === 'string' && typeof other === 'string') {
    const [a, b] = [one.toLowerCase(), other.toLowerCase()]
    return a < b ? -1 : a > b ? 1 : 0
  }
  return Number(one ?? 0) - Number(other ?? 0)
}

const [RED, AMBER, GREEN, GREY] = ['#d6453d', '#e0a100', '#2f9e58', '#7d7d85']
/** Excel's sets of signs, lowest first. */
function signOf(set: string, step: number): NonNullable<RuleResult['sign']> {
  const count = Number(set[0]) || 3
  const name = set.slice(1)
  const [three, four, five] = [
    [RED, AMBER, GREEN],
    [RED, AMBER, AMBER, GREEN],
    [RED, AMBER, AMBER, AMBER, GREEN],
  ]
  const colors = (count === 5 ? five : count === 4 ? four : three) ?? []
  const color = /Gray/.test(name) ? GREY : (colors[step] ?? GREY)
  if (/Arrows/.test(name)) {
    const turns =
      count === 5 ? [180, 135, 90, 45, 0] : count === 4 ? [180, 135, 45, 0] : [180, 90, 0]
    return { color, text: '', turn: turns[step] ?? 0 }
  }
  if (/Triangles/.test(name)) return { color, text: '▼▬▲'[step] ?? '' }
  if (/Symbols/.test(name)) return { color, text: '✕!✓'[step] ?? '' }
  if (/Flags/.test(name)) return { color, text: '⚑' }
  if (/Stars/.test(name)) return { color: AMBER, text: '☆⯪★'[step] ?? '' }
  if (/Quarters/.test(name)) return { color: GREY, text: '○◔◑◕●'[step] ?? '' }
  if (/Rating/.test(name)) return { color: GREY, text: '▁▂▄▆█'[step + 5 - count] ?? '' }
  if (/RedToBlack/.test(name)) {
    return { color: [GREY, '#b9b9c0', '#e79a96', RED][step] ?? GREY, text: '●' }
  }
  return { color: count === 4 && step === 0 ? GREY : color, text: '●' }
}

const mixed = (from: string, to: string, share: number): string =>
  `#${[1, 3, 5]
    .map((at) => {
      const [a, b] = [from, to].map((hex) => Number.parseInt(hex.slice(at, at + 2), 16)) as [
        number,
        number,
      ]
      return Math.round(a + (b - a) * share)
        .toString(16)
        .padStart(2, '0')
    })
    .join('')}`

/** What the rules of a sheet make of each of its cells, or null where none has anything to say. */
export function rulesOf(
  book: Workbook,
  sheet: WorkbookSheet,
): (row: number, column: number) => RuleResult | null {
  if (!sheet.rules.length) return () => null
  const evaluate = evaluator(book)
  const kept = new Map<string, RuleResult | null>()
  /** What a rule has to know of all its cells before it can judge one, worked out once. */
  const known = new Map<Rule, { counts: Map<string, number>; figures: number[] }>()
  const knownOf = (rule: Rule) => {
    const had = known.get(rule)
    if (had) return had
    const figures: number[] = []
    const counts = new Map<string, number>()
    for (const [row, line] of sheet.cells) {
      for (const [column, cell] of line) {
        if (cell.value === null || cell.error || cell.unknown || !covers(rule, row, column))
          continue
        if (typeof cell.value === 'number') figures.push(cell.value)
        const key = String(cell.value).toLowerCase()
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
    }
    figures.sort((one, other) => one - other)
    const out = { counts, figures }
    known.set(rule, out)
    return out
  }
  const formulaAt = (rule: Rule, which: number, row: number, column: number) => {
    const formula = rule.formulas[which]
    const [first] = rule.areas
    if (!formula || !first) return undefined
    return evaluate(
      movedFormula(formula, row - first.top, column - first.left),
      sheet.name,
      row,
      column,
    )
  }
  /** A point of a scale as a figure: the lowest, a percentage of the way, a number. */
  const pointAt = (rule: Rule, point: Point, isTop: boolean): number => {
    const { figures } = knownOf(rule)
    const [low, high] = [figures[0] ?? 0, figures.at(-1) ?? 0]
    const { type } = point
    if (type === 'min' || type === 'autoMin') return low
    if (type === 'max' || type === 'autoMax') return high
    const given = point.value ?? (isTop ? '100' : '0')
    const plain = Number(given)
    const value = Number.isFinite(plain) ? plain : Number(evaluate(given, sheet.name, 0, 0) ?? 0)
    if (type === 'percent') return low + ((high - low) * value) / 100
    if (type === 'percentile') {
      const at = ((figures.length - 1) * value) / 100
      const under = figures[Math.floor(at)] ?? 0
      return under + ((figures[Math.ceil(at)] ?? under) - under) * (at % 1)
    }
    return value
  }

  const matches = (rule: Rule, cell: SheetCell, row: number, column: number): boolean => {
    const { value } = cell
    const words = String(value ?? '').toLowerCase()
    const wanted = (rule.read('text') ?? '').toLowerCase()
    switch (rule.kind) {
      case 'expression':
      case 'timePeriod':
        return Boolean(formulaAt(rule, 0, row, column))
      case 'cellIs': {
        if (cell.error || cell.unknown) return false
        const first = formulaAt(rule, 0, row, column)
        if (first === undefined) return false
        const by = compared(value, first)
        const second = formulaAt(rule, 1, row, column)
        const within =
          second !== undefined &&
          ((by >= 0 && compared(value, second) <= 0) || (by <= 0 && compared(value, second) >= 0))
        const judged: Record<string, boolean> = {
          between: within,
          equal: by === 0,
          greaterThan: by > 0,
          greaterThanOrEqual: by >= 0,
          lessThan: by < 0,
          lessThanOrEqual: by <= 0,
          notBetween: second !== undefined && !within,
          notEqual: by !== 0,
        }
        return judged[rule.operator] ?? false
      }
      case 'containsText':
        return wanted !== '' && words.includes(wanted)
      case 'notContainsText':
        return !words.includes(wanted)
      case 'beginsWith':
        return words.startsWith(wanted)
      case 'endsWith':
        return words.endsWith(wanted)
      case 'containsBlanks':
        return words.trim() === ''
      case 'notContainsBlanks':
        return words.trim() !== ''
      case 'containsErrors':
        return Boolean(cell.error)
      case 'notContainsErrors':
        return !cell.error
      case 'duplicateValues':
        return value !== null && (knownOf(rule).counts.get(words) ?? 0) > 1
      case 'uniqueValues':
        return value !== null && knownOf(rule).counts.get(words) === 1
      case 'top10': {
        if (typeof value !== 'number') return false
        const { figures } = knownOf(rule)
        const rank = Number(rule.read('rank') ?? 10)
        const isShare = ['1', 'true'].includes(rule.read('percent') ?? '')
        const many = isShare ? Math.max(1, Math.floor((figures.length * rank) / 100)) : rank
        return ['1', 'true'].includes(rule.read('bottom') ?? '')
          ? value <= (figures[Math.min(many, figures.length) - 1] ?? Number.NEGATIVE_INFINITY)
          : value >= (figures[Math.max(0, figures.length - many)] ?? Number.POSITIVE_INFINITY)
      }
      case 'aboveAverage': {
        if (typeof value !== 'number') return false
        const { figures } = knownOf(rule)
        const mean = figures.reduce((sum, one) => sum + one, 0) / figures.length
        const steps = Number(rule.read('stdDev') ?? 0)
        const spread = steps
          ? Math.sqrt(
              figures.reduce((sum, one) => sum + (one - mean) ** 2, 0) /
                Math.max(1, figures.length - 1),
            ) * steps
          : 0
        const isEqual = ['1', 'true'].includes(rule.read('equalAverage') ?? '') && value === mean
        return ['0', 'false'].includes(rule.read('aboveAverage') ?? '')
          ? value < mean - spread || isEqual
          : value > mean + spread || isEqual
      }
      default:
        return false
    }
  }

  const judge = (row: number, column: number): RuleResult | null => {
    const out: RuleResult = { look: {} }
    let any = false
    const cell = sheet.cells.get(row)?.get(column) ?? { style: 0, value: null }
    for (const rule of sheet.rules) {
      if (!covers(rule, row, column)) continue
      const { colors, isAuto, isPlain, points, showsValue, signs, turned } = rule.marks
      if (['colorScale', 'dataBar', 'iconSet'].includes(rule.kind)) {
        if (typeof cell.value !== 'number' || !points.length) continue
        const at = points.map((point, index) => pointAt(rule, point, index === points.length - 1))
        const { value } = cell
        any = true
        if (rule.kind === 'colorScale') {
          let step = 0
          while (step < at.length - 2 && value > (at[step + 1] ?? 0)) step += 1
          const [low, high] = [at[step] ?? 0, at[step + 1] ?? 0]
          const share = high > low ? Math.min(1, Math.max(0, (value - low) / (high - low))) : 0
          out.look.fill ??= mixed(colors[step] ?? '#ffffff', colors[step + 1] ?? '#ffffff', share)
        } else if (rule.kind === 'dataBar') {
          const low = isAuto && points[0]?.type === 'min' ? Math.min(0, at[0] ?? 0) : (at[0] ?? 0)
          const high = at[1] ?? 0
          const share = high > low ? Math.min(1, Math.max(0, (value - low) / (high - low))) : 0
          out.bar ??= {
            color: colors[0] ?? GREY,
            isPlain,
            width: isAuto ? share : 0.1 + share * 0.8,
          }
        } else {
          let step = 0
          for (let index = 1; index < at.length; index += 1)
            if (value >= (at[index] ?? 0)) step = index
          out.sign ??= signOf(signs, turned ? at.length - 1 - step : step)
        }
        if (!showsValue) out.hidesValue = true
        continue
      }
      if (!matches(rule, cell, row, column)) continue
      any = true
      // The rule higher in the list has its way where two disagree.
      out.look = { ...rule.look, ...out.look }
      if (rule.stops) break
    }
    return any ? out : null
  }
  return (row, column) => {
    const key = `${row}:${column}`
    const had = kept.get(key)
    if (had !== undefined) return had
    const out = judge(row, column)
    kept.set(key, out)
    return out
  }
}

const covers = (rule: Rule, row: number, column: number): boolean =>
  rule.areas.some(
    (area) => row >= area.top && row <= area.bottom && column >= area.left && column <= area.right,
  )

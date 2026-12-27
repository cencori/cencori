// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/**
 * The conditional formatting of an old .xls, written out the way an .xlsx keeps it. What Excel has
 * had since 2007 (bars, scales, signs) is kept there in records of its own.
 */
import { LAST_COLUMN, LAST_ROW, refOf } from './refs'
import { escaped } from './write'
import {
  type Entry,
  type FormulaBook,
  formulaWords,
  type Inks,
  Steps,
  wholeColor,
} from './xlsRecords'

export type RuleBook = FormulaBook & { inks: Inks }
/** `looks` go in the workbook's own list, and are pointed to by their place in it. */
export type RulesXml = { looks: string[]; rules: string }

const LINES =
  'none thin medium dashed dotted thick double hair mediumDashed dashDot mediumDashDot dashDotDot mediumDashDotDot slantDashDot'.split(
    ' ',
  )
const rgb = (color: string | null): string | null =>
  color ? `rgb="FF${color.slice(1).toUpperCase()}"` : null

/** The look a rule gives. */
function lookAt(entry: Entry, from: number, size: number, book: RuleBook): string {
  const { data, view } = entry
  const end = Math.min(data.length, from + size)
  if (end - from < 6) return ''
  const flags = view.getUint32(from, true)
  const more = view.getUint16(from + 4, true)
  const has = (bit: number) => (flags & (2 ** bit)) !== 0
  let at = from + 6
  let [font, format, fill, border] = ['', '', '', '']
  if (has(25)) {
    // A format of its own says how long it is; else it is one of Excel's, by number.
    if (more & 1) {
      const long = view.getUint16(at, true)
      const count = view.getUint16(at + 2, true)
      const wide = Boolean((data[at + 4] ?? 0) & 1)
      let code = ''
      for (let one = 0; one < count; one += 1)
        code += String.fromCharCode(
          wide ? view.getUint16(at + 5 + one * 2, true) : (data[at + 5 + one] ?? 0),
        )
      format = `<numFmt numFmtId="${200 + (count % 200)}" formatCode="${escaped(code)}"/>`
      at += long
    } else at += 2
  }
  if (has(26) && at + 118 <= end) {
    const [style, weight, line] = [
      view.getUint32(at + 68, true),
      view.getUint16(at + 72, true),
      data[at + 76] ?? 0,
    ]
    const [ink, unsaid] = [view.getInt32(at + 80, true), view.getUint32(at + 88, true)]
    const color = ink >= 0 ? rgb(book.inks.at(ink)) : null
    const isOf = (bit: number) => !(unsaid & bit)
    font = [
      view.getUint32(at + 100, true) === 0 && weight ? `<b val="${weight >= 600 ? 1 : 0}"/>` : '',
      isOf(2) ? `<i val="${style & 2 ? 1 : 0}"/>` : '',
      isOf(128) ? `<strike val="${style & 128 ? 1 : 0}"/>` : '',
      color ? `<color ${color}/>` : '',
      view.getUint32(at + 96, true) === 0
        ? `<u val="${['none', 'single', 'double'][line & 3] ?? 'single'}"/>`
        : '',
    ].join('')
    at += 118
  }
  if (has(27)) at += 8
  if (has(28) && at + 8 <= end) {
    const [sides, across, down] = [
      view.getUint16(at, true),
      view.getUint16(at + 2, true),
      view.getUint32(at + 4, true),
    ]
    const side = (name: string, kind: number, color: number, isUnsaid: boolean) => {
      const line = LINES[kind]
      const ink = rgb(book.inks.at(color)) ?? 'auto="1"'
      return isUnsaid || !line
        ? ''
        : kind
          ? `<${name} style="${line}"><color ${ink}/></${name}>`
          : `<${name}/>`
    }
    border = [
      side('left', sides & 15, across & 127, has(10)),
      side('right', (sides >> 4) & 15, (across >> 7) & 127, has(11)),
      side('top', (sides >> 8) & 15, down & 127, has(12)),
      side('bottom', (sides >> 12) & 15, (down >> 7) & 127, has(13)),
    ].join('')
    at += 8
  }
  if (has(29) && at + 4 <= end) {
    const [kind, colors] = [view.getUint16(at, true) >> 10, view.getUint16(at + 2, true)]
    const [face, ground] = [colors & 127, (colors >> 7) & 127]
    const front = has(17) ? null : rgb(book.inks.at(face))
    const back = has(18) ? null : rgb(book.inks.at(ground))
    const isPlain = has(16) || kind <= 1
    if (!has(16) && kind === 0) fill = '<patternFill patternType="none"/>'
    else if (front || back)
      // Plain fills keep their colour as the ground, where a pattern has both.
      fill = isPlain
        ? `<patternFill patternType="solid"><fgColor ${back ?? front}/><bgColor ${back ?? front}/></patternFill>`
        : `<patternFill patternType="gray125">${front ? `<fgColor ${front}/>` : ''}${back ? `<bgColor ${back}/>` : ''}</patternFill>`
  }
  if (has(29)) at += 4
  if (has(30)) at += 2
  // Since 2007 a colour the palette lacks follows in full, by which of the three it is.
  if (at + 8 <= end && view.getUint16(at + 2, true) === 0xffff) {
    const steps = new Steps(entry, at + 6)
    for (let left = steps.short(); left > 0 && steps.at < end; left -= 1) {
      const [type, long, start] = [steps.short(), steps.short(), steps.at]
      const [kind, tint, value] = [steps.short(), steps.short(), steps.long()]
      steps.at = start + Math.max(0, long - 4)
      const color = rgb(wholeColor(kind, value, ((tint << 16) >> 16) / 32_767, book.inks))
      const tag = { 4: 'fgColor', 5: 'bgColor' }[type]
      if (color && tag) fill = fill.replace(new RegExp(`<${tag}[^>]*>`), `<${tag} ${color}/>`)
      else if (color && type === 13) font = font.replace(/<color[^>]*>/, `<color ${color}/>`)
    }
  }
  const wrap = (name: string, inside: string) => (inside ? `<${name}>${inside}</${name}>` : '')
  return `${wrap('font', font)}${format}${wrap('fill', fill)}${wrap('border', border)}`
}

const TESTS = [
  '',
  'between',
  'notBetween',
  'equal',
  'notEqual',
  'greaterThan',
  'lessThan',
  'greaterThanOrEqual',
  'lessThanOrEqual',
]
const POINTS = ['', 'num', 'min', 'max', 'percent', 'percentile', '', 'formula']
const SIGNS =
  '3Arrows 3ArrowsGray 3Flags 3TrafficLights1 3TrafficLights2 3Signs 3Symbols 3Symbols2 4Arrows 4ArrowsGray 4RedToBlack 4Rating 4TrafficLights 5Arrows 5ArrowsGray 5Rating 5Quarters'.split(
    ' ',
  )

type Kept = { inside: string; priority: number; settings: string }
type Block = {
  id: number
  place: { column: number; row: number }
  ref: string
  rules: Kept[]
}

/** The rules of a sheet, from its records. `first` is how many looks the workbook has already. */
export function rulesXmlOf(entries: Entry[], first: number, book: RuleBook): RulesXml {
  const looks: string[] = []
  const blocks: Block[] = []
  let count = 0
  let block: Block | undefined
  const start = (entry: Entry, at: number) => {
    const { data, view } = entry
    const areas: string[] = []
    const place = { column: 0, row: 0 }
    const size = view.getUint16(at + 12, true)
    for (let one = 0; one < size && at + 14 + one * 8 + 8 <= data.length; one += 1) {
      const [top, bottom, left, right] = [0, 2, 4, 6].map((by) =>
        view.getUint16(at + 14 + one * 8 + by, true),
      ) as [number, number, number, number]
      // Steps in its formulas are counted from the first corner of all its areas together.
      if (one === 0) Object.assign(place, { column: left, row: top })
      else {
        place.column = Math.min(place.column, left)
        place.row = Math.min(place.row, top)
      }
      areas.push(
        refOf({
          bottom: bottom === 0xffff ? LAST_ROW : bottom,
          left,
          right: right === 0xff ? LAST_COLUMN : right,
          top,
        }),
      )
    }
    block = { id: view.getUint16(at + 2, true) >> 1, place, ref: areas.join(' '), rules: [] }
    blocks.push(block)
  }
  const words = (entry: Entry, at: number, size: number): string | null =>
    (size
      ? formulaWords(entry.data, at, size, block?.place ?? { column: 0, row: 0 }, book)
      : null
    )?.slice(1) ?? null
  const formula = (text: string | null) => (text ? `<formula>${escaped(text)}</formula>` : '')
  const lookOf = (made: string): string => {
    if (!made) return ''
    if (!looks.includes(made)) looks.push(made)
    return ` dxfId="${first + looks.indexOf(made)}"`
  }
  const add = (settings: string, inside: string, priority = 0) => {
    count += 1
    block?.rules.push({ inside, priority: priority || 100_000 + count, settings })
  }

  for (const entry of entries) {
    const { data, id, view } = entry
    if (id === 0x1b0) start(entry, 0)
    else if (id === 0x879) start(entry, 12)
    else if (id === 0x87b && data.length >= 18) {
      const known = view.getUint16(16, true)
      block = blocks.find((one) => one.id === known) ?? block
      // Says more of an older rule: where it stands among the newer ones, and what it was made as.
      const rule = view.getUint32(12, true) ? undefined : block?.rules[view.getUint16(18, true)]
      if (rule && data.length >= 27) {
        rule.priority = view.getUint16(22, true) || rule.priority
        const size = data[25] ? view.getUint32(26, true) : 0
        const at = data[25] ? 30 + (size || 2) : 26
        const own = size ? lookOf(lookAt(entry, 30, size, book)) : ''
        const look = own || (/ dxfId="\d+"/.exec(rule.settings)?.[0] ?? '')
        const stops = (data[24] ?? 0) & 2 ? ' stopIfTrue="1"' : ''
        const made = ready(entry, data[21] ?? 0, at + 1, data[at] ?? 0)
        if (made) Object.assign(rule, { inside: '', settings: `${made}${look}${stops}` })
        else rule.settings = `${rule.settings.replace(/ dxfId="\d+"/, '')}${look}${stops}`
      }
    } else if (id === 0x1b1 && block) {
      const [kind, test] = [data[0] ?? 0, data[1] ?? 0]
      const [one, two] = [view.getUint16(2, true), view.getUint16(4, true)]
      const at = data.length - one - two
      const look = lookOf(lookAt(entry, 6, at - 6, book))
      const formulas = [words(entry, at, one), words(entry, at + one, two)]
      add(
        kind === 1
          ? `type="cellIs"${look} operator="${TESTS[test] || 'equal'}"`
          : `type="expression"${look}`,
        // Kept even when its formula is not read, so that the ones after keep their count.
        formulas.map(formula).join(''),
      )
    } else if (id === 0x87a && block) newer(entry)
  }

  /** One of the rules Excel has ready made: the highest ten, those above the average, the repeated. */
  function ready(entry: Entry, template: number, at: number, size: number): string | null {
    const { data, view } = entry
    if (template === 5 && size >= 3) {
      const flags = data[at] ?? 0
      return `type="top10"${flags & 2 ? ' percent="1"' : ''}${flags & 1 ? '' : ' bottom="1"'} rank="${view.getUint16(at + 1, true)}"`
    }
    if (template === 7) return 'type="uniqueValues"'
    if (template === 0x1b) return 'type="duplicateValues"'
    if (![0x19, 0x1a, 0x1d, 0x1e].includes(template)) return null
    const spread = size >= 2 ? view.getUint16(at, true) : 0
    return `type="aboveAverage"${template === 0x1a || template === 0x1e ? ' aboveAverage="0"' : ''}${template >= 0x1d ? ' equalAverage="1"' : ''}${spread ? ` stdDev="${spread}"` : ''}`
  }

  function newer(entry: Entry) {
    const { data, view } = entry
    const [kind, test] = [data[12] ?? 0, data[13] ?? 0]
    const [one, two] = [view.getUint16(14, true), view.getUint16(16, true)]
    const size = view.getUint32(18, true)
    const look = lookOf(size ? lookAt(entry, 22, size, book) : '')
    const steps = new Steps(entry, 22 + (size || 2))
    const formulas = [words(entry, steps.at, one), words(entry, steps.at + one, two)]
    steps.at += one + two
    const active = steps.short()
    steps.at += active
    const stops = steps.byte() & 2 ? ' stopIfTrue="1"' : ''
    const priority = steps.short()
    const template = steps.short()
    const settings = steps.byte()
    const own = steps.at
    steps.at += settings
    const color = (): string => {
      const [type, value, tint] = [steps.long(), steps.long(), steps.figure()]
      return `<color ${rgb(wholeColor(type, value, tint, book.inks)) ?? 'auto="1"'}/>`
    }
    const point = (isSign = false): string => {
      const type = POINTS[steps.byte()] || 'num'
      const long = steps.short()
      const text = words(entry, steps.at, long)
      steps.at += long
      const figure = !long && type !== 'min' && type !== 'max' ? steps.figure() : null
      const equal = isSign ? steps.byte() : 1
      if (isSign) steps.at += 4
      const said = text ?? figure
      return `<cfvo type="${type}"${said === null ? '' : ` val="${escaped(String(said))}"`}${equal ? '' : ' gte="0"'}/>`
    }
    const listed = (length: number, make: () => string) => Array.from({ length }, make).join('')
    if (kind === 3) {
      steps.at += 3
      const [points, colors] = [steps.byte(), steps.byte()]
      steps.at += 1
      const marks = listed(Math.min(points, 3), () => {
        const made = point()
        steps.figure()
        return made
      })
      const inks = listed(Math.min(colors, 3), () => {
        steps.figure()
        return color()
      })
      add(`type="colorScale"${stops}`, `<colorScale>${marks}${inks}</colorScale>`, priority)
    } else if (kind === 4) {
      steps.at += 3
      // Whether its figures show is said here too, but not by every writer: they are always shown.
      steps.byte()
      const [low, high] = [steps.byte(), steps.byte()]
      const ink = color()
      add(
        `type="dataBar"${stops}`,
        `<dataBar minLength="${low}" maxLength="${high}">${listed(2, () => point())}${ink}</dataBar>`,
        priority,
      )
    } else if (kind === 6) {
      steps.at += 3
      const [points, set, flags] = [steps.byte(), steps.byte(), steps.byte()]
      add(
        `type="iconSet"${stops}`,
        `<iconSet iconSet="${SIGNS[set] ?? '3TrafficLights1'}"${flags & 1 ? ' showValue="0"' : ''}${flags & 4 ? ' reverse="1"' : ''}>${listed(Math.min(points, 5), () => point(true))}</iconSet>`,
        priority,
      )
    } else {
      const made = ready(entry, kind === 5 ? 5 : template, own, settings)
      if (made) add(`${made}${look}${stops}`, '', priority)
      else
        add(
          kind === 1
            ? `type="cellIs"${look}${stops} operator="${TESTS[test] || 'equal'}"`
            : `type="expression"${look}${stops}`,
          formulas.map(formula).join(''),
          priority,
        )
    }
  }

  // Numbered afresh, first to last, as no two may share a place.
  const order = blocks
    .flatMap((one) => one.rules)
    .sort((one, other) => one.priority - other.priority)
  const made = (rule: Kept) =>
    /type="(?:cellIs|expression)"/.test(rule.settings) && !rule.inside
      ? ''
      : `<cfRule ${rule.settings} priority="${order.indexOf(rule) + 1}">${rule.inside}</cfRule>`
  return {
    looks: looks.map((look) => `<dxf>${look}</dxf>`),
    rules: blocks
      .map(({ ref, rules }) => ({ inside: rules.map(made).join(''), ref }))
      .filter(({ inside, ref }) => inside && ref)
      .map(
        ({ inside, ref }) =>
          `<conditionalFormatting sqref="${ref}">${inside}</conditionalFormatting>`,
      )
      .join(''),
  }
}

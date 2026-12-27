// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/**
 * What an old .xls keeps on its cells besides what they hold: links, dropdowns, notes, filters and
 * how a sheet is printed. Each is written out as the part of an .xlsx that says the same.
 */
import { areaOf, LAST_COLUMN, LAST_ROW, refOf } from './refs'
import type { Filter } from './workbook'
import { escaped } from './write'
import { type Entry, type FormulaBook, formulaWords, letters, Steps, wordsAt } from './xlsRecords'

const areaXml = (view: DataView, at: number): string => {
  const [top, bottom, left, right] = [0, 2, 4, 6].map((by) => view.getUint16(at + by, true)) as [
    number,
    number,
    number,
    number,
  ]
  return refOf({
    bottom: bottom === 0xffff ? LAST_ROW : bottom,
    left,
    right: right === 0xff ? LAST_COLUMN : right,
    top,
  })
}

/** Links by the cells they are on: where each goes outside the workbook, or inside it. */
export type Link = { place: string; ref: string; target: string; tip: string }
export function linksIn(entries: Entry[]): Link[] {
  const tips = new Map<string, string>()
  for (const { data, id, view } of entries)
    if (id === 0x800 && data.length > 12)
      tips.set(
        areaXml(view, 2),
        letters(data, 10, Math.floor((data.length - 10) / 2), true).replace(/\0[\s\S]*$/, ''),
      )
  return entries.flatMap((entry) => {
    if (entry.id !== 0x1b8) return []
    const steps = new Steps(entry, 28)
    const flags = steps.long()
    /** Words that say how many letters they have, the closing one counted. */
    const words = (): string => {
      const count = steps.long()
      const out = letters(entry.data, steps.at, count, true)
      steps.at += count * 2
      return out.replace(/\0[\s\S]*$/, '')
    }
    if (flags & 0x10) words()
    if (flags & 0x80) words()
    let target = ''
    if (flags & 1) {
      if (flags & 0x100) target = words()
      else {
        const kind = entry.view.getUint32(steps.at, true)
        steps.at += 16
        if (kind === 0x79eac9e0) {
          const size = steps.long()
          target = letters(entry.data, steps.at, Math.floor(size / 2), true).replace(
            /\0[\s\S]*$/,
            '',
          )
          steps.at += size
        } else if (kind === 0x303) {
          const up = steps.short()
          const size = steps.long()
          target = letters(entry.data, steps.at, size, false).replace(/\0[\s\S]*$/, '')
          steps.at += size + 24
          const more = steps.long()
          if (more) {
            const wide = steps.long()
            steps.at += 2
            target = letters(entry.data, steps.at, Math.floor(wide / 2), true)
            steps.at += wide
          }
          target = `${'../'.repeat(up)}${target.replaceAll('\\', '/')}`
        } else return []
      }
    }
    const place = flags & 8 ? words() : ''
    const ref = areaXml(entry.view, 0)
    return target || place ? [{ place, ref, target, tip: tips.get(ref) ?? '' }] : []
  })
}

const CHECKS = 'none whole decimal list date time textLength custom'.split(' ')
const STRICT = ['stop', 'warning', 'information']
const TESTS =
  'between notBetween equal notEqual greaterThan lessThan greaterThanOrEqual lessThanOrEqual'.split(
    ' ',
  )
/** What may be typed in the cells: a list to choose from, a whole number, a date. */
export function choicesXml(entries: Entry[], book: FormulaBook): string {
  const made = entries.flatMap((entry) => {
    if (entry.id !== 0x1be) return []
    const { data, view } = entry
    const steps = new Steps(entry, 0)
    const flags = steps.long()
    const [promptTitle, errorTitle, prompt, error] = [0, 1, 2, 3].map(() =>
      steps.words().replace(/\0/g, ''),
    )
    const sizes: [number, number][] = []
    for (let one = 0; one < 2; one += 1) {
      const size = steps.short()
      steps.at += 2
      sizes.push([steps.at, size])
      steps.at += size
    }
    const count = steps.short()
    const areas: string[] = []
    for (let one = 0; one < count && steps.at + 8 <= data.length; one += 1, steps.at += 8)
      areas.push(areaXml(view, steps.at))
    const first = areaOf(areas[0] ?? '')
    const formulas = sizes.map(([at, size]) => {
      const words = size
        ? formulaWords(data, at, size, { column: first?.left ?? 0, row: first?.top ?? 0 }, book)
        : null
      // A list typed in has nothing but a blank between its words.
      return words?.slice(1).replaceAll('\0', ',') ?? null
    })
    const kind = CHECKS[flags & 15] ?? 'none'
    if (!first || (kind !== 'none' && !formulas[0])) return []
    const said = (name: string, value: string | undefined) =>
      value ? ` ${name}="${escaped(value).replaceAll('\n', '&#10;')}"` : ''
    const test = TESTS[(flags >> 20) & 15] ?? 'between'
    const style = STRICT[(flags >> 4) & 7] ?? 'stop'
    return [
      `<dataValidation type="${kind}"${style === 'stop' ? '' : ` errorStyle="${style}"`}${test === 'between' ? '' : ` operator="${test}"`}${flags & 0x100 ? ' allowBlank="1"' : ''}${flags & 0x200 ? ' showDropDown="1"' : ''}${flags & 0x40000 ? ' showInputMessage="1"' : ''}${flags & 0x80000 ? ' showErrorMessage="1"' : ''}${said('errorTitle', errorTitle)}${said('error', error)}${said('promptTitle', promptTitle)}${said('prompt', prompt)} sqref="${areas.join(' ')}">${formulas.map((one, at) => (one ? `<formula${at + 1}>${escaped(one)}</formula${at + 1}>` : '')).join('')}</dataValidation>`,
    ]
  })
  return made.length
    ? `<dataValidations count="${made.length}">${made.join('')}</dataValidations>`
    : ''
}

export type OldNote = {
  author: string
  column: number
  isShown: boolean
  object: number
  row: number
}
export const notesIn = (entries: Entry[]): OldNote[] =>
  entries.flatMap((entry) =>
    entry.id === 0x1c && entry.data.length >= 11
      ? [
          {
            author: wordsAt(entry, 8, true).replace(/\0/g, ''),
            column: entry.view.getUint16(2, true),
            isShown: Boolean(entry.view.getUint16(4, true) & 2),
            object: entry.view.getUint16(6, true),
            row: entry.view.getUint16(0, true),
          },
        ]
      : [],
  )

const SIGNS = [
  '',
  'lessThan',
  'equal',
  'lessThanOrEqual',
  'greaterThan',
  'notEqual',
  'greaterThanOrEqual',
]
/** A filter as an .xlsx says it, and the columns whose filter is of a kind that is not read. */
export function filterXml(entries: Entry[], ref: string): { unread: number[]; xml: string } {
  const unread = new Set<number>()
  const columns = new Map<number, string>()
  for (const { data, id, view } of entries) {
    // Since 2007 one may let several values through, or go by colour; the older record is a stand-in.
    if (id === 0x87e && data.length >= 14) unread.add(view.getUint16(12, true))
    if (id !== 0x9e || data.length < 24) continue
    const [column, flags] = [view.getUint16(0, true), view.getUint16(2, true)]
    if (flags & 0x10) {
      columns.set(
        column,
        `<top10${flags & 0x20 ? '' : ' top="0"'}${flags & 0x40 ? ' percent="1"' : ''} val="${flags >> 7}"/>`,
      )
      continue
    }
    let after = 24
    const tests = [4, 14].flatMap((at) => {
      const [kind, sign] = [data[at] ?? 0, SIGNS[data[at + 1] ?? 0] || 'equal']
      if (kind === 2) {
        const raw = view.getInt32(at + 2, true)
        const whole = new DataView(new ArrayBuffer(8))
        whole.setInt32(0, raw & ~3)
        const value = raw & 2 ? raw >> 2 : whole.getFloat64(0)
        return [{ sign, value: String(raw & 1 ? value / 100 : value) }]
      }
      if (kind === 4) return [{ sign, value: String(view.getFloat64(at + 2, true)) }]
      if (kind === 6) {
        const count = data[at + 6] ?? 0
        const wide = Boolean((data[after] ?? 0) & 1)
        const value = letters(data, after + 1, count, wide)
        after += 1 + count * (wide ? 2 : 1)
        return [{ sign, value }]
      }
      if (kind === 8) return [{ sign, value: data[at + 2] ? 'TRUE' : 'FALSE' }]
      if (kind === 12) return [{ sign: 'equal', value: '' }]
      if (kind === 14) return [{ sign: 'notEqual', value: ' ' }]
      return []
    })
    const isEither = (flags & 3) === 1
    const isPlain = tests.every((one) => one.sign === 'equal' && !/[*?~]/.test(one.value))
    if (!tests.length) continue
    columns.set(
      column,
      isPlain && (tests.length === 1 || isEither)
        ? `<filters${tests.some((one) => !one.value) ? ' blank="1"' : ''}>${tests
            .filter((one) => one.value)
            .map((one) => `<filter val="${escaped(one.value)}"/>`)
            .join('')}</filters>`
        : `<customFilters${isEither || tests.length < 2 ? '' : ' and="1"'}>${tests.map((one) => `<customFilter${one.sign === 'equal' ? '' : ` operator="${one.sign}"`} val="${escaped(one.value)}"/>`).join('')}</customFilters>`,
    )
  }
  for (const column of unread) columns.delete(column)
  const inside = [...columns]
    .sort(([one], [other]) => one - other)
    .map(([column, xml]) => `<filterColumn colId="${column}">${xml}</filterColumn>`)
    .join('')
  return { unread: [...unread], xml: `<autoFilter ref="${ref}">${inside}</autoFilter>` }
}

/** The filter with the columns that are filtered in ways not read here said to be so. */
export function withUnread(filter: Filter | null, unread: number[]): Filter | null {
  for (const column of unread) filter?.kept.set(column, null)
  return filter
}

/** How a sheet is guarded and printed, in the order an .xlsx has them. */
export function pageXml(entries: Entry[]): { after: string; guard: string; isFitted: boolean } {
  const find = (id: number) => entries.find((entry) => entry.id === id)
  const flag = (id: number) => find(id)?.view.getUint16(0, true) === 1
  const margin = (id: number, usual: number) => find(id)?.view.getFloat64(0, true) ?? usual
  const setup = find(0xa1)
  const secret = find(0x13)?.view.getUint16(0, true) ?? 0
  const guard = flag(0x12)
    ? `<sheetProtection${secret ? ` password="${secret.toString(16).toUpperCase().padStart(4, '0')}"` : ''} sheet="1"${flag(0x63) ? ' objects="1"' : ''}${flag(0xdd) ? ' scenarios="1"' : ''}/>`
    : ''
  const options = [
    flag(0x83) ? ' horizontalCentered="1"' : '',
    flag(0x84) ? ' verticalCentered="1"' : '',
    flag(0x2a) ? ' headings="1"' : '',
    flag(0x2b) ? ' gridLines="1"' : '',
  ].join('')
  let page = ''
  let [head, foot] = [0.3, 0.3]
  if (setup && setup.data.length >= 32) {
    const { view } = setup
    const flags = view.getUint16(10, true)
    ;[head, foot] = [view.getFloat64(16, true), view.getFloat64(24, true)]
    // With this one the file was never set up for a printer, and the rest of it says nothing.
    const isKnown = !(flags & 4)
    const [paper, scale, first, across, down] = [0, 2, 4, 6, 8].map((at) =>
      view.getUint16(at, true),
    ) as [number, number, number, number, number]
    page = `<pageSetup${isKnown && paper ? ` paperSize="${paper}"` : ''}${isKnown && scale >= 10 && scale <= 400 && scale !== 100 ? ` scale="${scale}"` : ''}${flags & 0x80 ? ` firstPageNumber="${first}"` : ''}${across === 1 ? '' : ` fitToWidth="${across}"`}${down === 1 ? '' : ` fitToHeight="${down}"`}${flags & 1 ? ' pageOrder="overThenDown"' : ''}${isKnown && !(flags & 0x40) ? ` orientation="${flags & 2 ? 'portrait' : 'landscape'}"` : ''}${flags & 8 ? ' blackAndWhite="1"' : ''}${flags & 0x80 ? ' useFirstPageNumber="1"' : ''}/>`
  }
  const said = (id: number, tag: string) => {
    const entry = find(id)
    const words = entry && entry.data.length > 3 ? wordsAt(entry, 0, true) : ''
    return words ? `<${tag}>${escaped(words)}</${tag}>` : ''
  }
  const banners = said(0x14, 'oddHeader') + said(0x15, 'oddFooter')
  const breaks = (id: number, tag: string, last: number) => {
    const entry = find(id)
    const count = entry && entry.data.length >= 2 ? entry.view.getUint16(0, true) : 0
    const each = Array.from({ length: count }, (_, at) => entry?.view.getUint16(2 + at * 6, true))
    return count
      ? `<${tag} count="${count}" manualBreakCount="${count}">${each.map((one) => `<brk id="${one}" max="${last}" man="1"/>`).join('')}</${tag}>`
      : ''
  }
  return {
    after: `${options ? `<printOptions${options}/>` : ''}<pageMargins left="${margin(0x26, 0.7)}" right="${margin(0x27, 0.7)}" top="${margin(0x28, 0.75)}" bottom="${margin(0x29, 0.75)}" header="${head}" footer="${foot}"/>${page}${banners ? `<headerFooter>${banners}</headerFooter>` : ''}${breaks(0x1b, 'rowBreaks', LAST_COLUMN)}${breaks(0x1a, 'colBreaks', LAST_ROW)}`,
    guard,
    isFitted: Boolean((find(0x81)?.view.getUint16(0, true) ?? 0) & 0x100),
  }
}

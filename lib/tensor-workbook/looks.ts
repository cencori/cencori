// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/** Gives a workbook's styles the looks its cells are dressed in, leaving those it has as they are. */

import { quotedFormat } from './formats'
import { EditError, escaped, itemsOf, withAttribute, withoutAttribute } from './write'
import { attribute } from './xml'

export type Side = 'bottom' | 'left' | 'right' | 'top'
export type Edge = { color: string | null; style: string } | null
/** What changes of a cell's look; null puts a thing back to plain. */
export type LookPatch = {
  align?: 'center' | 'left' | 'right' | null
  bold?: boolean
  border?: Partial<Record<Side, Edge>>
  color?: string | null
  fill?: string | null
  font?: string
  format?: string
  indent?: number
  italic?: boolean
  /** Back to how a new cell looks. */
  plain?: boolean
  size?: number
  strike?: boolean
  underline?: boolean
  vertical?: 'bottom' | 'center' | 'top'
  wrap?: boolean
}

/** The formats every Excel knows by number. */
const KNOWN: Record<string, number> = {
  General: 0,
  '0': 1,
  '0.00': 2,
  '#,##0': 3,
  '#,##0.00': 4,
  '0%': 9,
  '0.00%': 10,
  '0.00E+00': 11,
  '@': 49,
}
const FONT_ORDER =
  'b i strike condense extend outline shadow u vertAlign sz color name family charset scheme'.split(
    ' ',
  )
const PLAIN = '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
const color = (hex: string) => `rgb="FF${hex.replace('#', '').toUpperCase()}"`

export type Looks = {
  /** The number of the style that is this one with the change made to it. */
  patched: (style: number, patch: LookPatch) => number
  xml: () => string
}

export function looksOf(source: string): Looks {
  let xml = source
  type List = { items: string[]; isChanged: boolean; name: string }
  const listOf = (name: string, item: string): List => {
    const inside = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`).exec(xml)
    if (!inside)
      throw new EditError('This file keeps its styles in a way that cannot be changed here.')
    return { isChanged: false, items: itemsOf(inside[1] ?? '', item), name }
  }
  const styles = listOf('cellXfs', 'xf')
  let kept: { borders: List; fills: List; fonts: List } | null = null
  const lists = () => {
    kept ??= {
      borders: listOf('borders', 'border'),
      fills: listOf('fills', 'fill'),
      fonts: listOf('fonts', 'font'),
    }
    return kept
  }
  const formats = [
    ...(/<numFmts\b[^>]*>[\s\S]*?<\/numFmts>/.exec(xml)?.[0] ?? '').matchAll(/<numFmt\b[^>]*>/g),
  ].map(([tag]) => ({ code: attribute(tag, 'formatCode'), id: Number(attribute(tag, 'numFmtId')) }))
  const add = (list: List, item: string): number => {
    const known = list.items.indexOf(item)
    if (known >= 0) return known
    list.isChanged = true
    return list.items.push(item) - 1
  }
  const formatId = (asked: string): number => {
    const code = quotedFormat(asked)
    const known = KNOWN[code] ?? formats.find((one) => one.code === code)?.id
    if (known !== undefined) return known
    const id = Math.max(163, ...formats.map((one) => one.id)) + 1
    formats.push({ code, id })
    const item = `<numFmt numFmtId="${id}" formatCode="${escaped(code)}"/>`
    xml = /<numFmts\b[^>]*[^/]>/.test(xml)
      ? xml.replace(
          /<numFmts\b[^>]*>/,
          (tag) => `${withAttribute(tag, 'count', String(formats.length))}${item}`,
        )
      : xml
          .replace(/<numFmts\b[^>]*\/>/, '')
          .replace(/<styleSheet\b[^>]*>/, (tag) => `${tag}<numFmts count="1">${item}</numFmts>`)
    return id
  }
  const fontWith = (from: string, patch: LookPatch): string => {
    const held = new Map(
      [
        ...from
          .replace(/^<font\b[^>]*>|<\/font>$/g, '')
          .matchAll(/<(\w+)\b[^>]*?(?:\/>|>[\s\S]*?<\/\1>)/g),
      ].map(([all, name = '']): [string, string] => [name, all]),
    )
    const flag = (name: string, on: boolean | undefined) => {
      if (on === true) held.set(name, `<${name}/>`)
      else if (on === false) held.delete(name)
    }
    flag('b', patch.bold)
    flag('i', patch.italic)
    flag('strike', patch.strike)
    flag('u', patch.underline)
    if (patch.size) held.set('sz', `<sz val="${patch.size}"/>`)
    if (patch.color) held.set('color', `<color ${color(patch.color)}/>`)
    else if (patch.color === null) held.set('color', '<color theme="1"/>')
    if (patch.font) {
      held.set('name', `<name val="${escaped(patch.font)}"/>`)
      for (const name of ['family', 'charset', 'scheme']) held.delete(name)
    }
    const place = (name: string) => FONT_ORDER.indexOf(name) + 1 || 99
    const all = [...held].sort(([one], [other]) => place(one) - place(other))
    return `<font>${all.map(([, item]) => item).join('')}</font>`
  }
  const borderWith = (from: string, patch: NonNullable<LookPatch['border']>): string => {
    const open = /^<border\b[^>]*?(?=\/?>)/.exec(from)?.[0] ?? '<border'
    const side = (name: string): string => {
      const edge = patch[name as Side]
      if (edge === null) return `<${name}/>`
      if (edge)
        return `<${name} style="${edge.style}">${edge.color ? `<color ${color(edge.color)}/>` : '<color auto="1"/>'}</${name}>`
      return itemsOf(from, name)[0] ?? (name === 'diagonal' ? '' : `<${name}/>`)
    }
    // Older files write start and end for left and right.
    const all =
      from.includes('<start') || from.includes('<end')
        ? from.replace(/(<\/?)start\b/g, '$1left').replace(/(<\/?)end\b/g, '$1right')
        : from
    if (all !== from) return borderWith(all, patch)
    return `${open}>${['left', 'right', 'top', 'bottom', 'diagonal'].map(side).join('')}</border>`
  }
  const alignmentWith = (from: string, patch: LookPatch): string => {
    let tag = /<alignment\b[^>]*?\/?>/.exec(from)?.[0].replace(/\/?>$/, '/>') ?? '<alignment/>'
    const set = (name: string, value: string | null) => {
      tag = value === null ? withoutAttribute(tag, name) : withAttribute(tag, name, value)
    }
    if (patch.align !== undefined) set('horizontal', patch.align)
    if (patch.vertical !== undefined) set('vertical', patch.vertical)
    if (patch.wrap !== undefined) set('wrapText', patch.wrap ? '1' : null)
    if (patch.indent !== undefined) {
      set('indent', patch.indent ? String(patch.indent) : null)
      if (patch.indent && !/horizontal="(?:left|right)"/.test(tag)) set('horizontal', 'left')
    }
    return tag === '<alignment/>' ? '' : tag
  }
  const made = new Map<string, number>()
  const patched = (style: number, patch: LookPatch): number => {
    const key = `${style} ${JSON.stringify(patch)}`
    const known = made.get(key)
    if (known !== undefined) return known
    const from = patch.plain ? PLAIN : (styles.items[style] ?? styles.items[0] ?? PLAIN)
    let open = (/^<xf\b[^>]*>/.exec(from)?.[0] ?? '<xf>').replace(/\s*\/?>$/, '>')
    let inside =
      from.endsWith('/>') && !from.includes('</xf>')
        ? ''
        : from.replace(/^<xf\b[^>]*>|<\/xf>$/g, '')
    const use = (name: string, id: number, applies: string) => {
      open = withAttribute(withAttribute(open, name, String(id)), applies, '1')
    }
    const at = (name: string) => Number(attribute(open, name) ?? 0)
    if (patch.format !== undefined) use('numFmtId', formatId(patch.format), 'applyNumberFormat')
    if (
      [
        patch.bold,
        patch.italic,
        patch.strike,
        patch.underline,
        patch.size,
        patch.color,
        patch.font,
      ].some((one) => one !== undefined)
    ) {
      const { fonts } = lists()
      use(
        'fontId',
        add(fonts, fontWith(fonts.items[at('fontId')] ?? '<font/>', patch)),
        'applyFont',
      )
    }
    if (patch.fill !== undefined) {
      const { fills } = lists()
      const id = patch.fill
        ? add(
            fills,
            `<fill><patternFill patternType="solid"><fgColor ${color(patch.fill)}/><bgColor indexed="64"/></patternFill></fill>`,
          )
        : 0
      use('fillId', id, 'applyFill')
    }
    if (patch.border) {
      const { borders } = lists()
      use(
        'borderId',
        add(borders, borderWith(borders.items[at('borderId')] ?? '<border/>', patch.border)),
        'applyBorder',
      )
    }
    if ([patch.align, patch.vertical, patch.wrap, patch.indent].some((one) => one !== undefined)) {
      const tag = alignmentWith(inside, patch)
      inside = `${tag}${inside.replace(/<alignment\b[^>]*?(?:\/>|><\/alignment>)/, '')}`
      open = withAttribute(open, 'applyAlignment', '1')
    }
    const next = add(styles, inside ? `${open}${inside}</xf>` : open.replace(/>$/, '/>'))
    made.set(key, next)
    return next
  }
  return {
    patched,
    xml: () => {
      let out = xml
      for (const list of [styles, ...(kept ? Object.values(kept) : [])]) {
        if (!list.isChanged) continue
        out = out.replace(
          new RegExp(`(<${list.name}\\b[^>]*>)[\\s\\S]*?(</${list.name}>)`),
          (_, start: string, end: string) =>
            `${withAttribute(start, 'count', String(list.items.length))}${list.items.join('')}${end}`,
        )
      }
      return out
    },
  }
}

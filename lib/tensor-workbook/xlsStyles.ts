// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/**
 * The looks of an old .xls: its fonts, colours, lines and formats, read for showing and written
 * out as the styles part of an .xlsx.
 */
import type { CellLine, CellStyle } from './workbook'
import { LINES } from './workbook'
import { escaped } from './write'
import { type Entry, type Inks, Steps, wholeColor, wordsAt } from './xlsRecords'
import { indexedColor } from './xml'

/** The theme Office had when an .xls could last hold one. */
const THEME_2007 =
  'FFFFFF 000000 EEECE1 1F497D 4F81BD C0504D 9BBB59 8064A2 4BACC6 F79646 0000FF 800080'.split(' ')

export function inksOf(entries: Entry[], theme: string[] | null): Inks {
  const kept = entries.find((entry) => entry.id === 0x92)
  const palette = Array.from({ length: kept?.view.getUint16(0, true) ?? 0 }, (_, at) =>
    [0, 1, 2]
      .map((part) => (kept?.data[2 + at * 4 + part] ?? 0).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase(),
  )
  return {
    // From 64 on they are the reader's own: the ink and the paper.
    at: (index) =>
      index >= 64 || index < 0
        ? null
        : palette[index - 8]
          ? `#${palette[index - 8]}`
          : (indexedColor(index)?.toUpperCase() ?? null),
    theme: theme ?? THEME_2007,
  }
}

const KINDS =
  'none thin medium dashed dotted thick double hair mediumDashed dashDot mediumDashDot dashDotDot mediumDashDotDot slantDashDot'.split(
    ' ',
  )
const PATTERNS =
  'none solid mediumGray darkGray lightGray darkHorizontal darkVertical darkDown darkUp darkGrid darkTrellis lightHorizontal lightVertical lightDown lightUp lightGrid lightTrellis gray125 gray0625'.split(
    ' ',
  )
type Font = {
  bold: boolean
  color: string | null
  family: number
  italic: boolean
  letters: number
  name: string
  raised: number
  size: number
  strike: boolean
  underline: number
}
type Side = { color: string | null; kind: number }
type Look = {
  align: number
  bottom: Side
  diagonal: Side & { ways: number }
  face: string | null
  font: number
  format: number
  ground: string | null
  indent: number
  isCell: boolean
  isHidden: boolean
  isLocked: boolean
  left: Side
  pattern: number
  right: Side
  shrinks: boolean
  top: Side
  turn: number
  vertical: number
  wrap: boolean
}

export type OldLooks = {
  fontAt: (
    at: number,
  ) => { color: string | null; isBold: boolean; isItalic: boolean; size: number } | null
  fontXml: (at: number, tag?: string) => string
  /** A look by its number in the .xls, as numbered in the .xlsx. */
  numbered: (look: number) => number
  /** The look of a cell nobody dressed. */
  plain: number
  styles: CellStyle[]
  xml: (rules: string[]) => string
}

export function looksIn(entries: Entry[], inks: Inks): OldLooks {
  const fonts: Font[] = []
  const formats = new Map<number, string>()
  const looks: Look[] = []
  for (const entry of entries) {
    const { data, id, view } = entry
    if (id === 0x31) {
      const flags = view.getUint16(2, true)
      fonts.push({
        bold: view.getUint16(6, true) >= 600,
        color: inks.at(view.getUint16(4, true)),
        family: data[11] ?? 0,
        italic: Boolean(flags & 2),
        letters: data[12] ?? 0,
        name: wordsAt(entry, 14, false),
        raised: view.getUint16(8, true),
        size: view.getUint16(0, true) / 20 || 10,
        strike: Boolean(flags & 8),
        underline: data[10] ?? 0,
      })
    } else if (id === 0x41e) formats.set(view.getUint16(0, true), wordsAt(entry, 2, true))
    else if (id === 0xe0) {
      const flags = view.getUint16(4, true)
      const place = data[6] ?? 0
      const [lines, across, down, ground] = [
        view.getUint16(10, true),
        view.getUint16(12, true),
        view.getUint32(14, true),
        view.getUint16(18, true),
      ]
      const side = (kind: number, color: number): Side => ({
        color: inks.at(color & 127),
        kind: kind & 15,
      })
      looks.push({
        align: place & 7,
        bottom: side(lines >> 12, down >> 7),
        diagonal: { ...side(down >> 21, down >> 14), ways: across >> 14 },
        face: inks.at(ground & 127),
        font: view.getUint16(0, true),
        format: view.getUint16(2, true),
        ground: inks.at((ground >> 7) & 127),
        indent: (data[8] ?? 0) & 15,
        isCell: !(flags & 4),
        isHidden: Boolean(flags & 2),
        isLocked: Boolean(flags & 1),
        left: side(lines, across),
        pattern: down >>> 26,
        right: side(lines >> 4, across >> 7),
        shrinks: Boolean((data[8] ?? 0) & 16),
        top: side(lines >> 8, down),
        turn: data[7] ?? 0,
        vertical: (place >> 4) & 7,
        wrap: Boolean(place & 8),
      })
    }
  }
  // Since 2007 a colour the palette lacks is kept beside the look, and the nearest one in it.
  const inked = new Map<number, string>()
  for (const entry of entries) {
    if (entry.id !== 0x87d || entry.data.length < 20) continue
    const at = entry.view.getUint16(14, true)
    const look = looks[at]
    const steps = new Steps(entry, 18)
    for (let left = look ? steps.short() : 0; left > 0; left -= 1) {
      const [type, size, start] = [steps.short(), steps.short(), steps.at]
      const [kind, tint, value] = [steps.short(), steps.short(), steps.long()]
      steps.at = start + Math.max(0, size - 4)
      const color = wholeColor(kind, value, ((tint << 16) >> 16) / 32_767, inks)
      if (!color || !look) continue
      if (type === 4) look.face = color
      else if (type === 5) look.ground = color
      else if (type === 7) look.top.color = color
      else if (type === 8) look.bottom.color = color
      else if (type === 9) look.left.color = color
      else if (type === 10) look.right.color = color
      else if (type === 13) inked.set(at, color)
    }
  }

  // Font 4 is never written, and the ones after it are counted as if it were.
  const fontAt = (at: number): number => (fonts[at > 4 ? at - 1 : at] ? (at > 4 ? at - 1 : at) : 0)
  const seen = (color: string | null) => (/^#0{6}$/.test(color ?? '') ? null : color)
  const line = ({ color, kind }: Side): CellLine | undefined => {
    const known = LINES[KINDS[kind] ?? '']
    return known ? { ...known, color: seen(color) } : undefined
  }
  const styles = looks.map((look, at): CellStyle => {
    const font = fonts[fontAt(look.font)]
    const border: CellStyle['border'] = {}
    for (const side of ['bottom', 'left', 'right', 'top'] as const) {
      const made = line(look[side])
      if (made) border[side] = made
    }
    return {
      align: ([null, 'left', 'center', 'right', null, null, 'center'] as const)[look.align] ?? null,
      bold: font?.bold ?? false,
      border,
      color: seen(inked.get(at) ?? font?.color ?? null),
      fill: look.pattern === 1 ? look.face : null,
      font: font?.name.replace(/["\\;]/g, '') ?? null,
      format: formats.get(look.format) ?? look.format,
      indent: look.indent,
      italic: font?.italic ?? false,
      size: font?.size ?? 10,
      strike: font?.strike ?? false,
      underline: (font?.underline ?? 0) !== 0,
      vertical: (['top', 'center', 'bottom'] as const)[look.vertical] ?? 'bottom',
      wrap: look.wrap,
    }
  })
  const plain = Math.max(
    0,
    looks.findIndex((look) => look.isCell),
  )

  const colorXml = (tag: string, color: string | null, usual = '') =>
    color ? `<${tag} rgb="FF${color.slice(1).toUpperCase()}"/>` : usual
  const fontWith = (at: number, own: string | undefined, tag = 'font'): string => {
    const font = fonts[at]
    if (!font) return `<${tag}/>`
    const underline = { 2: 'double', 33: 'singleAccounting', 34: 'doubleAccounting' }[
      font.underline
    ]
    // The same settings, but their order and the name of the name differ inside a run of words.
    const name = `<${tag === 'rPr' ? 'rFont' : 'name'} val="${escaped(font.name)}"/>`
    return `<${tag}>${font.bold ? '<b/>' : ''}${font.italic ? '<i/>' : ''}${font.strike ? '<strike/>' : ''}${font.underline ? (underline ? `<u val="${underline}"/>` : '<u/>') : ''}${font.raised ? `<vertAlign val="${font.raised === 1 ? 'superscript' : 'subscript'}"/>` : ''}<sz val="${font.size}"/>${colorXml('color', own ?? font.color)}${name}${font.family ? `<family val="${font.family}"/>` : ''}${font.letters > 1 ? `<charset val="${font.letters}"/>` : ''}</${tag}>`
  }

  // The plain look goes first: a cell of an .xlsx that says nothing has look 0.
  const order = [
    plain,
    ...looks.flatMap((look, at) => (look.isCell && at !== plain ? [at] : [])),
  ].filter((at) => looks[at])
  const places = new Map(order.map((look, at) => [look, at]))

  const xml = (rules: string[]): string => {
    const list = (first: string[]) => {
      const known = new Map(first.map((one, at) => [one, at]))
      return {
        add: (one: string): number => {
          const at = known.get(one) ?? known.size
          known.set(one, at)
          return at
        },
        all: () => [...known.keys()],
      }
    }
    const [inkList, fills, borders] = [
      list([fontWith(fontAt(looks[plain]?.font ?? 0), inked.get(plain))]),
      list([
        '<fill><patternFill patternType="none"/></fill>',
        '<fill><patternFill patternType="gray125"/></fill>',
      ]),
      list(['<border><left/><right/><top/><bottom/><diagonal/></border>']),
    ]
    const edge = (tag: string, { color, kind }: Side) =>
      kind && KINDS[kind]
        ? `<${tag} style="${KINDS[kind]}">${colorXml('color', color, '<color auto="1"/>')}</${tag}>`
        : `<${tag}/>`
    const used = new Set<number>()
    const cells = order.map((at) => {
      const look = looks[at] as Look
      if (formats.has(look.format)) used.add(look.format)
      const pattern = PATTERNS[look.pattern] ?? 'solid'
      const fill =
        look.pattern === 0
          ? 0
          : fills.add(
              `<fill><patternFill patternType="${pattern}">${colorXml('fgColor', look.face, '<fgColor indexed="64"/>')}${colorXml('bgColor', look.ground, '<bgColor indexed="65"/>')}</patternFill></fill>`,
            )
      const { ways } = look.diagonal
      const border = borders.add(
        `<border${ways & 2 ? ' diagonalUp="1"' : ''}${ways & 1 ? ' diagonalDown="1"' : ''}>${edge('left', look.left)}${edge('right', look.right)}${edge('top', look.top)}${edge('bottom', look.bottom)}${ways ? edge('diagonal', look.diagonal) : '<diagonal/>'}</border>`,
      )
      const across = [
        '',
        'left',
        'center',
        'right',
        'fill',
        'justify',
        'centerContinuous',
        'distributed',
      ][look.align]
      const down = ['top', 'center', '', 'justify', 'distributed'][look.vertical]
      const alignment = [
        across ? ` horizontal="${across}"` : '',
        down ? ` vertical="${down}"` : '',
        look.turn ? ` textRotation="${look.turn}"` : '',
        look.wrap ? ' wrapText="1"' : '',
        look.indent ? ` indent="${look.indent}"` : '',
        look.shrinks ? ' shrinkToFit="1"' : '',
      ].join('')
      const guarded =
        look.isLocked && !look.isHidden
          ? ''
          : `<protection locked="${look.isLocked ? 1 : 0}"${look.isHidden ? ' hidden="1"' : ''}/>`
      const font = inkList.add(fontWith(fontAt(look.font), inked.get(at)))
      return `<xf numFmtId="${look.format}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"${look.format ? ' applyNumberFormat="1"' : ''}${font ? ' applyFont="1"' : ''}${fill ? ' applyFill="1"' : ''}${border ? ' applyBorder="1"' : ''}${alignment ? ' applyAlignment="1"' : ''}${guarded ? ' applyProtection="1"' : ''}>${alignment ? `<alignment${alignment}/>` : ''}${guarded}</xf>`
    })
    const group = (tag: string, all: string[]) =>
      all.length ? `<${tag} count="${all.length}">${all.join('')}</${tag}>` : ''
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${group(
      'numFmts',
      [...used].map(
        (at) => `<numFmt numFmtId="${at}" formatCode="${escaped(formats.get(at) ?? '')}"/>`,
      ),
    )}${group('fonts', inkList.all())}${group('fills', fills.all())}${group('borders', borders.all())}<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>${group('cellXfs', cells.length ? cells : ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'])}<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>${group('dxfs', rules)}</styleSheet>`
  }
  return {
    fontAt: (at) => {
      const font = fonts[fontAt(at)]
      return font
        ? { color: font.color, isBold: font.bold, isItalic: font.italic, size: font.size }
        : null
    },
    fontXml: (at, tag) => fontWith(fontAt(at), undefined, tag),
    numbered: (look) => places.get(look) ?? 0,
    plain,
    styles,
    xml,
  }
}

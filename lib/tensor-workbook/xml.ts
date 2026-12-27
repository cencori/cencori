// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/** What the readers of a workbook share: its zip, its XML, its colours, and its measures. */
import { strFromU8, unzipSync, zipSync } from 'fflate'
import { treeOf } from './tree'

/** Why a workbook could not be opened, in words for the reader. */
export class WorkbookError extends Error {
  override name = 'WorkbookError'
}

/** A file with a password, which has to be asked for. */
export class WorkbookLocked extends Error {
  override name = 'WorkbookLocked'
}

/** What a file may come to unpacked: a small zip can hold far more than the window should open. */
const MAX_UNPACKED_BYTES = 300 * 1024 * 1024
const ENTITIES: Record<string, string> = { amp: '&', apos: "'", gt: '>', lt: '<', quot: '"' }
export function decoded(text: string): string {
  const plain = text.includes('&')
    ? text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, code, name) =>
        hex
          ? String.fromCodePoint(Number.parseInt(hex, 16))
          : code
            ? String.fromCodePoint(Number(code))
            : (ENTITIES[name] ?? all),
      )
    : text
  // Excel's own way of keeping a character XML cannot: _x000D_.
  return plain.includes('_x')
    ? plain.replace(/_x([0-9A-F]{4})_/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    : plain
}

/** Made once each: a long sheet asks for the same few of every cell. */
const readers = new Map<string, RegExp>()

export function attribute(tag: string, name: string): string | null {
  const reads = readers.get(name) ?? new RegExp(`(?:^|\\s)${name}="([^"]*)"`)
  readers.set(name, reads)
  const found = reads.exec(tag)
  return found ? decoded(found[1] ?? '') : null
}

/** Some programs write every tag with a prefix (x:row); the reader below looks for them without. */
export function unprefixed(xml: string): string {
  // Its first tag says it: what follows can be megabytes.
  const prefix = /<(\w+):(?:worksheet|sst|styleSheet)\b/.exec(xml.slice(0, 20_000))?.[1]
  return prefix ? xml.replaceAll(`<${prefix}:`, '<').replaceAll(`</${prefix}:`, '</') : xml
}

export const children = (node: Element | null | undefined, name?: string): Element[] =>
  [...(node?.children ?? [])].filter((child) => !name || child.localName === name)
export const child = (node: Element | null | undefined, name: string): Element | null =>
  children(node, name)[0] ?? null
export const isOn = (node: Element | null): boolean =>
  node !== null && !['0', 'false', 'none'].includes(node.getAttribute('val') ?? '1')

/** Excel's fixed palette, colours 8 to 63, used by older files. */
const PALETTE =
  '000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333'.split(
    ' ',
  )

export const indexedColor = (at: number): string | null => {
  const hex = PALETTE[at < 8 ? at : at - 8]
  return hex ? `#${hex}` : null
}

/** A colour made lighter (above 0) or darker (below 0), as Excel's theme shades are kept. */
export function tinted(hex: string, tint: number): string {
  if (!tint) return `#${hex}`
  const [r = 0, g = 0, b = 0] = [0, 2, 4].map(
    (at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255,
  )
  const [high, low] = [Math.max(r, g, b), Math.min(r, g, b)]
  const light = (high + low) / 2
  const spread = high - low
  const saturation = spread ? spread / (1 - Math.abs(2 * light - 1)) : 0
  const hue = !spread
    ? 0
    : high === r
      ? ((g - b) / spread + 6) % 6
      : high === g
        ? (b - r) / spread + 2
        : (r - g) / spread + 4
  const next = tint < 0 ? light * (1 + tint) : light + (1 - light) * tint
  const reach = saturation * Math.min(next, 1 - next)
  const part = (offset: number) => {
    const turn = (offset + hue * 2) % 12
    const value = next - reach * Math.max(-1, Math.min(turn - 3, 9 - turn, 1))
    return Math.round(value * 255)
      .toString(16)
      .padStart(2, '0')
  }
  return `#${part(0)}${part(8)}${part(4)}`
}

export type ColorReader = (node: Element | null, isInk?: boolean) => string | null
const THEMED = 'lt1 dk1 lt2 dk2 accent1 accent2 accent3 accent4 accent5 accent6 hlink folHlink'
const OFFICE_ACCENTS = ['4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47']

/** The colours of a theme by name; Office's own where it has none. */
export function themeColors(theme: Element | null): Map<string, string> {
  const scheme = child(child(theme, 'themeElements'), 'clrScheme')
  const out = new Map<string, string>([
    ['lt1', 'FFFFFF'],
    ['dk1', '000000'],
    ...OFFICE_ACCENTS.map((hex, at): [string, string] => [`accent${at + 1}`, hex]),
  ])
  for (const name of THEMED.split(' ')) {
    const color = children(child(scheme, name))[0]
    const hex = color?.getAttribute('lastClr') ?? color?.getAttribute('val')
    if (hex && /^[0-9a-f]{6}$/i.test(hex)) out.set(name, hex)
  }
  return out
}

/** Reads a colour of the file. Plain black ink and "automatic" are null: the reader's own ink. */
export function colorReader(theme: Element | null): ColorReader {
  const named = themeColors(theme)
  // Excel counts the theme's light and dark pairs the other way round from the file.
  const themed = THEMED.split(' ').map((name) => named.get(name) ?? null)
  return (node, isInk = false) => {
    if (!node || node.getAttribute('auto') === '1') return null
    const tint = Number(node.getAttribute('tint') ?? 0)
    const at = node.getAttribute('theme')
    const hex =
      node.getAttribute('rgb')?.slice(-6) ??
      (at !== null
        ? themed[Number(at)]
        : indexedColor(Number(node.getAttribute('indexed') ?? 64))?.slice(1))
    if (!hex || !/^[0-9a-f]{6}$/i.test(hex)) return null
    if (isInk && !tint && /^0{6}$/.test(hex)) return null
    return tinted(hex, tint)
  }
}

/**
 * Excel keeps a column's width in characters of its usual font, Calibri, seven pixels each. Few
 * Macs have Calibri and what stands in for it is wider, so columns are too: else a date that fits
 * in Excel would not fit here.
 */
export const columnPixels = (width: number): number => Math.trunc((width * 7 + 5) * 1.15)
export const rowPixels = (points: number): number => Math.round((points * 4) / 3)

export type PackageLink = { id: string | null; path: string; type: string }
export type Package = {
  files: Record<string, Uint8Array>
  /** What a part points to: a sheet to its drawing, a drawing to its pictures. */
  linksOf: (path: string) => PackageLink[]
  parse: (path: string | null) => Element | null
  text: (path: string) => string | null
}

const DAMAGED = 'This Excel file could not be opened. It may be damaged.'

type Files = Record<string, Uint8Array>

/** What is known while many changes are made to one workbook: files not packed yet, and sheets read. */
let going: {
  files: WeakMap<Uint8Array, Files>
  read: WeakMap<Uint8Array, { beside?: Uint8Array; read: unknown }>
} | null = null

/**
 * Many changes to a workbook, one after another, without packing and unpacking it between: the
 * bytes each gives stand for a file not made yet, good only in here. `packed` makes the last one.
 */
export function inOneGo<T>(work: (packed: (bytes: Uint8Array) => Uint8Array) => T): T {
  const before = going
  const mine: NonNullable<typeof going> = {
    files: new WeakMap<Uint8Array, Files>(),
    read: new WeakMap(),
  }
  going = mine
  try {
    return work((bytes) => {
      const files = bytes.length ? undefined : mine.files.get(bytes)
      return files ? zipped(files) : bytes
    })
  } finally {
    going = before
  }
}

function zipped(files: Files): Uint8Array {
  // Packed lightly when long: every change makes the whole file again.
  const size = Object.values(files).reduce((sum, file) => sum + file.length, 0)
  return zipSync(files, { level: size > 2_000_000 ? 1 : 6 })
}

/** A workbook's parts as the file they make. */
export function packed(files: Files): Uint8Array {
  if (!going) return zipped(files)
  const standsFor = new Uint8Array(0)
  going.files.set(standsFor, { ...files })
  return standsFor
}

export const isUnpacked = (bytes: Uint8Array): boolean => going?.files.has(bytes) ?? false

/** What was read out of a part, while it (and the part it was read with) stays as it is. */
export function readOnce<T>(
  part: Uint8Array | undefined,
  read: () => T,
  isKept: (read: T) => boolean = () => true,
  beside?: Uint8Array,
): T {
  const known = part && going?.read.get(part)
  if (known && known.beside === beside) return known.read as T
  const out = read()
  if (part && going && isKept(out)) going.read.set(part, { beside, read: out })
  return out
}

/** Opens the zip an .xlsx is. */
export function openPackage(bytes: Uint8Array): Package {
  const known = going?.files.get(bytes)
  if (known) return packageOf(known)
  let unpacked = 0
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes, {
      filter: ({ originalSize }) => {
        unpacked += originalSize
        if (unpacked > MAX_UNPACKED_BYTES)
          throw new WorkbookError('This workbook is too large to open here.')
        return true
      },
    })
  } catch (error) {
    if (error instanceof WorkbookError) throw error
    throw new WorkbookError(DAMAGED)
  }
  going?.files.set(bytes, files)
  return packageOf(files)
}

/** The parts of a workbook, by their paths. */
export function packageOf(files: Record<string, Uint8Array>): Package {
  const text = (path: string): string | null => (files[path] ? strFromU8(files[path]) : null)
  const parse = (path: string | null): Element | null => {
    const xml = path ? text(path) : null
    return xml ? treeOf(xml) : null
  }
  const linksOf = (path: string): PackageLink[] => {
    const slash = path.lastIndexOf('/')
    const folder = path.slice(0, slash + 1)
    return children(parse(`${folder}_rels/${path.slice(slash + 1)}.rels`)).map((node) => {
      const target = node.getAttribute('Target') ?? ''
      const isOutside = node.getAttribute('TargetMode') === 'External'
      return {
        id: node.getAttribute('Id'),
        path: isOutside ? '' : resolved(folder, target),
        type: node.getAttribute('Type')?.split('/').pop() ?? '',
      }
    })
  }
  return { files, linksOf, parse, text }
}

/** A path as a part writes it (../charts/chart1.xml), from the top of the zip. */
function resolved(folder: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1)
  const out: string[] = []
  for (const step of `${folder}${target}`.split('/')) {
    if (step === '..') out.pop()
    else if (step && step !== '.') out.push(step)
  }
  return out.join('/')
}

/** The workbook's own parts: the list of sheets, and where each one is. */
export function bookOf(zip: Package): {
  book: Element
  bookPath: string
  links: PackageLink[]
  pathOf: (type: string) => string | null
  sheets: { hidden: boolean; name: string; path: string }[]
} {
  const bookPath =
    zip.linksOf('').find((link) => link.type === 'officeDocument')?.path ?? 'xl/workbook.xml'
  const book = zip.parse(bookPath)
  if (!book) throw new WorkbookError(DAMAGED)
  const links = zip.linksOf(bookPath)
  return {
    book,
    bookPath,
    links,
    pathOf: (type) => links.find((link) => link.type === type)?.path ?? null,
    sheets: children(child(book, 'sheets'), 'sheet').flatMap((node) => {
      const state = node.getAttribute('state')
      const id = [...node.attributes].find(
        (one) => one.localName === 'id' && one.name.includes(':'),
      )?.value
      const link = links.find((one) => one.id === id)
      return link?.type === 'worksheet' && zip.files[link.path]
        ? [
            {
              hidden: Boolean(state && state !== 'visible'),
              name: node.getAttribute('name') ?? 'Sheet',
              path: link.path,
            },
          ]
        : []
    }),
  }
}

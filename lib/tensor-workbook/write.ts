// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/** What the writers of a workbook share: its parts changed as text, so all they do not know stays. */
import { strToU8, zipSync } from 'fflate'
import { type Package, unprefixed } from './xml'

/** Why a change was not made, in words for the reader. */
export class EditError extends Error {
  override name = 'EditError'
}

export const LAID_OUT = 'This file is laid out in a way that cannot be changed here.'

export const escaped = (text: string): string =>
  text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the ones XML cannot hold at all
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

export const withAttribute = (tag: string, name: string, value: string): string => {
  const known = new RegExp(`(\\s${name}=")[^"]*"`)
  return known.test(tag)
    ? tag.replace(known, (_, start: string) => `${start}${escaped(value)}"`)
    : tag.replace(/\s*(\/?>)$/, (_, end: string) => ` ${name}="${escaped(value)}"${end}`)
}
export const withoutAttribute = (tag: string, name: string): string =>
  tag.replace(new RegExp(`\\s${name}="[^"]*"`), '')

/** Each of an element's kind in a stretch of XML, whole. */
export const itemsOf = (xml: string, name: string): string[] =>
  [...xml.matchAll(new RegExp(`<${name}\\b[^>]*?(?:/>|>[\\s\\S]*?</${name}>)`, 'g'))].map(
    ([all]) => all,
  )

/** The order the parts of a sheet have to be in: out of it, Excel says the file is damaged. */
const SHEET_ORDER =
  'sheetPr dimension sheetViews sheetFormatPr cols sheetData sheetCalcPr sheetProtection protectedRanges scenarios autoFilter sortState dataConsolidate customSheetViews mergeCells phoneticPr conditionalFormatting dataValidations hyperlinks printOptions pageMargins pageSetup headerFooter rowBreaks colBreaks customProperties cellWatches ignoredErrors smartTags drawing legacyDrawing legacyDrawingHF drawingHF picture oleObjects controls webPublishItems tableParts extLst'.split(
    ' ',
  )

const partOf = (name: string): RegExp => new RegExp(`<${name}\\b[^>]*?(?:/>|>[\\s\\S]*?</${name}>)`)

/** A part of a sheet as it stands, null when the sheet has none. */
export const sheetPart = (xml: string, name: string): string | null =>
  partOf(name).exec(outsideOf(xml))?.[0] ?? null

/** The sheet without its cells, blanked rather than cut so that places in it stay true. */
function outsideOf(xml: string): string {
  const open = xml.indexOf('<sheetData')
  const start = open < 0 ? -1 : xml.indexOf('>', open) + 1
  const end = xml.lastIndexOf('</sheetData>')
  return start < 0 || end < start
    ? xml
    : `${xml.slice(0, start)}${' '.repeat(end - start)}${xml.slice(end)}`
}

/** A sheet with one of its parts put in, replaced, or (when empty) taken out. */
export function withSheetPart(xml: string, name: string, part: string): string {
  const seen = outsideOf(xml)
  const known = partOf(name).exec(seen)
  if (known) return `${xml.slice(0, known.index)}${part}${xml.slice(known.index + known[0].length)}`
  if (!part) return xml
  for (const after of SHEET_ORDER.slice(SHEET_ORDER.indexOf(name) + 1)) {
    const at = seen.search(new RegExp(`<${after}\\b`))
    if (at >= 0) return `${xml.slice(0, at)}${part}${xml.slice(at)}`
  }
  const end = xml.lastIndexOf('</worksheet>')
  if (end < 0) throw new EditError(LAID_OUT)
  return `${xml.slice(0, end)}${part}${xml.slice(end)}`
}

/** A workbook's file while it is being changed. */
export type Parts = {
  bytes: () => Uint8Array
  drop: (path: string) => void
  has: (path: string) => boolean
  list: () => string[]
  put: (path: string, content: string | Uint8Array) => void
  raw: (path: string) => Uint8Array | undefined
  text: (path: string) => string
}

export function partsOf(zip: Package): Parts {
  const files: Record<string, Uint8Array> = { ...zip.files }
  const written = new Map<string, string>()
  return {
    bytes: () => {
      for (const [path, text] of written) files[path] = strToU8(text)
      // Packed lightly when long: every change makes the whole file again.
      const size = Object.values(files).reduce((sum, file) => sum + file.length, 0)
      return zipSync(files, { level: size > 2_000_000 ? 1 : 6 })
    },
    drop: (path) => {
      delete files[path]
      written.delete(path)
    },
    has: (path) => path in files || written.has(path),
    list: () => [...new Set([...Object.keys(files), ...written.keys()])],
    put: (path, content) => {
      if (typeof content === 'string') written.set(path, content)
      else {
        written.delete(path)
        files[path] = content
      }
    },
    raw: (path) => (written.has(path) ? strToU8(written.get(path) ?? '') : files[path]),
    text: (path) => written.get(path) ?? unprefixed(zip.text(path) ?? ''),
  }
}

/** Where a part keeps what it points to. */
export const relsOf = (path: string): string => {
  const slash = path.lastIndexOf('/')
  return `${path.slice(0, slash + 1)}_rels/${path.slice(slash + 1)}.rels`
}

/** Has Excel work everything out afresh as it opens the file; the order it last did it in may be wrong now. */
export function recalculated(parts: Parts, bookPath: string): void {
  let book = parts.text(bookPath)
  if (/<calcPr\b/.test(book)) {
    book = book.replace(/<calcPr\b[^>]*>/, (tag) => withAttribute(tag, 'fullCalcOnLoad', '1'))
  } else {
    // Its place is fixed: after the last of these that the file has.
    const before = ['definedNames', 'externalReferences', 'functionGroups', 'sheets']
      .map((name) => new RegExp(`<${name}\\b[^>]*>[\\s\\S]*?</${name}>`).exec(book))
      .find(Boolean)
    if (before) {
      const at = before.index + before[0].length
      book = `${book.slice(0, at)}<calcPr calcId="0" fullCalcOnLoad="1"/>${book.slice(at)}`
    }
  }
  parts.put(bookPath, book)
  const links = parts.text(relsOf(bookPath))
  const link = /<Relationship\b[^>]*\/calcChain"[^>]*>/.exec(links)?.[0]
  if (!link) return
  parts.put(relsOf(bookPath), links.replace(link, ''))
  parts.put(
    '[Content_Types].xml',
    parts.text('[Content_Types].xml').replace(/<Override\b[^>]*calcChain[^>]*>/, ''),
  )
  for (const path of parts.list()) if (/calcChain\.xml$/.test(path)) parts.drop(path)
}

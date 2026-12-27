// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/** What a sheet carries on its cells besides what they hold: notes, links, dropdowns and tables. */
import { type Area, areaOf } from './refs'
import type { Filter, Workbook } from './workbook'
import { filterOf } from './workbook'
import { itemsOf } from './write'
import { attribute, decoded, type Package, unprefixed } from './xml'

export type Note = { author: string; words: string }
export type Choice = {
  areas: Area[]
  /** Whether something else than what is listed is turned away. */
  isStrict: boolean
  /** What is chosen from: "Yes,No" in quotes, or the cells that hold it. */
  list: string
  message: string | null
}
export type Table = {
  area: Area
  filter: Filter | null
  hasHeading: boolean
  name: string
  path: string
}
export type Extras = {
  choices: Choice[]
  /** By `row:column`. A web address, or a place in the workbook starting with #. */
  links: Map<string, string>
  notes: Map<string, Note[]>
  tables: Table[]
}

const openOf = (item: string): string => /^<[^>]*>/.exec(item)?.[0] ?? ''
const wordsIn = (xml: string): string =>
  [...xml.matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)]
    .map(([, words]) => decoded(words ?? ''))
    .join('')

export function readExtras(zip: Package, path: string, source: string): Extras {
  const end = source.lastIndexOf('</sheetData>')
  const tail = unprefixed(source).slice(end < 0 ? 0 : end)
  const out: Extras = { choices: [], links: new Map(), notes: new Map(), tables: [] }
  const parts = zip.linksOf(path)
  const relations = zip.text(
    `${path.slice(0, path.lastIndexOf('/') + 1)}_rels/${path.slice(path.lastIndexOf('/') + 1)}.rels`,
  )
  for (const [tag] of tail.matchAll(/<hyperlink\b[^>]*>/g)) {
    const area = areaOf(attribute(tag, 'ref') ?? '')
    const id = /\s\w+:id="([^"]*)"/.exec(tag)?.[1]
    const relation = [...(relations ?? '').matchAll(/<Relationship\b[^>]*>/g)]
      .map(([one]) => one)
      .find((one) => id && attribute(one, 'Id') === id)
    const place = attribute(tag, 'location')
    const target = relation ? attribute(relation, 'Target') : null
    const link = target ?? (place ? `#${place}` : null)
    if (!area || !link || (area.bottom - area.top + 1) * (area.right - area.left + 1) > 10_000)
      continue
    for (let row = area.top; row <= area.bottom; row += 1)
      for (let column = area.left; column <= area.right; column += 1)
        out.links.set(`${row}:${column}`, link)
  }
  const choice = (item: string, list: string, cells: string) => {
    const tag = openOf(item)
    if (attribute(tag, 'type') !== 'list' || !list) return
    out.choices.push({
      areas: cells.split(/\s+/).flatMap((ref) => areaOf(ref) ?? []),
      isStrict:
        /\sshowErrorMessage="(?:1|true)"/.test(tag) &&
        (attribute(tag, 'errorStyle') ?? 'stop') === 'stop',
      list: decoded(list).trim(),
      message: attribute(tag, 'error'),
    })
  }
  for (const item of itemsOf(tail, 'dataValidation'))
    choice(
      item,
      /<formula1\b[^>]*>([\s\S]*?)<\/formula1>/.exec(item)?.[1] ?? '',
      attribute(openOf(item), 'sqref') ?? '',
    )
  // A list on another sheet, as Excel has kept those since 2010.
  for (const item of itemsOf(tail, 'x14:dataValidation'))
    choice(
      item,
      /<x14:formula1>\s*<xm:f>([\s\S]*?)<\/xm:f>/.exec(item)?.[1] ?? '',
      /<xm:sqref>([^<]*)/.exec(item)?.[1] ?? '',
    )
  const note = (ref: string, one: Note) => {
    const area = areaOf(ref)
    if (!area || !one.words.trim()) return
    const key = `${area.top}:${area.left}`
    out.notes.set(key, [...(out.notes.get(key) ?? []), one])
  }
  const threads = parts.filter((link) => link.type === 'threadedComment')
  const talked = new Set<string>()
  for (const { path: part } of threads) {
    const xml = zip.text(part) ?? ''
    for (const item of itemsOf(xml, 'threadedComment')) {
      const ref = attribute(openOf(item), 'ref') ?? ''
      talked.add(ref)
      note(ref, {
        author: '',
        words: decoded(/<text\b[^>]*>([\s\S]*?)<\/text>/.exec(item)?.[1] ?? ''),
      })
    }
  }
  for (const link of parts) {
    if (link.type === 'comments') {
      const xml = unprefixed(zip.text(link.path) ?? '')
      const authors = itemsOf(xml, 'author').map((one) => decoded(one.replace(/<[^>]*>/g, '')))
      for (const item of itemsOf(xml, 'comment')) {
        const ref = attribute(openOf(item), 'ref') ?? ''
        // An older copy of a conversation, kept for programs that cannot show one.
        if (talked.has(ref)) continue
        const author = authors[Number(attribute(openOf(item), 'authorId') ?? -1)] ?? ''
        const words = wordsIn(item)
        note(ref, {
          author: author.startsWith('tc=') ? '' : author,
          words:
            author && words.startsWith(`${author}:`)
              ? words.slice(author.length + 1).trim()
              : words,
        })
      }
    } else if (link.type === 'table') {
      const xml = unprefixed(zip.text(link.path) ?? '')
      const tag = /<table\b[^>]*>/.exec(xml)?.[0] ?? ''
      const area = areaOf(attribute(tag, 'ref') ?? '')
      if (!area) continue
      out.tables.push({
        area,
        filter: filterOf(itemsOf(xml, 'autoFilter')[0] ?? null),
        hasHeading: attribute(tag, 'headerRowCount') !== '0',
        name: attribute(tag, 'displayName') ?? attribute(tag, 'name') ?? '',
        path: link.path,
      })
    }
  }
  return out
}

/** What a dropdown lists; null when it cannot be told. `text` shows a cell as the sheet does. */
export function choicesOf(
  book: Workbook,
  home: string,
  list: string,
  text: (
    book: Workbook,
    cell: { style: number; value: string | number | boolean | null },
  ) => string,
): string[] | null {
  if (/^"[\s\S]*"$/.test(list))
    return list
      .slice(1, -1)
      .split(',')
      .map((one) => one.trim())
      .filter(Boolean)
  const place = /^(?:('(?:[^']|'')+'|[^!']+)!)?([$A-Z\d:]+)$/i.exec(
    book.names(list.replace(/^=/, '')),
  )
  const area = areaOf(place?.[2] ?? '')
  if (!place || !area) return null
  const name = place[1]?.replace(/^'|'$/g, '').replaceAll("''", "'") ?? home
  const sheet = book.all.find((one) => one.name.toLowerCase() === name.toLowerCase())
  if (!sheet) return null
  const out: string[] = []
  for (let row = area.top; row <= Math.min(area.bottom, sheet.rowCount); row += 1)
    for (let column = area.left; column <= Math.min(area.right, sheet.columnCount); column += 1) {
      const cell = sheet.cells.get(row)?.get(column)
      if (cell && cell.value !== null) out.push(text(book, cell))
    }
  return out
}

// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/** The names a workbook gives to its cells: the ones people make (Rate), and its tables' columns. */
import { attribute, bookOf, decoded, type Package } from './xml'

/** Puts the cells a formula's names stand for in their place. One that is not known is left as it is. */
export type Names = (formula: string) => string

/** Only a plain figure or cells pinned with $ read the same wherever they are put. */
const PINNED =
  /^(?:-?\d+(?:\.\d+)?|(?:'(?:[^']|'')+'|[\w.]+)!\$[A-Z]{1,3}\$\d+(?::\$[A-Z]{1,3}\$\d+)?)$/i

export function readNames(zip: Package): Names {
  const { bookPath, sheets } = bookOf(zip)
  const names = new Map<string, string>()
  const local = new Set<string>()
  const xml = zip.text(bookPath) ?? ''
  for (const [, tag = '', words = ''] of xml.matchAll(
    /<definedName\b([^>]*)>([\s\S]*?)<\/definedName>/g,
  )) {
    const name = attribute(tag, 'name')?.toLowerCase()
    if (!name) continue
    // A name that means one thing on one sheet and another elsewhere is not guessed at.
    if (attribute(tag, 'localSheetId') !== null) local.add(name)
    else if (PINNED.test(decoded(words).trim())) names.set(name, decoded(words).trim())
  }
  for (const name of local) names.delete(name)
  const columns = new Map<string, string>()
  for (const sheet of sheets) {
    for (const link of zip.linksOf(sheet.path)) {
      const table = link.type === 'table' ? zip.text(link.path) : null
      const tag = table ? /<table\b[^>]*>/.exec(table)?.[0] : undefined
      const place = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(attribute(tag ?? '', 'ref') ?? '')
      const name = (attribute(tag ?? '', 'displayName') ?? '').toLowerCase()
      if (!table || !tag || !place || !name) continue
      const top = Number(place[2]) + (attribute(tag, 'headerRowCount') === '0' ? 0 : 1)
      const bottom = Number(place[4]) - Number(attribute(tag, 'totalsRowCount') ?? 0)
      const home = `'${sheet.name.replaceAll("'", "''")}'!`
      const first = [...(place[1] ?? '')].reduce((sum, one) => sum * 26 + one.charCodeAt(0) - 64, 0)
      ;[...table.matchAll(/<tableColumn\b[^>]*>/g)].forEach(([column], at) => {
        let letters = ''
        for (let left = first + at; left > 0; left = Math.floor((left - 1) / 26))
          letters = String.fromCharCode(65 + ((left - 1) % 26)) + letters
        const heading = attribute(column, 'name')?.toLowerCase()
        if (heading && bottom >= top)
          columns.set(`${name}[${heading}]`, `${home}$${letters}$${top}:$${letters}$${bottom}`)
      })
    }
  }
  if (!names.size && !columns.size) return (formula) => formula
  return (formula) =>
    formula
      .split(/("(?:[^"]|"")*"|'(?:[^']|'')*'!?)/)
      .map((part, at) =>
        at % 2
          ? part
          : part
              .replace(
                /[\p{L}_][\w.]*\[[^[\]#@]+\]/gu,
                (word) => columns.get(word.toLowerCase()) ?? word,
              )
              .replace(
                /(?<![\w.!$'[\]])[\p{L}_\\][\p{L}\w.]*(?![\w(!.[:$'\]])/gu,
                (word) => names.get(word.toLowerCase()) ?? word,
              ),
      )
      .join('')
}

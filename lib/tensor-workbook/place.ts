// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/** Moves, renames and takes away the charts and pictures on a sheet. */
import type { Corner } from './drawings'
import { EditError, escaped, type Parts } from './write'

/** Where a drawing is kept: its part, and which of the things pinned there it is. */
export type Pin = { at: number; chart?: string; path: string }
export type DrawingChange =
  | { as: 'delete' }
  | { as: 'place'; from: Corner; height: number; to: Corner; width: number }
  | { as: 'title'; title: string }

const ANCHORS = /<(\w+:)?(twoCellAnchor|oneCellAnchor|absoluteAnchor)\b[^>]*>[\s\S]*?<\/\1\2>/g
const units = (pixels: number) => Math.max(0, Math.round(pixels * 9525))

export function changeDrawing(parts: Parts, pin: Pin, change: DrawingChange): void {
  if (change.as === 'title') {
    if (!pin.chart) throw new EditError('Only a chart has a title to change.')
    parts.put(pin.chart, titled(parts.text(pin.chart), change.title.trim()))
    return
  }
  let at = -1
  let isFound = false
  const xml = parts.text(pin.path).replace(ANCHORS, (all, prefix = '', kind: string) => {
    at += 1
    if (at !== pin.at) return all
    isFound = true
    if (change.as === 'delete') return ''
    const { from, height, to, width } = change
    const corner = (name: string, one: Corner) =>
      `<${prefix}${name}><${prefix}col>${one.column}</${prefix}col><${prefix}colOff>${units(one.x)}</${prefix}colOff><${prefix}row>${one.row}</${prefix}row><${prefix}rowOff>${units(one.y)}</${prefix}rowOff></${prefix}${name}>`
    const put = (xml: string, name: string, next: string) =>
      xml.replace(
        new RegExp(`<${prefix}${name}\\b[^>]*?(?:/>|>[\\s\\S]*?</${prefix}${name}>)`),
        next,
      )
    const size = `<${prefix}ext cx="${units(width)}" cy="${units(height)}"/>`
    if (kind === 'twoCellAnchor')
      return put(put(all, 'from', corner('from', from)), 'to', corner('to', to))
    if (kind === 'oneCellAnchor') return put(put(all, 'from', corner('from', from)), 'ext', size)
    // Pinned to the page and not to a cell: from here on it goes with its cells.
    return put(all, 'pos', corner('from', from))
      .replace(new RegExp(`<${prefix}ext\\b[^>]*/>`), size)
      .replaceAll(`${prefix}absoluteAnchor`, `${prefix}oneCellAnchor`)
  })
  if (!isFound) throw new EditError('That is no longer on the sheet.')
  parts.put(pin.path, xml)
}

function titled(xml: string, title: string): string {
  const root = /<(\w+:)?chartSpace\b/.exec(xml)
  if (!root) throw new EditError('The title of this kind of chart can only be changed in Excel.')
  const c = root[1] ?? ''
  const open = xml.search(new RegExp(`<${c}chart>`))
  const plot = xml.search(new RegExp(`<${c}plotArea\\b`))
  if (open < 0 || plot < open) throw new EditError('This chart’s title could not be changed.')
  const start = open + `<${c}chart>`.length
  const head = xml.slice(start, plot)
  const was = new RegExp(`<${c}title>[\\s\\S]*?</${c}title>`).exec(head)?.[0]
  let next = ''
  if (title) {
    let isSaid = false
    const kept = was?.includes(`<${c}rich>`)
      ? // Said in the first run, so that it keeps the look it had.
        was.replace(/(<(?:\w+:)?t>)[^<]*(<\/(?:\w+:)?t>)/g, (_, one: string, other: string) => {
          const words = isSaid ? '' : escaped(title)
          isSaid = true
          return `${one}${words}${other}`
        })
      : ''
    next = isSaid
      ? kept
      : `<${c}title><${c}tx><${c}rich><a:bodyPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"/><a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>${escaped(title)}</a:t></a:r></a:p></${c}rich></${c}tx><${c}overlay val="0"/></${c}title>`
  }
  const rest = (was ? head.replace(was, '') : head).replace(
    new RegExp(`<${c}autoTitleDeleted\\b[^>]*?(?:/>|></${c}autoTitleDeleted>)`),
    '',
  )
  return `${xml.slice(0, start)}${next}<${c}autoTitleDeleted val="${title ? 0 : 1}"/>${rest}${xml.slice(plot)}`
}

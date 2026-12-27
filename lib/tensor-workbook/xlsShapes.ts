// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/**
 * What lies over the cells of an old .xls: its pictures, boxes of words and the places of its
 * charts. They are kept in the nested records every Office program of the time shared.
 */
import { unzlibSync } from 'fflate'
import { type Entry, letters } from './xlsRecords'

/** A place on a sheet: a cell, and how far across and down it, as shares of its size. */
export type Spot = { across: number; column: number; down: number; row: number }
export type Picture = { bytes: Uint8Array; type: string }
export type Shape = {
  /** Its place in a group of shapes, in shares of the group's box. */
  box: { height: number; width: number; x: number; y: number } | null
  fill: string | null
  from: Spot
  isHidden: boolean
  isTurned: { across: boolean; down: boolean }
  kind: number
  label: string
  line: string | null
  /** The object the sheet keeps beside it: 5 a chart, 8 a picture, 25 a note on a cell. */
  object: { id: number; kind: number } | null
  /** Counted from 1 in the workbook's own list of them. */
  picture: number
  text: string
  to: Spot
  turn: number
}

type Part = { data: Uint8Array; inside: Part[]; instance: number; kind: number }

/** The nested records in a run of bytes. One cut short at the end is left out. */
function partsIn(data: Uint8Array): Part[] {
  const out: Part[] = []
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  for (let at = 0; at + 8 <= data.length; ) {
    const head = view.getUint16(at, true)
    const [kind, size] = [view.getUint16(at + 2, true), view.getUint32(at + 4, true)]
    if (kind < 0xf000) break
    const inside = data.subarray(at + 8, Math.min(data.length, at + 8 + size))
    out.push({
      data: inside,
      inside: (head & 15) === 15 ? partsIn(inside) : [],
      instance: head >> 4,
      kind,
    })
    at += 8 + size
  }
  return out
}

const find = (parts: Part[], kind: number): Part | undefined =>
  parts.find((part) => part.kind === kind)

export function together(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** A picture kept without the heading a .bmp file has, given one. */
function bitmap(data: Uint8Array): Uint8Array {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const head = view.getUint32(0, true)
  const [bits, packing, used] = [
    view.getUint16(14, true),
    head >= 20 ? view.getUint32(16, true) : 0,
    head >= 36 ? view.getUint32(32, true) : 0,
  ]
  const colors = bits <= 8 ? used || 2 ** bits : used
  const start = 14 + head + colors * (head === 12 ? 3 : 4) + (packing === 3 && head === 40 ? 12 : 0)
  const out = new Uint8Array(14 + data.length)
  const to = new DataView(out.buffer)
  out.set([0x42, 0x4d])
  to.setUint32(2, out.length, true)
  to.setUint32(10, start, true)
  out.set(data, 14)
  return out
}

/** A drawing from the clipboard of older Windows, with the heading a .wmf file needs. */
function placeable(data: Uint8Array, box: number[]): Uint8Array {
  const out = new Uint8Array(22 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, 0x9ac6cdd7, true)
  const [left = 0, top = 0, right = 0, bottom = 0] = box
  for (const [at, one] of [left, top, right, bottom].entries())
    view.setInt16(6 + at * 2, Math.max(-32_768, Math.min(32_767, Math.round(one))), true)
  view.setUint16(14, 1440, true)
  let sum = 0
  for (let at = 0; at < 20; at += 2) sum ^= view.getUint16(at, true)
  view.setUint16(20, sum, true)
  out.set(data, 22)
  return out
}

/** The workbook's pictures, null for one kept in a way that cannot be read. */
export function picturesIn(data: Uint8Array): (Picture | null)[] {
  const store = find(find(partsIn(data), 0xf000)?.inside ?? [], 0xf001)
  // The list opens each entry with a heading of its own, which has the picture inside it.
  return (store ? entriesIn(store.data) : []).map(({ data, instance, kind }) => {
    try {
      return pictureOf(data, instance, kind)
    } catch {
      return null
    }
  })
}

function entriesIn(data: Uint8Array): Part[] {
  return partsIn(data).map((part) => {
    if (part.kind !== 0xf007 || part.data.length < 36) return part
    const inside = partsIn(part.data.subarray(36 + (part.data[33] ?? 0)))[0]
    return inside ?? { data: new Uint8Array(), inside: [], instance: 0, kind: 0 }
  })
}

function pictureOf(data: Uint8Array, instance: number, kind: number): Picture | null {
  const names = instance & 1 ? 32 : 16
  const types: Record<number, string> = {
    61469: 'jpeg',
    61470: 'png',
    61471: 'bmp',
    61481: 'tiff',
    61482: 'jpeg',
  }
  const type = types[kind]
  if (type) {
    const bytes = data.slice(names + 1)
    return { bytes: type === 'bmp' ? bitmap(bytes) : bytes, type }
  }
  if (kind !== 0xf01a && kind !== 0xf01b) return null
  const view = new DataView(data.buffer, data.byteOffset + names, data.byteLength - names)
  const kept = data.subarray(names + 34)
  const bytes = view.getUint8(32) === 0 ? unzlibSync(kept) : kept.slice()
  if (kind === 0xf01a) return { bytes, type: 'emf' }
  const [width, height] = [view.getInt32(20, true) / 635, view.getInt32(24, true) / 635]
  return { bytes: placeable(bytes, [0, 0, width, height]), type: 'wmf' }
}

type Settings = {
  flags: (at: number, bit: number) => boolean | null
  number: (at: number) => number | null
  words: (at: number) => string
}

/** A shape's settings, by number: many of them are only there when they are not the usual. */
function settingsOf(parts: Part[]): Settings {
  const numbers = new Map<number, number>()
  const words = new Map<number, string>()
  for (const { data, instance, kind } of parts) {
    if (kind !== 0xf00b && kind !== 0xf121 && kind !== 0xf122) continue
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    let long = instance * 6
    for (let at = 0; at < instance && at * 6 + 6 <= data.length; at += 1) {
      const [id, value] = [view.getUint16(at * 6, true), view.getUint32(at * 6 + 2, true)]
      numbers.set(id & 0x3fff, value)
      if (!(id & 0x8000)) continue
      words.set(
        id & 0x3fff,
        letters(data, long, Math.floor(value / 2), true).replace(/\0[\s\S]*$/, ''),
      )
      long += value
    }
  }
  return {
    // A yes or no has another beside it, sixteen places up, saying whether it is meant.
    flags: (at, bit) => {
      const value = numbers.get(at)
      return value === undefined || !(value & (bit << 16)) ? null : Boolean(value & bit)
    },
    number: (at) => numbers.get(at) ?? null,
    words: (at) => words.get(at) ?? '',
  }
}

export type SheetShapes = {
  /** The records of each chart, by the id of the object it belongs to. */
  charts: Map<number, Entry[]>
  shapes: Shape[]
}

/** What lies over a sheet, from the records between its start and its end. */
export function shapesIn(entries: Entry[], colorOf: (kept: number) => string | null): SheetShapes {
  const charts = new Map<number, Entry[]>()
  const drawn: Uint8Array[] = []
  const objects: { id: number; kind: number }[] = []
  const texts: string[] = []
  let depth = 0
  let chart: Entry[] | null = null
  let after: 'drawing' | 'other' | { left: number; parts: string[] } = 'other'
  for (const entry of entries) {
    const { data, id, view } = entry
    if (id === 0x809) {
      depth += 1
      if (depth === 2) {
        chart = []
        charts.set(objects.at(-1)?.id ?? 0, chart)
      }
      continue
    }
    if (id === 0x0a) {
      depth -= 1
      if (depth < 2) chart = null
      continue
    }
    if (chart) {
      chart.push(entry)
      continue
    }
    if (id === 0xec) {
      drawn.push(data)
      after = 'drawing'
    } else if (id === 0x5d) {
      if (data.length >= 8)
        objects.push({ id: view.getUint16(6, true), kind: view.getUint16(4, true) })
      after = 'drawing'
    } else if (id === 0x1b6) {
      after = { left: view.getUint16(10, true), parts: [] }
      texts.push('')
    } else if (id === 0x3c) {
      if (typeof after === 'object' && after.left > 0) {
        const wide = Boolean((data[0] ?? 0) & 1)
        const count = Math.min(after.left, Math.floor((data.length - 1) / (wide ? 2 : 1)))
        after.parts.push(letters(data, 1, count, wide))
        after.left -= count
        texts[texts.length - 1] = after.parts.join('')
        // The looks of its letters come next, in a record like this one.
      } else if (typeof after === 'object') after = 'drawing'
      else if (after === 'drawing') drawn.push(data)
    } else after = 'other'
  }

  const shapes: Shape[] = []
  let [object, text] = [0, 0]
  const walk = (
    parts: Part[],
    group: { from: Spot; to: Spot } | null,
    box: Box | null,
    space: number[] | null,
  ) => {
    let [mine, own, inner] = [group, box, space]
    for (const [at, part] of parts.entries()) {
      if (part.kind === 0xf003) {
        walk(part.inside, mine, own, inner)
        continue
      }
      if (part.kind !== 0xf004) continue
      const shape = readShape(part, mine, own, inner)
      // The first in a group is the group itself: where it is, and how its inside is measured.
      const measure = find(part.inside, 0xf009)
      if (measure && at === 0) {
        const view = new DataView(measure.data.buffer, measure.data.byteOffset, measure.data.length)
        if (shape) {
          mine = { from: shape.from, to: shape.to }
          own = shape.box ?? { height: 1, width: 1, x: 0, y: 0 }
          inner = [0, 4, 8, 12].map((by) => view.getInt32(by, true))
        }
      } else if (shape) shapes.push(shape)
    }
  }
  const readShape = (
    part: Part,
    group: { from: Spot; to: Spot } | null,
    within: Box | null,
    space: number[] | null,
  ): Shape | null => {
    const about = find(part.inside, 0xf00a)
    const held = find(part.inside, 0xf011) ? (objects[object++] ?? null) : null
    const said = find(part.inside, 0xf00d) ? (texts[text++] ?? '') : ''
    if (!about) return null
    const flags = new DataView(
      about.data.buffer,
      about.data.byteOffset,
      about.data.length,
    ).getUint32(4, true)
    const set = settingsOf(part.inside)
    const anchor = find(part.inside, 0xf010)?.data
    const child = find(part.inside, 0xf00f)?.data
    let [from, to, box]: [Spot | null, Spot | null, Box | null] = [null, null, null]
    if (anchor && anchor.length >= 18) {
      const view = new DataView(anchor.buffer, anchor.byteOffset, anchor.length)
      const spot = (at: number): Spot => ({
        across: Math.min(1, view.getUint16(at + 2, true) / 1024),
        column: view.getUint16(at, true),
        down: Math.min(1, view.getUint16(at + 6, true) / 256),
        row: view.getUint16(at + 4, true),
      })
      ;[from, to] = [spot(2), spot(10)]
    } else if (child && child.length >= 16 && group && within && space) {
      const view = new DataView(child.buffer, child.byteOffset, child.length)
      const [left = 0, top = 0, right = 1, bottom = 1] = space
      const [a, b, c, d] = [0, 4, 8, 12].map((at) => view.getInt32(at, true)) as [
        number,
        number,
        number,
        number,
      ]
      const [wide, tall] = [right - left || 1, bottom - top || 1]
      ;[from, to] = [group.from, group.to]
      box = {
        height: (Math.abs(d - b) / tall) * within.height,
        width: (Math.abs(c - a) / wide) * within.width,
        x: within.x + ((Math.min(a, c) - left) / wide) * within.width,
        y: within.y + ((Math.min(b, d) - top) / tall) * within.height,
      }
    }
    if (!from || !to || flags & 8) return null
    const kind = about.instance
    const isPicture = kind === 75
    const usualFill = kind === 20 || isPicture ? null : '#FFFFFF'
    const isFilled = set.flags(0x1bf, 0x10) ?? usualFill !== null
    const isLined = set.flags(0x1ff, 8) ?? !isPicture
    const colorAt = (at: number, usual: string | null) => {
      const value = set.number(at)
      return value === null ? usual : (colorOf(value) ?? usual)
    }
    const turn = (set.number(4) ?? 0) | 0
    return {
      box,
      fill: isFilled ? colorAt(0x181, usualFill ?? '#FFFFFF') : null,
      from,
      isHidden: set.flags(0x3bf, 2) ?? false,
      isTurned: { across: Boolean(flags & 0x40), down: Boolean(flags & 0x80) },
      kind,
      label: set.words(0x381) || set.words(0x380),
      line: isLined ? colorAt(0x1c0, '#000000') : null,
      object: held,
      picture: isPicture || set.number(0x104) ? (set.number(0x104) ?? 0) : 0,
      text: said.replace(/\r\n?/g, '\n'),
      to,
      turn: turn / 65_536,
    }
  }
  const all = partsIn(together(drawn))
  for (const part of all) {
    const top = part.kind === 0xf002 ? part.inside : [part]
    for (const one of top) {
      if (one.kind === 0xf003) walk(one.inside, null, null, null)
      else if (one.kind === 0xf004) walk([one], null, null, null)
    }
  }
  return { charts, shapes }
}
type Box = { height: number; width: number; x: number; y: number }

// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/** The records an old .xls is made of, and what the readers of them share: words, numbers, formulas. */
import { columnName } from './calc'
import { XLS_FUNCTIONS } from './xlsFunctions'
import { tinted } from './xml'

export type Entry = { at: number; data: Uint8Array; id: number; view: DataView }

export const ERRORS: Record<number, string> = {
  0: '#NULL!',
  7: '#DIV/0!',
  15: '#VALUE!',
  23: '#REF!',
  29: '#NAME?',
  36: '#NUM!',
  42: '#N/A',
}
export const CONTINUE = 0x3c

export function entriesOf(stream: Uint8Array): Entry[] {
  const out: Entry[] = []
  const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength)
  for (let at = 0; at + 4 <= stream.length; ) {
    const [id, size] = [view.getUint16(at, true), view.getUint16(at + 2, true)]
    const data = stream.subarray(at + 4, at + 4 + size)
    out.push({ at, data, id, view: new DataView(data.buffer, data.byteOffset, data.byteLength) })
    at += 4 + size
  }
  return out
}

const latin = (bytes: Uint8Array): string => String.fromCharCode(...bytes)
/** Words of `count` letters, one byte or two each. */
export function letters(data: Uint8Array, at: number, count: number, wide: boolean): string {
  if (!wide) return latin(data.subarray(at, at + count))
  let out = ''
  for (let index = 0; index < count; index += 1) {
    out += String.fromCharCode((data[at + index * 2] ?? 0) | ((data[at + index * 2 + 1] ?? 0) << 8))
  }
  return out
}
/** Words that say their own length, in one byte or two. */
export function wordsAt(entry: Entry, at: number, long: boolean): string {
  const count = long ? entry.view.getUint16(at, true) : entry.view.getUint8(at)
  const flags = entry.data[at + (long ? 2 : 1)] ?? 0
  const start = at + (long ? 3 : 2) + (flags & 8 ? 2 : 0) + (flags & 4 ? 4 : 0)
  return letters(entry.data, start, count, Boolean(flags & 1))
}

/** A number kept in four bytes: a whole one or the top half of a fraction, maybe a hundredth of it. */
export function shortNumber(raw: number): number {
  let value: number
  if (raw & 2) value = raw >> 2
  else {
    const view = new DataView(new ArrayBuffer(8))
    view.setInt32(0, raw & ~3)
    value = view.getFloat64(0)
  }
  return raw & 1 ? value / 100 : value
}

const BINARY = ['+', '-', '*', '/', '^', '&', '<', '<=', '=', '>=', '>', '<>', ' ', ',', ':']
const STRENGTH = [3, 3, 4, 4, 5, 2, 1, 1, 1, 1, 1, 1, 8, 7, 9]

/** What a formula's words are found in: the names cells are given, and the sheets it may point to. */
export type FormulaBook = {
  /** A name kept outside the workbook: EDATE and the other functions that were once added in. */
  addedAt?: (index: number, name: number) => string | null
  names: string[]
  /** The sheet, or run of sheets (Jan:Dec), a formula points to by number. */
  sheetAt: (index: number) => string | null
}

/**
 * A formula's words, from the order Excel works it out in. Null when it uses something not read
 * here (a link to another workbook, an array typed in it): its figure is shown all the same.
 */
export function formulaWords(
  data: Uint8Array,
  from: number,
  length: number,
  place: { column: number; row: number },
  book: FormulaBook,
): string | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const stack: { strength: number; text: string }[] = []
  const push = (text: string, strength = 10) => stack.push({ strength, text })
  const pop = () => stack.pop() ?? { strength: 10, text: '' }
  const held = (one: { strength: number; text: string }, strength: number) =>
    one.strength < strength ? `(${one.text})` : one.text
  /** A cell; `shared` ones are kept as steps from the cell that holds the formula. */
  const cell = (row: number, column: number, shared: boolean): string => {
    const [rowSteps, columnSteps] = [column & 0x8000, column & 0x4000]
    let [r, c] = [row, column & 0xff]
    if (shared && rowSteps) r = (row + place.row) & 0xffff
    if (shared && columnSteps) c = (c + place.column) & 0xff
    return `${columnSteps ? '' : '$'}${columnName(c)}${rowSteps ? '' : '$'}${r + 1}`
  }
  const area = (at: number, shared: boolean): string => {
    const [top, bottom] = [view.getUint16(at, true), view.getUint16(at + 2, true)]
    const [left, right] = [view.getUint16(at + 4, true), view.getUint16(at + 6, true)]
    if (top === 0 && bottom === 0xffff && !shared) {
      const pin = (column: number) => `${column & 0x4000 ? '' : '$'}${columnName(column & 0xff)}`
      return `${pin(left)}:${pin(right)}`
    }
    if ((left & 0xff) === 0 && (right & 0xff) === 0xff && !shared) {
      const pin = (row: number, column: number) => `${column & 0x8000 ? '' : '$'}${row + 1}`
      return `${pin(top, left)}:${pin(bottom, right)}`
    }
    return `${cell(top, left, shared)}:${cell(bottom, right, shared)}`
  }
  const called = (name: string, count: number) => {
    const given = stack.splice(Math.max(0, stack.length - count)).map((one) => one.text)
    push(`${name}(${given.join(',')})`)
  }
  let at = from
  const end = from + length
  while (at < end) {
    const token = data[at] ?? 0
    at += 1
    // A token that gives a value comes in three classes that read the same.
    const kind = token >= 0x40 ? 0x20 | (token & 0x1f) : token
    if (kind >= 0x03 && kind <= 0x11) {
      const strength = STRENGTH[kind - 3] ?? 1
      const [right, left] = [pop(), pop()]
      push(`${held(left, strength)}${BINARY[kind - 3]}${held(right, strength + 1)}`, strength)
    } else if (kind === 0x12) push(`+${held(pop(), 6)}`, 6)
    else if (kind === 0x13) push(`-${held(pop(), 6)}`, 6)
    else if (kind === 0x14) push(`${held(pop(), 6)}%`, 6)
    else if (kind === 0x15) push(`(${pop().text})`)
    else if (kind === 0x16) push('')
    else if (kind === 0x17) {
      const [count, wide] = [data[at] ?? 0, Boolean((data[at + 1] ?? 0) & 1)]
      push(`"${letters(data, at + 2, count, wide).replaceAll('"', '""')}"`)
      at += 2 + count * (wide ? 2 : 1)
    } else if (kind === 0x19) {
      const flags = data[at] ?? 0
      if (flags & 0x10) called('SUM', 1)
      at += flags & 4 ? 3 + (view.getUint16(at + 1, true) + 1) * 2 : 3
    } else if (kind === 0x1c) push(ERRORS[data[at++] ?? 0] ?? '#N/A')
    else if (kind === 0x1d) push(data[at++] ? 'TRUE' : 'FALSE')
    else if (kind === 0x1e) {
      push(String(view.getUint16(at, true)))
      at += 2
    } else if (kind === 0x1f) {
      push(String(view.getFloat64(at, true)))
      at += 8
    } else if (kind === 0x21 || kind === 0x22) {
      const varies = kind === 0x22
      const count = varies ? (data[at] ?? 0) & 0x7f : 0
      const id = view.getUint16(at + (varies ? 1 : 0), true) & 0x7fff
      at += varies ? 3 : 2
      const known = XLS_FUNCTIONS.get(id)
      // An added-in function names itself as its first value.
      if (id === 255) {
        const given = stack.splice(Math.max(0, stack.length - count)).map((one) => one.text)
        push(`${given[0]?.replace(/^_xlfn\./, '')}(${given.slice(1).join(',')})`)
      } else if (!known || (!varies && known.takes === null)) return null
      else called(known.name, varies ? count : (known.takes ?? 0))
    } else if (kind === 0x23) {
      const name = book.names[view.getUint16(at, true) - 1]
      if (!name) return null
      push(name)
      at += 4
    } else if (kind === 0x24 || kind === 0x2c) {
      push(cell(view.getUint16(at, true), view.getUint16(at + 2, true), kind === 0x2c))
      at += 4
    } else if (kind === 0x25 || kind === 0x2d) {
      push(area(at, kind === 0x2d))
      at += 8
    } else if (kind >= 0x26 && kind <= 0x28) at += 6
    else if (kind === 0x29) at += 2
    else if (kind === 0x39) {
      const name = book.addedAt?.(view.getUint16(at, true), view.getUint16(at + 2, true))
      if (!name) return null
      push(name)
      at += 6
    } else if (kind === 0x3a || kind === 0x3b) {
      const sheet = book.sheetAt(view.getUint16(at, true))
      if (sheet === null) return null
      const name = /^[A-Za-z_][\w.]*$/.test(sheet) ? sheet : `'${sheet.replaceAll("'", "''")}'`
      push(
        `${name}!${kind === 0x3a ? cell(view.getUint16(at + 2, true), view.getUint16(at + 4, true), false) : area(at + 2, false)}`,
      )
      at += kind === 0x3a ? 6 : 10
    } else if (kind === 0x2a || kind === 0x2b) {
      push('#REF!')
      at += kind === 0x2a ? 4 : 8
    } else if (kind === 0x3c || kind === 0x3d) {
      push('#REF!')
      at += kind === 0x3c ? 6 : 10
    } else return null
  }
  return stack.length === 1 ? `=${stack[0]?.text}` : null
}

/** Steps through a record whose parts have no fixed place, as each follows the one before. */
export class Steps {
  constructor(
    private entry: Pick<Entry, 'data' | 'view'>,
    public at: number,
  ) {}
  byte = (): number => this.entry.data[this.at++] ?? 0
  short = (): number => {
    this.at += 2
    return this.at <= this.entry.data.length ? this.entry.view.getUint16(this.at - 2, true) : 0
  }
  long = (): number => {
    this.at += 4
    return this.at <= this.entry.data.length ? this.entry.view.getUint32(this.at - 4, true) : 0
  }
  figure = (): number => {
    this.at += 8
    return this.at <= this.entry.data.length ? this.entry.view.getFloat64(this.at - 8, true) : 0
  }
  /** Words that say their length first, in two bytes, and then whether they are wide. */
  words = (): string => {
    const count = this.short()
    const wide = Boolean(this.byte() & 1)
    const out = letters(this.entry.data, this.at, count, wide)
    this.at += count * (wide ? 2 : 1)
    return out
  }
}

/** The colours of a file: by their number in its palette, and by their place in its theme. */
export type Inks = { at: (index: number) => string | null; theme: string[] }
/** A colour kept whole: its kind (1 from the palette, 2 its own, 3 the theme's), value and tint. */
export function wholeColor(kind: number, value: number, tint: number, inks: Inks): string | null {
  const base =
    kind === 1
      ? inks.at(value)?.slice(1)
      : kind === 2
        ? [0, 8, 16].map((by) => ((value >>> by) & 255).toString(16).padStart(2, '0')).join('')
        : kind === 3
          ? inks.theme[value]
          : null
  return base ? tinted(base, tint).toUpperCase() : null
}

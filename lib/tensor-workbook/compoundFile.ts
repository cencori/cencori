// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/**
 * The container Office used before .xlsx, and still wraps a file with a password in: a small file
 * system of its own, with a table saying which sector follows which. Gives its streams by name,
 * or null when the bytes are not one.
 */
export function readCompoundFile(bytes: Uint8Array): Map<string, Uint8Array> | null {
  const found = piecesOf(bytes)
  if (!found) return null
  return new Map(
    [...found].map(([name, { length, pieces }]) => [name, joined(pieces).subarray(0, length)]),
  )
}

/** Each stream by name, as the pieces of the file it lies in. */
function piecesOf(bytes: Uint8Array): Map<string, { length: number; pieces: Uint8Array[] }> | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 512 || view.getUint32(0) !== 0xd0cf11e0) return null
  const size = 1 << view.getUint16(30, true)
  const smallSize = 1 << view.getUint16(32, true)
  if (size < 512 || size > 4096 || smallSize !== 64) return null
  const limit = Math.ceil(bytes.length / size) + 1
  const sectorAt = (sector: number) => (sector + 1) * size
  const word = (at: number) => (at + 4 <= bytes.length ? view.getUint32(at, true) : 0xfffffffe)

  // Which sectors hold the table: the first 109 are listed in the header, the rest in a chain.
  const tableSectors: number[] = []
  for (let index = 0; index < 109; index += 1) tableSectors.push(word(76 + index * 4))
  let more = word(68)
  for (let turn = 0; more < 0xfffffffa && turn < limit; turn += 1) {
    const at = sectorAt(more)
    for (let index = 0; index < size / 4 - 1; index += 1) tableSectors.push(word(at + index * 4))
    more = word(at + size - 4)
  }
  const next = (sector: number): number => {
    const table = tableSectors[Math.floor(sector / (size / 4))]
    return table === undefined || table >= 0xfffffffa
      ? 0xfffffffe
      : word(sectorAt(table) + (sector % (size / 4)) * 4)
  }
  const sectorsFrom = (first: number): Uint8Array[] => {
    const parts: Uint8Array[] = []
    let sector = first
    for (let turn = 0; sector < 0xfffffffa && turn < limit; turn += 1) {
      parts.push(bytes.subarray(sectorAt(sector), sectorAt(sector) + size))
      sector = next(sector)
    }
    return parts
  }
  const chain = (first: number): Uint8Array => joined(sectorsFrom(first))

  const directory = chain(word(48))
  const entries = new DataView(directory.buffer, directory.byteOffset, directory.byteLength)
  const smallTable = chain(word(60))
  const smallLinks = new DataView(smallTable.buffer, smallTable.byteOffset, smallTable.byteLength)
  let small: Uint8Array[] | null = null
  const streams = new Map<string, { length: number; pieces: Uint8Array[] }>()
  for (let at = 0; at + 128 <= directory.length; at += 128) {
    const kind = directory[at + 66]
    if (kind !== 2 && kind !== 5) continue
    const first = entries.getUint32(at + 116, true)
    const length = entries.getUint32(at + 120, true)
    if (kind === 5) {
      small = sectorsFrom(first)
      continue
    }
    let name = ''
    for (
      let index = 0;
      index < entries.getUint16(at + 64, true) / 2 - 1 && index < 32;
      index += 1
    ) {
      name += String.fromCharCode(entries.getUint16(at + index * 2, true))
    }
    if (length >= word(56) || !small) {
      streams.set(name, { length, pieces: sectorsFrom(first) })
      continue
    }
    const parts: Uint8Array[] = []
    let sector = first
    for (let turn = 0; sector < 0xfffffffa && turn <= length / smallSize; turn += 1) {
      const at = sector * smallSize
      const held = small[Math.floor(at / size)]
      if (held) parts.push(held.subarray(at % size, (at % size) + smallSize))
      sector =
        sector * 4 + 4 <= smallTable.length ? smallLinks.getUint32(sector * 4, true) : 0xfffffffe
    }
    streams.set(name, { length, pieces: parts })
  }
  return streams
}

function joined(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/**
 * The same file with one of its streams changed for another of the same length, where it lies.
 * Null when it has no such stream, or the lengths differ.
 */
export function withStream(
  bytes: Uint8Array,
  name: string,
  data: Uint8Array,
): Uint8Array<ArrayBuffer> | null {
  const out = new Uint8Array(bytes)
  const places = placesOf(bytes, name)
  if (!places || places.reduce((sum, one) => sum + one.length, 0) !== data.length) return null
  let from = 0
  for (const { at, length } of places) {
    out.set(data.subarray(from, from + length), at)
    from += length
  }
  return out
}

/** Where in the file a stream's pieces lie: each is a view onto it. */
function placesOf(bytes: Uint8Array, name: string): { at: number; length: number }[] | null {
  const found = piecesOf(bytes)?.get(name)
  if (!found) return null
  const { length, pieces } = found
  const out: { at: number; length: number }[] = []
  let left = length
  for (const piece of pieces) {
    if (left <= 0) break
    const size = Math.min(left, piece.length)
    out.push({ at: piece.byteOffset - bytes.byteOffset, length: size })
    left -= size
  }
  return left > 0 ? null : out
}

const SECTOR = 512
const SMALL = 64
/** Streams shorter than this are kept in the small sectors. */
const SMALL_LIMIT = 4096
const END = 0xfffffffe
const FREE = 0xffffffff

type Node = { data: Uint8Array | null; inside: Node[]; name: string }

/** Makes such a file. A stream inside a folder is named with its path: `Folder/Stream`. */
export function writeCompoundFile(streams: Map<string, Uint8Array>): Uint8Array<ArrayBuffer> {
  const root: Node = { data: null, inside: [], name: 'Root Entry' }
  for (const [path, data] of streams) {
    let folder = root
    const steps = path.split('/')
    const name = steps.pop() ?? ''
    for (const step of steps) {
      let next = folder.inside.find((one) => one.name === step)
      if (!next) {
        next = { data: null, inside: [], name: step }
        folder.inside.push(next)
      }
      folder = next
    }
    folder.inside.push({ data, inside: [], name })
  }

  const sectors: Uint8Array[] = []
  const table: number[] = []
  /** Puts bytes into sectors of their own, one after the other, and says which is the first. */
  const placed = (data: Uint8Array): number => {
    if (!data.length) return END
    const first = sectors.length
    for (let at = 0; at < data.length; at += SECTOR) {
      const sector = new Uint8Array(SECTOR)
      sector.set(data.subarray(at, at + SECTOR))
      sectors.push(sector)
      table.push(at + SECTOR < data.length ? sectors.length : END)
    }
    return first
  }
  const small: Uint8Array[] = []
  const smallTable: number[] = []
  const placedSmall = (data: Uint8Array): number => {
    if (!data.length) return END
    const first = small.length
    for (let at = 0; at < data.length; at += SMALL) {
      const piece = new Uint8Array(SMALL)
      piece.set(data.subarray(at, at + SMALL))
      small.push(piece)
      smallTable.push(at + SMALL < data.length ? small.length : END)
    }
    return first
  }

  // The folders' entries, each folder's own in a tree kept in order of length, then of letters.
  const nodes: Node[] = [root]
  const links = new Map<Node, { black: boolean; child: number; left: number; right: number }>()
  const linkOf = (node: Node) => {
    const known = links.get(node) ?? { black: true, child: FREE, left: FREE, right: FREE }
    links.set(node, known)
    return known
  }
  for (let at = 0; at < nodes.length; at += 1) {
    const folder = nodes[at] as Node
    if (!folder.inside.length) continue
    const sorted = [...folder.inside].sort(
      (a, b) =>
        a.name.length - b.name.length || (a.name.toUpperCase() < b.name.toUpperCase() ? -1 : 1),
    )
    const start = nodes.length
    nodes.push(...sorted)
    const deepest = Math.floor(Math.log2(sorted.length))
    const isFull = 2 ** (deepest + 1) - 1 === sorted.length
    const tree = (from: number, to: number, depth: number): number => {
      if (from >= to) return FREE
      const middle = (from + to) >> 1
      const link = linkOf(sorted[middle] as Node)
      link.black = depth < deepest || isFull || depth === 0
      link.left = tree(from, middle, depth + 1)
      link.right = tree(middle + 1, to, depth + 1)
      return start + middle
    }
    linkOf(folder).child = tree(0, sorted.length, 0)
  }
  const directory = new Uint8Array(Math.ceil(nodes.length / 4) * SECTOR)
  const entries = new DataView(directory.buffer)
  const starts = new Map<Node, number>()
  for (const node of nodes) {
    if (node.data)
      starts.set(node, node.data.length < SMALL_LIMIT ? placedSmall(node.data) : placed(node.data))
  }
  const smallBytes = joined(small)
  starts.set(root, placed(smallBytes))
  for (let at = 0; at < directory.length / 128; at += 1) {
    const base = at * 128
    const node = nodes[at]
    const { black, child, left, right } = node
      ? linkOf(node)
      : { black: false, child: FREE, left: FREE, right: FREE }
    for (const [by, value] of [
      [68, left],
      [72, right],
      [76, child],
    ] as const)
      entries.setUint32(base + by, value, true)
    if (!node) continue
    for (let index = 0; index < node.name.length; index += 1)
      entries.setUint16(base + index * 2, node.name.charCodeAt(index), true)
    entries.setUint16(base + 64, (node.name.length + 1) * 2, true)
    directory[base + 66] = node === root ? 5 : node.data ? 2 : 1
    directory[base + 67] = black ? 1 : 0
    entries.setUint32(base + 116, starts.get(node) ?? 0, true)
    entries.setUint32(
      base + 120,
      node === root ? smallBytes.length : (node.data?.length ?? 0),
      true,
    )
  }
  const directoryAt = placed(directory)
  const numbers = (values: number[]): Uint8Array => {
    const out = new Uint8Array(Math.ceil((values.length * 4) / SECTOR) * SECTOR).fill(0xff)
    const view = new DataView(out.buffer)
    for (const [at, value] of values.entries()) view.setUint32(at * 4, value, true)
    return out
  }
  const smallTableAt = placed(numbers(smallTable))

  // The table lists its own sectors too, and those that say where it is when it is a long one.
  const each = SECTOR / 4
  let [tables, lists] = [0, 0]
  for (;;) {
    const need = Math.ceil((sectors.length + tables + lists) / each)
    const more = Math.max(0, Math.ceil((need - 109) / (each - 1)))
    if (need === tables && more === lists) break
    ;[tables, lists] = [need, more]
  }
  const tableAt = sectors.length
  const listAt = tableAt + tables
  for (let at = 0; at < tables; at += 1) table.push(0xfffffffd)
  for (let at = 0; at < lists; at += 1) table.push(0xfffffffc)
  const held = numbers(table)
  for (let at = 0; at < tables; at += 1) sectors.push(held.subarray(at * SECTOR, (at + 1) * SECTOR))
  for (let at = 0; at < lists; at += 1) {
    const list = Array.from({ length: each - 1 }, (_, index) => {
      const one = 109 + at * (each - 1) + index
      return one < tables ? tableAt + one : FREE
    })
    sectors.push(numbers([...list, at + 1 < lists ? listAt + at + 1 : END]))
  }

  const header = new Uint8Array(SECTOR)
  const view = new DataView(header.buffer)
  view.setUint32(0, 0xd0cf11e0)
  view.setUint32(4, 0xa1b11ae1)
  for (const [at, value] of [
    [24, 0x3e],
    [26, 3],
    [28, 0xfffe],
    [30, 9],
    [32, 6],
  ] as const)
    view.setUint16(at, value, true)
  for (const [at, value] of [
    [44, tables],
    [48, directoryAt],
    [56, SMALL_LIMIT],
    [60, smallTableAt],
    [64, Math.ceil((smallTable.length * 4) / SECTOR)],
    [68, lists ? listAt : END],
    [72, lists],
  ] as const)
    view.setUint32(at, value, true)
  for (let at = 0; at < 109; at += 1)
    view.setUint32(76 + at * 4, at < tables ? tableAt + at : FREE, true)
  return joined([header, ...sectors])
}

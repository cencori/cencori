// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/** Where the formulas of a workbook point, kept true as rows, columns and sheets are moved. */
import { columnName } from './calc'

export type Area = { bottom: number; left: number; right: number; top: number }
export const LAST_ROW = 1_048_575
export const LAST_COLUMN = 16_383

/** Rows or columns put in at a place, or (when `isGone`) taken out from it. */
export type Shift = { at: number; count: number; isGone: boolean; of: 'columns' | 'rows' }

const columnAt = (letters: string): number =>
  [...letters.toUpperCase()].reduce((sum, one) => sum * 26 + one.charCodeAt(0) - 64, 0) - 1

/** Words in quotes, a table's columns, a sheet's name on its own, and between them the cells pointed at. */
const POINTERS =
  /"(?:[^"]|"")*"|\[[^\]]*\]|(?<![\p{L}\w.$\]!:])((?:'(?:[^']|'')+'|[\p{L}_][\p{L}\w.]*)!)?(\$?[A-Z]{1,3}\$?[1-9]\d*(?::\$?[A-Z]{1,3}\$?[1-9]\d*)?|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?[1-9]\d*:\$?[1-9]\d*)(?![\p{L}\w(.![])|'(?:[^']|'')*'!?/giu

/** The name in `'Sales & tax'!`, as the sheet has it. */
const sheetIn = (prefix: string): string => {
  const name = prefix.slice(0, -1)
  return name.startsWith("'") ? name.slice(1, -1).replaceAll("''", "'") : name
}
export const quoted = (name: string): string =>
  /^[\p{L}_][\p{L}\w]*$/u.test(name) && !/^(?:[A-Z]{1,3}\d+|R\d*C\d*|TRUE|FALSE)$/i.test(name)
    ? name
    : `'${name.replaceAll("'", "''")}'`

/** Each place a formula points at, changed by `visit`: null leaves it, '#REF!' says it is gone. */
export const pointed = (
  formula: string,
  visit: (sheet: string | null, ref: string) => string | null,
): string =>
  formula.replace(POINTERS, (all, prefix: string | undefined, ref: string | undefined) => {
    if (!ref) return all
    const next = visit(prefix ? sheetIn(prefix) : null, ref)
    return next === null ? all : next === '#REF!' ? next : `${prefix ?? ''}${next}`
  })

/** Where a run of rows or columns is after the shift, or null when all of it is gone. */
export function spanAfter(from: number, to: number, shift: Shift): [number, number] | null {
  const { at, count, isGone } = shift
  if (!isGone) return [from >= at ? from + count : from, to >= at ? to + count : to]
  const end = at + count
  const next: [number, number] = [
    from < at ? from : Math.max(at, from - count),
    to < at ? to : to < end ? at - 1 : to - count,
  ]
  return next[1] < next[0] ? null : next
}

const REF = /^(\$?)([A-Z]{1,3})?(\$?)(\d+)?(?::(\$?)([A-Z]{1,3})?(\$?)(\d+)?)?$/i

/**
 * Cells as a formula names them, after the shift. `isResized` when they are no longer the same
 * cells moved, but more or fewer.
 */
export function refAfter(ref: string, shift: Shift): { isResized: boolean; ref: string } {
  const found = REF.exec(ref)
  if (!found) return { isResized: false, ref }
  const [, pin1 = '', letters1, pin2 = '', row1, pin3 = '', letters2, pin4 = '', row2] = found
  const isColumns = shift.of === 'columns'
  // $1:$3 has its $ read as the letters' own.
  const isRows = !letters1
  if (isRows ? isColumns : !row1 && !isColumns) return { isResized: false, ref }
  const at = (letters?: string, row?: string) =>
    isColumns ? columnAt(letters ?? '') : Number(row) - 1
  if (letters1 && columnAt(letters1) > LAST_COLUMN) return { isResized: false, ref }
  const isRange = ref.includes(':')
  let [from, to] = [at(letters1, row1), isRange ? at(letters2, row2) : at(letters1, row1)]
  const isTurned = to < from
  if (isTurned) [from, to] = [to, from]
  const last = isColumns ? LAST_COLUMN : LAST_ROW
  const next = spanAfter(from, to, shift)
  if (!next || next[0] > last) return { isResized: true, ref: '#REF!' }
  const isResized = next[1] - next[0] !== to - from
  next[1] = Math.min(last, next[1])
  if (isTurned) next.reverse()
  const word = (end: number, pinColumn: string, letters: string, pinRow: string, row: string) =>
    isColumns
      ? `${pinColumn}${columnName(end)}${pinRow}${row}`
      : `${pinColumn}${letters}${pinRow}${end + 1}`
  const first = word(next[0], pin1, letters1 ?? '', pin2, row1 ?? '')
  return {
    isResized,
    ref: isRange ? `${first}:${word(next[1], pin3, letters2 ?? '', pin4, row2 ?? '')}` : first,
  }
}

/** A formula written on `home`, after rows or columns of `sheet` have moved. */
export function formulaAfter(
  formula: string,
  home: string,
  sheet: string,
  shift: Shift,
): { formula: string; isResized: boolean } {
  let isResized = false
  const next = pointed(formula, (named, ref) => {
    if ((named ?? home).toLowerCase() !== sheet.toLowerCase()) return null
    const moved = refAfter(ref, shift)
    isResized ||= moved.isResized
    return moved.ref
  })
  return { formula: next, isResized }
}

/** A formula after a sheet it may name has another name, or (when null) is gone. */
export function formulaRenamed(formula: string, from: string, to: string | null): string {
  const is = (name: string) => name.toLowerCase() === from.toLowerCase()
  return formula.replace(
    /"(?:[^"]|"")*"|('(?:[^']|'')+'|(?<![\p{L}\w.\]])[\p{L}_][\p{L}\w.]*(?::[\p{L}_][\p{L}\w.]*)?)!(\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?\d+:\$?\d+|[\p{L}_\\][\p{L}\w.]*)?/giu,
    (all, prefix: string | undefined, rest = '') => {
      if (!prefix) return all
      const names = sheetIn(`${prefix}!`).split(':')
      if (!names.some(is)) return all
      if (to === null) return names.length > 1 ? all : '#REF!'
      const next = names.map((name) => (is(name) ? to : name))
      return next.length > 1
        ? `'${next.join(':').replaceAll("'", "''")}'!${rest}`
        : `${quoted(next[0] ?? '')}!${rest}`
    },
  )
}

/** B2:D9 or $A:$C as a place; null when it is not one. */
export function areaOf(ref: string): Area | null {
  const found = REF.exec(ref)
  if (!found) return null
  const [, , letters1, , row1, , letters2, , row2] = found
  const isRange = ref.includes(':')
  if (!letters1 && !row1) return null
  const [left, right] = [
    letters1 ? columnAt(letters1) : 0,
    letters1 ? columnAt((isRange ? letters2 : letters1) ?? letters1) : LAST_COLUMN,
  ]
  const [top, bottom] = [
    row1 ? Number(row1) - 1 : 0,
    row1 ? Number((isRange ? row2 : row1) ?? row1) - 1 : LAST_ROW,
  ]
  return {
    bottom: Math.max(top, bottom),
    left: Math.min(left, right),
    right: Math.max(left, right),
    top: Math.min(top, bottom),
  }
}

export function refOf({ bottom, left, right, top }: Area): string {
  const start = `${columnName(left)}${top + 1}`
  return bottom === top && right === left ? start : `${start}:${columnName(right)}${bottom + 1}`
}

/** A list of areas (sqref) after the shift; empty when none are left. */
export const areasAfter = (list: string, shift: Shift): string =>
  list
    .split(/\s+/)
    .map((ref) => refAfter(ref, shift).ref)
    .filter((ref) => ref && ref !== '#REF!')
    .join(' ')

export const holds = (area: Area, row: number, column: number): boolean =>
  row >= area.top && row <= area.bottom && column >= area.left && column <= area.right
export const meets = (one: Area, other: Area): boolean =>
  one.left <= other.right &&
  other.left <= one.right &&
  one.top <= other.bottom &&
  other.top <= one.bottom

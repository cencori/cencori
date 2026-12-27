// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/**
 * Plain arithmetic, worked out without the formula parser. A long list says one thing on every row
 * (=H2+G3-F3, =ROUND((F3+G3)*0.075,2)), and reading each of 20,000 as if it were new is nearly all
 * the work there is. Here what a formula says is read once, whatever cells it names, and then run
 * over the figures of each row. Only + - * / and ROUND and ABS over cells and numbers, only over
 * figures and empty cells, and only where the parser would come to a figure: all else is left to it.
 */
type Run = (figures: number[]) => number
export type Quick = { cells: { col: number; row: number }[]; run: Run }

/** What each formula says, its cells' names taken out; null for one that is not for here. */
const shapes = new Map<string, Run | null>()
const MOST_SHAPES = 2_000
const PLAIN = /^[A-Z0-9$+\-*/().,\s]+$/
const CELL = /\$?([A-Z]{1,3})\$?([1-9]\d{0,6})(?![\w(.])/g

/** A formula (without its =) as plain arithmetic, or null when it is more than that. */
export function quickOf(formula: string): Quick | null {
  if (formula.length > 200 || !PLAIN.test(formula)) return null
  const cells: Quick['cells'] = []
  const shape = formula.replace(CELL, (_, letters: string, row: string) => {
    let col = 0
    for (let at = 0; at < letters.length; at += 1) col = col * 26 + letters.charCodeAt(at) - 64
    cells.push({ col: col - 1, row: Number(row) - 1 })
    return '@'
  })
  if (!cells.length) return null
  let run = shapes.get(shape)
  if (run === undefined) {
    if (shapes.size >= MOST_SHAPES) shapes.clear()
    run = read(shape)
    shapes.set(shape, run)
  }
  return run && { cells, run }
}

function read(shape: string): Run | null {
  const words = shape.match(/@|\d+(?:\.\d+)?|ROUND|ABS|[-+*/(),]|\S/g) ?? []
  let at = 0
  let cells = 0
  const next = (word: string): boolean => {
    if (words[at] !== word) return false
    at += 1
    return true
  }
  const must = (word: string) => {
    if (!next(word)) throw new Error(word)
  }
  const sum = (): Run => {
    let left = product()
    for (;;) {
      const one = left
      if (next('+')) {
        const other = product()
        left = (figures) => one(figures) + other(figures)
      } else if (next('-')) {
        const other = product()
        left = (figures) => one(figures) - other(figures)
      } else return left
    }
  }
  const product = (): Run => {
    let left = single()
    for (;;) {
      const one = left
      if (next('*')) {
        const other = single()
        left = (figures) => one(figures) * other(figures)
      } else if (next('/')) {
        const other = single()
        // By nothing is an error, and those are the parser's to name.
        left = (figures) => one(figures) / (other(figures) || Number.NaN)
      } else return left
    }
  }
  const single = (): Run => {
    const word = words[at] ?? ''
    at += 1
    if (word === '@') {
      const place = cells
      cells += 1
      return (figures) => figures[place] as number
    }
    if (/^\d/.test(word)) {
      const figure = Number(word)
      return () => figure
    }
    if (word === '-') {
      const one = single()
      return (figures) => one(figures) * -1
    }
    if (word === '(') {
      const inside = sum()
      must(')')
      return inside
    }
    if (word === 'ABS') {
      must('(')
      const one = sum()
      must(')')
      return (figures) => Math.abs(one(figures))
    }
    if (word === 'ROUND') {
      must('(')
      const one = sum()
      must(',')
      const digits = words[at] ?? ''
      at += 1
      if (!/^\d$/.test(digits)) throw new Error('digits')
      must(')')
      const by = 10 ** Number(digits)
      return (figures) => {
        const figure = one(figures)
        return ((figure > 0 ? 1 : -1) * Math.round(Math.abs(figure) * by)) / by
      }
    }
    throw new Error(word)
  }
  try {
    const run = sum()
    return at === words.length ? run : null
  } catch {
    return null
  }
}

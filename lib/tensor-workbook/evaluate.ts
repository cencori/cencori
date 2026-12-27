// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/** Works out a formula that is in no cell (a colour rule's), from the figures the sheets show. */
import FormulaParser from 'fast-formula-parser'
import { mendOperators, SHEET_FUNCTIONS } from './functions'
import type { CellValue, SheetCell, Workbook } from './workbook'

const { FormulaError } = FormulaParser

export function evaluator(
  book: Workbook,
): (formula: string, sheet: string, row: number, column: number) => CellValue | undefined {
  const sheets = new Map(book.all.map((sheet) => [sheet.name.toLowerCase(), sheet]))
  const read = (cell: SheetCell | undefined): unknown => {
    if (!cell) return null
    if (cell.unknown) return FormulaError.NA
    return cell.error ? new FormulaError(String(cell.value)) : cell.value
  }
  const parser = new FormulaParser({
    functions: SHEET_FUNCTIONS,
    onCell: ({ sheet, row, col }) => {
      const page = sheets.get(sheet.toLowerCase())
      return page ? read(page.cells.get(row - 1)?.get(col - 1)) : FormulaError.REF
    },
    onRange: ({ sheet, from, to }) => {
      const page = sheets.get(sheet.toLowerCase())
      if (!page) return [[FormulaError.REF]]
      const last = {
        column: Math.min(to.col, Math.max(page.columnCount, from.col)),
        row: Math.min(to.row, Math.max(page.rowCount, from.row)),
      }
      return Array.from({ length: last.row - from.row + 1 }, (_, down) =>
        Array.from({ length: last.column - from.col + 1 }, (_, across) =>
          read(page.cells.get(from.row + down - 1)?.get(from.col + across - 1)),
        ),
      )
    },
  })
  mendOperators(parser)
  return (formula, sheet, row, column) => {
    try {
      let result = parser.parse(book.names(formula), { col: column + 1, row: row + 1, sheet })
      while (Array.isArray(result)) result = result[0]
      return typeof result === 'number' || typeof result === 'string' || typeof result === 'boolean'
        ? result
        : undefined
    } catch {
      return undefined
    }
  }
}

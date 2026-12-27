// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
import FormulaParser from 'fast-formula-parser'
import { SHEET_FUNCTIONS } from './functions'

/** Every function that can be worked out here, the everyday ones first. */
const EVERYDAY =
  'SUM AVERAGE COUNT COUNTA MAX MIN IF IFERROR SUMIF SUMIFS COUNTIF COUNTIFS AVERAGEIF VLOOKUP XLOOKUP INDEX MATCH ROUND TODAY DATE EDATE EOMONTH TEXT LEFT RIGHT MID LEN TRIM CONCAT TEXTJOIN PMT NPV IRR'.split(
    ' ',
  )
type Known = { supportedFunctions?: () => string[] }
const known =
  (
    new FormulaParser({ onCell: () => null, onRange: () => [] }) as unknown as Known
  ).supportedFunctions?.() ?? []
const all = new Set([...Object.keys(SHEET_FUNCTIONS), ...known])
export const FUNCTION_NAMES: string[] = [
  ...EVERYDAY.filter((name) => all.has(name)),
  ...[...all].filter((name) => !EVERYDAY.includes(name)).sort(),
]

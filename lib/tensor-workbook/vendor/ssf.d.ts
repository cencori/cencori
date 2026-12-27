// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
const SSF: {
  format(format: number | string, value: unknown, options?: { date1904?: boolean }): string
  get_table(): Record<number, string>
  is_date(format: string): boolean
}
export default SSF

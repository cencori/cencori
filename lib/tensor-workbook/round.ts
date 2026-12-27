// Copied from the desktop app by its scripts/sync-sheets-server.mjs. Change it there.
/**
 * Rounding as Excel does it: on the figure as it reads, to the 15 digits Excel keeps. 111904.2 times
 * 7.5% is 8392.815, held by a computer as 8392.81499…, and Excel's ROUND makes it 8392.82.
 */
export function rounded(
  figure: number,
  digits: number,
  way: 'down' | 'nearest' | 'up' = 'nearest',
): number {
  const by = 10 ** Math.abs(digits)
  const size = Math.abs(figure)
  const scaled = Number((digits < 0 ? size / by : size * by).toPrecision(15))
  if (!Number.isFinite(scaled)) return figure
  const whole =
    way === 'up' ? Math.ceil(scaled) : way === 'down' ? Math.floor(scaled) : Math.round(scaled)
  const result = digits < 0 ? whole * by : whole / by
  return figure < 0 && result ? -result : result
}

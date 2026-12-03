/** Deep research runs each plan includes a month (decided 2026-12-02). Plans not named include none. */
export const RESEARCH_RUNS_PER_MONTH: Record<string, number> = {
  pro: 2,
  max: 3,
  ultra: 4,
  // Enterprise has Ultra's allowances.
  enterprise: 4,
};

const MONTH_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The plan month `now` falls in: 30-day steps from the day the pass started, so a yearly pass
 * gets its runs back every month too. Null without a start.
 */
export function researchWindow(passStartedAt: string | null, now = new Date()): { startsAt: string; endsAt: string } | null {
  if (!passStartedAt) return null;
  const start = Date.parse(passStartedAt);
  if (Number.isNaN(start)) return null;
  const months = Math.max(0, Math.floor((now.getTime() - start) / MONTH_MS));
  const from = start + months * MONTH_MS;
  return { startsAt: new Date(from).toISOString(), endsAt: new Date(from + MONTH_MS).toISOString() };
}

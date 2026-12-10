/** When a spent allowance comes back, as a person says it: "in 3 days", "in 5 hours". */
export function comesBack(resetAt: string | null | undefined, now = Date.now()): string | null {
  const at = resetAt ? new Date(resetAt).getTime() : NaN;
  if (!Number.isFinite(at) || at <= now) return null;
  const hours = Math.ceil((at - now) / 3_600_000);
  if (hours < 24) return hours <= 1 ? "within the hour" : `in ${hours} hours`;
  const days = Math.round(hours / 24);
  return days === 1 ? "tomorrow" : `in ${days} days`;
}

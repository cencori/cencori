/**
 * Billing periods, as the database counts them (billing_period in
 * database/brimble/8500_usage_billing.sql): from the organization's renewal
 * day to the same day next month, on Lagos time. No anchor (Free, credits
 * only) means calendar months. A short month clamps the day: an anchor on the
 * 31st runs Jan 31 → Feb 28 → Mar 31.
 */

const LAGOS_OFFSET_MS = 60 * 60 * 1000; // UTC+1 all year: Lagos keeps no daylight saving.
const DAY_MS = 24 * 60 * 60 * 1000;

export interface BillingPeriod {
    starts: Date;
    ends: Date;
    /** The start day, "YYYY-MM-DD". */
    key: string;
}

function lagosParts(at: Date): { y: number; m: number; d: number } {
    const local = new Date(at.getTime() + LAGOS_OFFSET_MS);
    return { y: local.getUTCFullYear(), m: local.getUTCMonth(), d: local.getUTCDate() };
}

function daysIn(y: number, m: number): number {
    return new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
}

/** Midnight Lagos time on a Lagos calendar day. */
function lagosMidnight(y: number, m: number, d: number): Date {
    return new Date(Date.UTC(y, m, d) - LAGOS_OFFSET_MS);
}

export function billingPeriod(anchor: Date | string | null | undefined, at: Date = new Date()): BillingPeriod {
    const anchorDate = anchor ? new Date(anchor) : null;
    const day = anchorDate && !Number.isNaN(anchorDate.getTime()) ? lagosParts(anchorDate).d : 1;
    const now = lagosParts(at);
    let y = now.y;
    let m = now.m;
    let startDay = Math.min(day, daysIn(y, m));
    if (now.d < startDay) {
        m -= 1;
        if (m < 0) { m = 11; y -= 1; }
        startDay = Math.min(day, daysIn(y, m));
    }
    const ny = m === 11 ? y + 1 : y;
    const nm = (m + 1) % 12;
    const endDay = Math.min(day, daysIn(ny, nm));
    const key = `${y}-${String(m + 1).padStart(2, '0')}-${String(startDay).padStart(2, '0')}`;
    return { starts: lagosMidnight(y, m, startDay), ends: lagosMidnight(ny, nm, endDay), key };
}

/** A Lagos day as "YYYY-MM-DD", for the rollup queries. */
export function lagosDay(at: Date): string {
    const { y, m, d } = lagosParts(at);
    return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** How far into a period "now" is, in days, and how long the period is. */
export function periodProgress(period: Pick<BillingPeriod, 'starts' | 'ends'>, now: Date = new Date()): { daysElapsed: number; daysInPeriod: number } {
    const daysInPeriod = Math.round((period.ends.getTime() - period.starts.getTime()) / DAY_MS);
    const daysElapsed = Math.min(daysInPeriod, Math.max(0, (now.getTime() - period.starts.getTime()) / DAY_MS));
    return { daysElapsed, daysInPeriod };
}

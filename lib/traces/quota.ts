import { getTraceSpanQuota } from '@/lib/entitlements';
import { reserveQuota } from '@/lib/rate-limit';

/**
 * The organization's monthly span allowance (TRACE_SPAN_QUOTA), shared by its projects. Counted
 * per calendar month in UTC, so the window resets on the 1st rather than 30 days after first use.
 */

export interface SpanAllowance {
    /** How many of the spans asked for may be stored. */
    accepted: number;
    limit: number;
    /** When the month's allowance starts again. */
    resetsAt: string;
}

function monthWindow(now: Date): { key: string; seconds: number; resetsAt: Date } {
    const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    return {
        key: new Date(start).toISOString().slice(0, 7),
        // The counter outlives its month by a day, so it never expires mid-month.
        seconds: Math.ceil((next.getTime() - now.getTime()) / 1000) + 86_400,
        resetsAt: next,
    };
}

export async function reserveSpans(organizationId: string, tier: string | null | undefined, count: number, now = new Date()): Promise<SpanAllowance> {
    const limit = getTraceSpanQuota(tier);
    const window = monthWindow(now);
    if (!Number.isFinite(limit)) return { accepted: count, limit, resetsAt: window.resetsAt.toISOString() };
    const reserved = await reserveQuota(`trace_spans:org:${organizationId}:${window.key}`, count, limit, window.seconds);
    return { accepted: reserved.granted, limit, resetsAt: window.resetsAt.toISOString() };
}

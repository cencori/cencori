// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const reserveQuota = vi.fn();
vi.mock('@/lib/rate-limit', () => ({ reserveQuota: (...args: unknown[]) => reserveQuota(...args) }));

const { reserveSpans } = await import('@/lib/traces/quota');
const { TRACE_SPAN_QUOTA, logRetentionDays, LOG_RETENTION_RANGE } = await import('@/lib/entitlements');

beforeEach(() => reserveQuota.mockReset());

describe('reserveSpans', () => {
    it("counts against the organization's plan for this calendar month", async () => {
        reserveQuota.mockResolvedValue({ granted: 120, used: 120, reset: 0, available: true });
        const allowance = await reserveSpans('org-1', 'pro', 120, new Date('2026-11-29T12:00:00Z'));
        expect(allowance).toEqual({ accepted: 120, limit: TRACE_SPAN_QUOTA.pro, resetsAt: '2026-12-01T00:00:00.000Z' });
        const [key, amount, limit, seconds] = reserveQuota.mock.calls[0];
        expect(key).toBe('trace_spans:org:org-1:2026-11');
        expect(amount).toBe(120);
        expect(limit).toBe(250_000);
        expect(seconds).toBe(36 * 3600 + 86_400); // to midnight on the 1st, plus a day
    });

    it('takes what fits when the month is nearly used up', async () => {
        reserveQuota.mockResolvedValue({ granted: 30, used: 10_000, reset: 0, available: true });
        expect((await reserveSpans('org-1', 'free', 100)).accepted).toBe(30);
    });

    it('treats an unknown plan as free, and never limits enterprise', async () => {
        reserveQuota.mockResolvedValue({ granted: 1, used: 1, reset: 0, available: true });
        await reserveSpans('org-1', 'mystery', 1);
        expect(reserveQuota.mock.calls[0][2]).toBe(TRACE_SPAN_QUOTA.free);
        expect((await reserveSpans('org-2', 'enterprise', 10_000)).accepted).toBe(10_000);
        expect(reserveQuota).toHaveBeenCalledTimes(1);
    });
});

describe('logRetentionDays', () => {
    it("follows the dashboard's history depth", () => {
        expect(LOG_RETENTION_RANGE).toEqual({ free: '7d', pro: '30d', team: '90d', enterprise: 'all' });
        expect(logRetentionDays()).toEqual({ free: 7, pro: 30, team: 90, enterprise: null });
    });
});

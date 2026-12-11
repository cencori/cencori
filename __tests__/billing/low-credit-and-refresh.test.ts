import { describe, expect, it } from 'vitest';
import { lowCreditAlertLevel, DEFAULT_LOW_CREDIT_ALERT_USD } from '@/lib/billing/low-credit-alert';
import { stampRefresh, isWebRefreshEvery } from '@/lib/embedded/knowledge-web';
import { writeLimitForTier } from '@/lib/rate-limit';

describe('low credit alert level', () => {
    it('defaults when unset, turns off at 0, keeps a set level', () => {
        expect(lowCreditAlertLevel(null)).toBe(DEFAULT_LOW_CREDIT_ALERT_USD);
        expect(lowCreditAlertLevel(undefined)).toBe(DEFAULT_LOW_CREDIT_ALERT_USD);
        expect(lowCreditAlertLevel(0)).toBe(0);
        expect(lowCreditAlertLevel('5')).toBe(5);
        expect(lowCreditAlertLevel(-3)).toBe(0);
    });
});

describe('web page refresh schedule', () => {
    const now = '2026-12-11T00:00:00.000Z';
    it('reads daily pages again a day later and weekly pages a week later', () => {
        expect(stampRefresh({ url: 'https://x.test' }, now).next_refresh_at).toBe('2026-12-12T00:00:00.000Z');
        expect(stampRefresh({ refresh_every: 'weekly' }, now).next_refresh_at).toBe('2026-12-18T00:00:00.000Z');
        expect(stampRefresh({ refresh_every: 'weekly', name: 'a' }, now)).toMatchObject({ name: 'a', refreshed_at: now });
    });
    it('accepts only daily and weekly', () => {
        expect(isWebRefreshEvery('daily')).toBe(true);
        expect(isWebRefreshEvery('weekly')).toBe(true);
        expect(isWebRefreshEvery('hourly')).toBe(false);
    });
});

describe('write rate limit by plan', () => {
    it('gives paid plans 300 a minute and Free 60', () => {
        expect(writeLimitForTier('pro')).toBe(300);
        expect(writeLimitForTier('enterprise')).toBe(300);
        expect(writeLimitForTier('free')).toBe(60);
        expect(writeLimitForTier(null)).toBe(60);
    });
});

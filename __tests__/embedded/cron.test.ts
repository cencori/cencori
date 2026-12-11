import { describe, expect, it } from 'vitest';
import { nextCronTime, parseCron, isValidTimeZone } from '@/lib/embedded/cron';
import { checkScheduleFields } from '@/lib/embedded/schedule-input';

const next = (expr: string, zone: string, after: string) => nextCronTime(parseCron(expr), zone, new Date(after))?.toISOString();

describe('cron', () => {
    it('runs daily at 8:00 Lagos time (UTC+1)', () => {
        expect(next('0 8 * * *', 'Africa/Lagos', '2026-12-11T06:00:00Z')).toBe('2026-12-11T07:00:00.000Z');
        expect(next('0 8 * * *', 'Africa/Lagos', '2026-12-11T07:00:00Z')).toBe('2026-12-12T07:00:00.000Z');
    });
    it('handles weekdays, steps, names and lists', () => {
        // 2026-12-11 is a Friday; next weekday 9:30 UTC after Friday 10:00 is Monday the 14th.
        expect(next('30 9 * * mon-fri', 'UTC', '2026-12-11T10:00:00Z')).toBe('2026-12-14T09:30:00.000Z');
        expect(next('*/15 * * * *', 'UTC', '2026-12-11T10:07:00Z')).toBe('2026-12-11T10:15:00.000Z');
        expect(next('0 0 1 jan,jul *', 'UTC', '2026-12-11T00:00:00Z')).toBe('2027-01-01T00:00:00.000Z');
        expect(next('0 12 * * 7', 'UTC', '2026-12-11T00:00:00Z')).toBe('2026-12-13T12:00:00.000Z');
    });
    it('treats both day fields as either-or', () => {
        // The 15th or any Monday: Monday the 14th comes first.
        expect(next('0 0 15 * 1', 'UTC', '2026-12-11T00:00:00Z')).toBe('2026-12-14T00:00:00.000Z');
    });
    it('finds a yearly slot and never a missing one', () => {
        expect(next('0 0 29 2 *', 'UTC', '2026-12-11T00:00:00Z')).toBe('2028-02-29T00:00:00.000Z');
        expect(next('0 0 31 2 *', 'UTC', '2026-12-11T00:00:00Z')).toBeUndefined();
    });
    it('refuses bad expressions and zones', () => {
        expect(() => parseCron('0 8 * *')).toThrow(/five fields/);
        expect(() => parseCron('61 * * * *')).toThrow();
        expect(isValidTimeZone('Africa/Lagos')).toBe(true);
        expect(isValidTimeZone('Mars/Base')).toBe(false);
        expect(checkScheduleFields({ cron: '0 8 * * *', max_retries: 5 }, true).ok).toBe(false);
        expect(checkScheduleFields({}, true).ok).toBe(false);
    });
});

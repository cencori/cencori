import { describe, expect, it } from 'vitest';
import { agentClock } from '@/lib/embedded/agent-tools';

describe("the agent's clock", () => {
    const at = new Date('2026-12-03T22:30:00Z');

    it('tells the agent the time where it is, and to send times with that offset', () => {
        const lagos = agentClock(at, 'Africa/Lagos');
        expect(lagos).toContain('23:30 in Africa/Lagos (UTC+01:00)');
        expect(lagos).toContain('2026-12-03T19:00:00+01:00');
        expect(agentClock(at, 'America/New_York')).toContain('17:30 in America/New_York (UTC-05:00)');
    });

    it('falls back to UTC for no zone or one that does not exist', () => {
        expect(agentClock(at)).toContain('22:30 in UTC (2026-12-03T22:30:00Z)');
        expect(agentClock(at, 'Not/AZone')).toContain('in UTC');
    });
});

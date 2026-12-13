// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const chargePlatformUsage = vi.fn();
vi.mock('@/lib/billing/platform-pricing', () => ({ chargePlatformUsage: (...a: unknown[]) => chargePlatformUsage(...a) }));

const { browserMinutes, chargeBrowserJob } = await import('@/lib/web/browse-billing');

describe('browser session billing', () => {
    beforeEach(() => { chargePlatformUsage.mockReset().mockResolvedValue(0.004); });

    it('counts whole minutes, rounded up, at least one', () => {
        expect(browserMinutes('2027-01-20T10:00:00Z', '2027-01-20T10:00:10Z')).toBe(1);
        expect(browserMinutes('2027-01-20T10:00:00Z', '2027-01-20T10:02:01Z')).toBe(3);
        expect(browserMinutes(null, '2027-01-20T10:02:01Z')).toBe(0);
    });

    it('charges a completed job by the minute, keyed to the job', async () => {
        await chargeBrowserJob({ id: 'job-1', organization_id: 'org-1', project_id: 'p-1', status: 'completed', started_at: '2027-01-20T10:00:00Z', finished_at: '2027-01-20T10:01:30Z' });
        expect(chargePlatformUsage).toHaveBeenCalledWith(expect.objectContaining({
            organizationId: 'org-1', meter: 'web.browse', quantity: 2, reference: 'browse:job-1', projectId: 'p-1',
        }));
    });

    it('does not charge a failed or unfinished job', async () => {
        await chargeBrowserJob({ id: 'job-2', organization_id: 'org-1', status: 'failed', started_at: '2027-01-20T10:00:00Z' });
        await chargeBrowserJob({ id: 'job-3', organization_id: 'org-1', status: 'running', started_at: '2027-01-20T10:00:00Z' });
        expect(chargePlatformUsage).not.toHaveBeenCalled();
    });
});

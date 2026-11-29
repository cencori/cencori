import { describe, expect, it } from 'vitest';
import { CENCORI_PAID_PLANS, UPGRADE_REASONS } from '@/lib/billing/plans';

describe('UPGRADE_REASONS', () => {
    it('each names a Pro feature exactly, so the upgrade dialog can lead with it', () => {
        for (const [reason, line] of Object.entries(UPGRADE_REASONS)) {
            expect(CENCORI_PAID_PLANS.pro.features, `reason "${reason}"`).toContain(line);
        }
    });
});

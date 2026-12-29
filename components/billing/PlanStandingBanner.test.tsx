import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: false }) }));
vi.mock('@/lib/supabaseClient', () => ({ supabase: {} }));
vi.mock('@/components/billing/UpgradeProvider', () => ({ useUpgrade: () => ({ canUpgrade: false, openUpgrade: () => undefined, preloadUpgrade: () => undefined }) }));

import { PlanStandingBanner } from './PlanStandingBanner';

const day = 86_400_000;
const show = (daysFromNow: number, status = 'active') => renderToStaticMarkup(
    <PlanStandingBanner
        orgSlug="acme"
        org={{ id: 'o1', subscription_tier: 'pro', subscription_status: status, billing_provider: 'bachs', subscription_current_period_end: new Date(Date.now() + daysFromNow * day).toISOString() }}
    />,
);

describe('PlanStandingBanner', () => {
    it('is not there while Pro is paid', () => {
        expect(show(10)).toBe('');
    });

    it('asks an overdue customer to pay, with one button, to billing, and no way to dismiss it', () => {
        const html = show(-3);
        expect(html).toContain('Your Pro payment is overdue');
        expect(html).toContain('href="/acme/~/billing?pay=1"');
        expect(html).toContain('Pay now');
        expect(html).not.toContain('<button');
        expect(show(-3, 'past_due')).toContain('Your Pro payment failed');
    });

    it('says the projects are paused after the grace period', () => {
        expect(show(-30)).toContain('Your projects are paused');
    });
});

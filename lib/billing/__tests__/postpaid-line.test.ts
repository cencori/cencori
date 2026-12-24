import { describe, expect, it, vi } from 'vitest';

vi.mock('@/app/(app)/[orgSlug]/~/billing/actions', () => ({ getPostpaidState: vi.fn(), setPostpaid: vi.fn() }));

import { postpaidLine } from '@/components/dashboard/billing/BillingAfterwardsLine';
import { DEMO_POSTPAID } from '@/lib/billing/demo-data';
import type { PostpaidState } from '@/app/(app)/[orgSlug]/~/billing/actions';

const line = (over: Partial<PostpaidState> = {}, card?: string) => postpaidLine({ ...DEMO_POSTPAID, ...over } as PostpaidState, card);

describe('the line under the saved cards', () => {
    it('says the card is charged, and offers to turn it off', () => {
        expect(line()).toEqual({ text: 'Usage beyond your credits is charged to this card on your renewal date.', action: 'off' });
        expect(line({}, 'your default card')?.text).toContain('your default card');
    });
    it('says when it starts, and offers to keep it off', () => {
        const before = line({ enabled: false, autoOnAt: '2027-01-01T00:00:00Z' });
        expect(before?.text).toMatch(/^From January 1, usage beyond/);
        expect(before?.action).toBe('keep_off');
    });
    it('offers to turn it back on', () => {
        expect(line({ enabled: false, optedOut: true })).toEqual({ text: 'Paid usage stops when your credits run out.', action: 'on' });
    });
    it('is hidden without Pro and a saved card', () => {
        expect(line({ eligible: false, enabled: false, reason: 'plan_required' })).toBeNull();
        expect(line({ eligible: false, enabled: false, reason: 'card_required', autoOnAt: '2027-01-01T00:00:00Z' })).toBeNull();
    });
    it('still reports an unpaid bill after the card is removed', () => {
        expect(line({ eligible: false, outstandingUsd: 12 })).toMatchObject({ text: expect.stringContaining('$12.00'), action: null });
        expect(line({ eligible: false, paused: true })?.text).toMatch(/unpaid for 7 days/);
    });
});

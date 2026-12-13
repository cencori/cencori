import { describe, expect, it } from 'vitest';
import { usageBillEmailCopy } from '@/lib/billing/usage-bill-emails';

describe('usage bill emails', () => {
    const base = { orgName: 'Acme', number: 'CEN-U-1001', amountUsd: 42.5, pauseOn: '2026-12-28T00:07:00Z' };

    it('says when the next try is', () => {
        const c = usageBillEmailCopy('payment_failed', { ...base, code: 'insufficient_funds', nextAttemptAt: '2026-12-22T00:07:00Z' });
        expect(c.subject).toBe("We couldn't charge Acme's Cencori bill");
        expect(c.lead).toContain('$42.50');
        expect(c.lead).toContain('insufficient funds');
        expect(c.detail).toContain('Tuesday, December 22');
        expect(c.detail).toContain('Monday, December 28');
    });

    it('asks for a new card when the card is the problem', () => {
        expect(usageBillEmailCopy('card_update', { ...base, code: 'expired_card' }).lead).toContain('the card has expired');
        expect(usageBillEmailCopy('card_update', { ...base, code: 'card_required' }).lead).toContain('no saved card');
        expect(usageBillEmailCopy('card_update', base).button).toBe('Update card');
    });

    it('warns before the pause, and says what still works once paused', () => {
        expect(usageBillEmailCopy('pause_warning', base).subject).toContain('pauses in 3 days');
        const paused = usageBillEmailCopy('paused', { ...base, pauseOn: null });
        expect(paused.detail).toContain('own provider keys');
    });
});

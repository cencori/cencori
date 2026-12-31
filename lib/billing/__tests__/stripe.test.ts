import { afterEach, describe, expect, it } from 'vitest';
import { firstChargeAt, isProPrice, proCheckout } from '@/lib/billing/stripe';

describe('Stripe checkout for Pro', () => {
    const price = { active: true, currency: 'usd', unit_amount: 2000, recurring: { interval: 'month', interval_count: 1 } } as never as Parameters<typeof isProPrice>[0];

    it('accepts only the price the plan is sold at', () => {
        expect(isProPrice(price, 'month')).toBe(true);
        expect(isProPrice(price, 'year')).toBe(false);
        expect(isProPrice({ ...price, unit_amount: 4900 }, 'month')).toBe(false);
        expect(isProPrice({ ...price, active: false }, 'month')).toBe(false);
    });

    it('charges first when time already paid for ends', () => {
        const now = new Date('2026-12-31T12:00:00Z');
        expect(firstChargeAt('2027-01-30T23:00:00Z', now)).toBe(Date.parse('2027-01-30T23:00:00Z') / 1000);
        expect(firstChargeAt('2027-01-01T12:00:00Z', now)).toBeUndefined();
        expect(firstChargeAt('2026-12-10T00:00:00Z', now)).toBeUndefined();
        expect(firstChargeAt(null, now)).toBeUndefined();
    });

    const secret = process.env.STRIPE_BILLING_WEBHOOK_SECRET;
    afterEach(() => { if (secret) process.env.STRIPE_BILLING_WEBHOOK_SECRET = secret; });
    it("opens no checkout while its webhook can't be read", async () => {
        delete process.env.STRIPE_BILLING_WEBHOOK_SECRET;
        await expect(proCheckout({ customerId: 'cus_1', organizationId: 'o1', interval: 'month', paidUntil: null, successUrl: 'https://x', cancelUrl: 'https://x' }))
            .rejects.toThrow('STRIPE_BILLING_WEBHOOK_SECRET');
    });
});

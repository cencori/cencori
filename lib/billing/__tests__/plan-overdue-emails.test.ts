import { beforeEach, describe, expect, it, vi } from 'vitest';

const { sendEmail } = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/email/sendbyte', () => ({ sendEmail, escapeHtml: (value: string) => value.replace(/</g, '&lt;') }));
vi.mock('@/lib/billing/org-admin-emails', () => ({ organizationAdminEmails: async () => ['owner@example.com'] }));

import { sendOverdueEmails } from '@/lib/billing/plan-overdue-emails';

const END = '2026-01-10T00:00:00.000Z';
const after = (days: number) => new Date(new Date(END).getTime() + days * 86_400_000);

/** One table of organizations, with the few query methods the job uses. */
function fakeDb(rows: Array<Record<string, unknown>>) {
    return {
        from: () => {
            let patch: Record<string, unknown> | null = null;
            const filters: Array<(row: Record<string, unknown>) => boolean> = [];
            const run = () => {
                const found = rows.filter((row) => filters.every((f) => f(row)));
                const data = found.map((row) => ({ ...row }));
                if (patch) found.forEach((row) => Object.assign(row, patch));
                return { data, error: null };
            };
            const query = {
                select: () => query, order: () => query, range: () => query,
                in: (key: string, values: unknown[]) => { filters.push((row) => values.includes(row[key])); return query; },
                eq: (key: string, value: unknown) => { filters.push((row) => row[key] === value); return query; },
                is: (key: string, value: unknown) => { filters.push((row) => row[key] === value); return query; },
                update: (value: Record<string, unknown>) => { patch = value; return query; },
                then: (done: (value: unknown) => unknown) => Promise.resolve(run()).then(done),
            };
            return query;
        },
    } as never;
}

const org = (over: Record<string, unknown> = {}) => ({
    id: 'o1', name: 'Acme', slug: 'acme', billing_email: null, account_type: null, billing_provider: 'bachs',
    subscription_tier: 'pro', subscription_status: 'active', subscription_current_period_end: END, plan_overdue_email: null, ...over,
});

describe('overdue plan emails', () => {
    beforeEach(() => { sendEmail.mockReset().mockResolvedValue(true); });
    const subjects = () => sendEmail.mock.calls.map(([message]) => message.subject);

    it('sends nothing while Pro is paid, or to Free', async () => {
        const db = fakeDb([org(), org({ id: 'o2', subscription_tier: 'free' })]);
        await sendOverdueEmails(db, after(-3));
        await sendOverdueEmails(db, after(0.5));
        expect(sendEmail).not.toHaveBeenCalled();
    });

    it('sends each of the three once as the days pass, with a link to pay', async () => {
        const db = fakeDb([org()]);
        for (const day of [1.5, 1.6, 3, 5.1, 6, 7.1, 8, 40]) await sendOverdueEmails(db, after(day));
        expect(subjects()).toEqual([
            'Your Pro payment for Acme is overdue',
            "Acme's projects will be paused on January 17",
            "Acme's projects are paused",
        ]);
        expect(sendEmail.mock.calls[0][0].html).toContain('Pay by January 17 or its projects will be paused.');
        expect(sendEmail.mock.calls[0][0].html).toContain('https://console.cencori.com/acme/~/billing?pay=1');
    });

    it('starts over when a later renewal is missed too', async () => {
        const rows = [org()];
        await sendOverdueEmails(fakeDb(rows), after(8));
        Object.assign(rows[0], { subscription_current_period_end: after(30).toISOString() });
        await sendOverdueEmails(fakeDb(rows), after(10));
        await sendOverdueEmails(fakeDb(rows), after(32));
        expect(subjects()).toEqual(["Acme's projects are paused", 'Your Pro payment for Acme is overdue']);
    });

    it('tries again the next time when the email was not accepted', async () => {
        const db = fakeDb([org()]);
        sendEmail.mockResolvedValueOnce(false);
        expect(await sendOverdueEmails(db, after(2))).toEqual({ sent: 0, failed: 1 });
        expect(await sendOverdueEmails(db, after(2.1))).toEqual({ sent: 1, failed: 0 });
    });

    it('escapes the organization name in the email', async () => {
        await sendOverdueEmails(fakeDb([org({ name: '<b>x' })]), after(2));
        expect(sendEmail.mock.calls[0][0].html).not.toContain('<b>x');
    });
});

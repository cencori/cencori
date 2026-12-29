/**
 * Emails to an organization whose Pro isn't paid: when it becomes overdue, two
 * days before its projects pause, and when they pause. Each goes once per
 * lapse, to its owners, admins and billing email. The console's bar
 * (components/billing/PlanStandingBanner.tsx) says the same.
 */
import type { createAdminClient } from '@/lib/supabaseAdmin';
import { planState, type OrgPlanColumns, type PlanState } from '@/lib/billing/plan-state';
import { launchTemplate } from '@/lib/email-templates';
import { escapeHtml, sendEmail } from '@/lib/email/sendbyte';

type Db = ReturnType<typeof createAdminClient>;

export type OverdueStage = 'overdue' | 'pausing_soon' | 'paused';

const CONSOLE = 'https://console.cencori.com';
const SOON_MS = 2 * 86_400_000;
const PAGE = 500;

/** The email this standing calls for, or null while nothing is owed. */
export function overdueStage(state: PlanState, now: Date = new Date()): OverdueStage | null {
    if (state.standing === 'active' || state.reason === 'pro_required' || !state.graceEndsAt) return null;
    if (state.standing === 'paused') return 'paused';
    return new Date(state.graceEndsAt).getTime() - now.getTime() <= SOON_MS ? 'pausing_soon' : 'overdue';
}

export function overdueEmail(stage: OverdueStage, input: { orgName: string; slug: string; state: PlanState }): { subject: string; html: string } {
    const { orgName, slug, state } = input;
    const by = state.graceEndsAt
        ? new Date(state.graceEndsAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })
        : '';
    const name = escapeHtml(orgName);
    const what = state.reason === 'payment_failed' ? `The Pro payment for ${name} failed` : `The Pro payment for ${name} is overdue`;
    const copy = {
        overdue: {
            subject: state.reason === 'payment_failed' ? `Your Pro payment for ${orgName} failed` : `Your Pro payment for ${orgName} is overdue`,
            paragraphs: [`${what}. Pay by ${by} or its projects will be paused.`, 'Everything keeps working until then.'],
        },
        pausing_soon: {
            subject: `${orgName}'s projects will be paused on ${by}`,
            paragraphs: [`${what}. Pay by ${by} or its projects will be paused.`, 'Once paused, its agents, website chats and API requests stop until you pay.'],
        },
        paused: {
            subject: `${orgName}'s projects are paused`,
            paragraphs: [`${what}, so its projects are paused. Its agents, website chats and API requests have stopped.`, 'They start again as soon as you pay. Nothing was deleted.'],
        },
    }[stage];
    return {
        subject: copy.subject,
        html: launchTemplate({
            preheader: stage === 'paused' ? 'Pay to turn them back on.' : `Pay by ${by} to keep your projects running.`,
            greeting: 'Hi there,',
            paragraphs: copy.paragraphs,
            ctaText: 'Pay now',
            ctaUrl: `${CONSOLE}/${encodeURIComponent(slug)}/~/billing?pay=1`,
            footerContext: `You received this because you manage billing for ${name} on Cencori.`,
        }),
    };
}

type Row = OrgPlanColumns & { id: string; name: string | null; slug: string; billing_email: string | null; plan_overdue_email: string | null };

/** Hourly (app/api/cron/usage-bills). A send that fails is tried again the next hour. */
export async function sendOverdueEmails(db: Db, now: Date = new Date()): Promise<{ sent: number; failed: number }> {
    const result = { sent: 0, failed: 0 };
    for (let from = 0; ; from += PAGE) {
        const { data, error } = await db.from('organizations')
            .select('id, name, slug, billing_email, account_type, billing_provider, subscription_tier, subscription_status, subscription_current_period_start, subscription_current_period_end, plan_overdue_email')
            .in('subscription_tier', ['pro', 'team'])
            .order('id')
            .range(from, from + PAGE - 1);
        if (error) throw error;
        const rows = (data ?? []) as unknown as Row[];
        for (const org of rows) {
            const state = planState(org, now);
            const stage = overdueStage(state, now);
            if (!stage) continue;
            const mark = `${state.lapsedAt}|${stage}`;
            if (org.plan_overdue_email === mark) continue;
            // Marked before sending, so two runs at once send it once.
            const claim = db.from('organizations').update({ plan_overdue_email: mark } as never).eq('id', org.id);
            const { data: claimed } = await (org.plan_overdue_email === null
                ? claim.is('plan_overdue_email', null)
                : claim.eq('plan_overdue_email', org.plan_overdue_email)).select('id');
            if (!claimed?.length) continue;

            const { organizationAdminEmails } = await import('@/lib/billing/org-admin-emails');
            const to = new Set(await organizationAdminEmails(db, org.id));
            if (org.billing_email) to.add(org.billing_email.trim().toLowerCase());
            const email = overdueEmail(stage, { orgName: org.name ?? 'Your organization', slug: org.slug, state });
            if (to.size > 0 && await sendEmail({ from: 'Cencori <system@send.cencori.com>', to: [...to], ...email })) {
                result.sent += 1;
            } else {
                result.failed += 1;
                await db.from('organizations').update({ plan_overdue_email: org.plan_overdue_email } as never).eq('id', org.id).eq('plan_overdue_email', mark);
            }
        }
        if (rows.length < PAGE) return result;
    }
}

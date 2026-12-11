/**
 * A warning before credits run out.
 *
 * When a usage charge leaves an organization's balance at or below its alert
 * level, its owners and admins get one email and every project's `credits.low`
 * webhooks fire, once. The alert re-arms when the balance is back above the
 * level (a top-up). The level is organizations.low_credit_alert_usd: unset is
 * the default, 0 turns the alert off.
 */
import { createAdminClient } from '@/lib/supabaseAdmin';

export const DEFAULT_LOW_CREDIT_ALERT_USD = 1;

/** Charges come per request: look at one organization at most this often per instance. */
const CHECK_EVERY_MS = 30_000;
const lastChecked = new Map<string, number>();

export function lowCreditAlertLevel(value: unknown): number {
    const level = value === null || value === undefined ? DEFAULT_LOW_CREDIT_ALERT_USD : Number(value);
    return Number.isFinite(level) && level > 0 ? level : 0;
}

/** Call after a usage charge. Never throws; does nothing most of the time. */
export async function checkLowCredit(organizationId: string): Promise<void> {
    try {
        const now = Date.now();
        if (now - (lastChecked.get(organizationId) ?? 0) < CHECK_EVERY_MS) return;
        lastChecked.set(organizationId, now);
        if (lastChecked.size > 5_000) lastChecked.clear();

        const db = createAdminClient();
        const { data: org } = await db.from('organizations')
            .select('id, name, subscription_tier, credits_balance, low_credit_alert_usd, low_credit_alert_sent_at')
            .eq('id', organizationId).maybeSingle();
        const row = org as {
            name?: string | null; subscription_tier?: string | null; credits_balance?: number | string | null;
            low_credit_alert_usd?: number | string | null; low_credit_alert_sent_at?: string | null;
        } | null;
        if (!row || row.subscription_tier === 'enterprise') return;
        const level = lowCreditAlertLevel(row.low_credit_alert_usd);
        if (!level) return;
        const balance = Number(row.credits_balance ?? 0);

        if (balance > level) {
            // Topped up past the level: the next fall warns again.
            if (row.low_credit_alert_sent_at) {
                await db.from('organizations').update({ low_credit_alert_sent_at: null } as never).eq('id', organizationId);
            }
            return;
        }
        if (row.low_credit_alert_sent_at) return;

        // Claim the alert, so two instances charging at once send it once.
        const { data: claimed } = await db.from('organizations')
            .update({ low_credit_alert_sent_at: new Date().toISOString() } as never)
            .eq('id', organizationId).is('low_credit_alert_sent_at', null)
            .select('id');
        if (!claimed || claimed.length === 0) return;

        const payload = {
            organization_id: organizationId,
            balance_usd: Math.round(balance * 100) / 100,
            alert_level_usd: level,
            exhausted: balance <= 0,
        };
        await Promise.allSettled([notifyByEmail(db, organizationId, row.name ?? 'your organization', payload), notifyByWebhook(db, organizationId, payload)]);
    } catch (error) {
        console.warn('[LowCredit] Check failed:', error instanceof Error ? error.message : error);
    }
}

async function notifyByWebhook(db: ReturnType<typeof createAdminClient>, organizationId: string, payload: Record<string, unknown>) {
    const { data: projects } = await db.from('projects').select('id').eq('organization_id', organizationId).limit(100);
    const { triggerWebhooks } = await import('@/lib/webhooks/trigger');
    const { WEBHOOK_EVENTS } = await import('@/lib/webhooks/deliver');
    await Promise.allSettled(((projects ?? []) as Array<{ id: string }>).map((project) =>
        triggerWebhooks(project.id, WEBHOOK_EVENTS.CREDITS_LOW, { ...payload, project_id: project.id })));
}

async function notifyByEmail(db: ReturnType<typeof createAdminClient>, organizationId: string, orgName: string, payload: { balance_usd: number; alert_level_usd: number; exhausted: boolean }) {
    const { data: members } = await db.from('organization_members')
        .select('user_id, profiles:user_id(email)')
        .eq('organization_id', organizationId)
        .in('role', ['owner', 'admin']);
    const emails = ((members ?? []) as Array<{ profiles?: { email?: string } | null }>)
        .map((m) => m.profiles?.email).filter((e): e is string => !!e);
    if (emails.length === 0) return;
    const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] as string);
    const name = escape(orgName);
    const balance = `$${payload.balance_usd.toFixed(2)}`;
    const subject = payload.exhausted ? `${orgName} is out of Cencori credits` : `${orgName} has ${balance} of Cencori credits left`;
    const { sendEmail } = await import('@/lib/email/sendbyte');
    await sendEmail({
        from: 'Cencori <system@send.cencori.com>',
        to: emails,
        subject,
        html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;margin:0;padding:0;color:#111;">
<div style="max-width:560px;margin:0 auto;padding:32px 24px;">
  <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#555;">${name} has <strong style="color:#111;">${balance}</strong> of credits left, at or below the ${'$'}${payload.alert_level_usd.toFixed(2)} you're warned at.</p>
  <p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#555;">At zero, calls that run on Cencori's models and Cencori Web stop until you top up. Calls on your own provider keys, memory and knowledge search keep working on a paid plan.</p>
  <div style="text-align:center;margin:32px 0;">
    <a href="https://cencori.com/dashboard" style="display:inline-block;font-size:14px;font-weight:500;line-height:16px;color:#ffffff;background:#171413;padding:8px 12px;border-radius:8px;text-decoration:none;">Top up credits</a>
  </div>
  <p style="margin:0;font-size:13px;line-height:1.6;color:#999;">You'll hear once each time the balance falls to this level.</p>
</div>
</body></html>`,
    });
}

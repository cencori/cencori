/**
 * The organization's own monthly spending cap (docs: usage billing design,
 * 2026-12-13): a ceiling on what it pays beyond its included usage in a month.
 *
 * The database counts the month's spend on every charge and reports the alert
 * level a charge crossed (database/brimble/8500_included_usage.sql). This
 * module acts on that: one email and one `spending_cap.threshold` webhook per
 * level (50, 80, 100 percent), and at 100 percent a shared flag that makes the
 * balance gate refuse paid calls until the cap is raised or the month turns.
 * Calls on the organization's own provider keys cost nothing and keep working.
 */
import { createRedisClient, type RedisClient } from '@/lib/redis';
import { createAdminClient } from '@/lib/supabaseAdmin';

export const SPENDING_CAP_ALERT_LEVELS = [50, 80, 100] as const;

/** What a usage charge reports about the cap (charge_organization_usage). */
export interface CapChargeResult {
    period?: string | null;
    spend_usd?: number | string | null;
    spending_cap_usd?: number | string | null;
    cap_reached?: boolean | null;
    alert_pct?: number | null;
}

let redis: RedisClient | null | undefined;
function getRedis(): RedisClient | null {
    if (redis !== undefined) return redis;
    const url = process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;
    redis = url && token ? createRedisClient({ url, token }) : null;
    return redis;
}

const reachedKey = (organizationId: string) => `spending_cap:reached:${organizationId}`;

/** Seconds until a day after the period (YYYY-MM) ends, so a stale flag can't outlive its month for long. */
function secondsUntilAfterPeriod(period: string | null | undefined): number {
    const match = /^(\d{4})-(\d{2})$/.exec(period ?? '');
    if (!match) return 3 * 86400;
    const end = Date.UTC(Number(match[1]), Number(match[2]), 1) + 86400_000;
    return Math.max(60, Math.ceil((end - Date.now()) / 1000));
}

// A gate check runs on every metered request: remember the answer briefly per instance.
const LOCAL_MS = 10_000;
const local = new Map<string, { reached: boolean; at: number }>();

function remember(organizationId: string, reached: boolean): void {
    local.set(organizationId, { reached, at: Date.now() });
    if (local.size > 10_000) {
        const oldest = local.keys().next().value;
        if (oldest !== undefined) local.delete(oldest);
    }
}

/**
 * Whether the organization has reached its cap this month. Fails open: with
 * Redis unavailable the next charge still records the spend, and the cap
 * comes back into force when Redis does.
 */
export async function isSpendingCapReached(organizationId: string): Promise<boolean> {
    const seen = local.get(organizationId);
    if (seen && Date.now() - seen.at < LOCAL_MS) return seen.reached;
    const client = getRedis();
    if (!client) return false;
    try {
        const value = await client.get<string | number>(reachedKey(organizationId));
        const reached = value !== null && value !== undefined;
        remember(organizationId, reached);
        return reached;
    } catch {
        return false;
    }
}

async function setReached(organizationId: string, period: string | null | undefined): Promise<void> {
    remember(organizationId, true);
    const client = getRedis();
    if (!client) return;
    await client.set(reachedKey(organizationId), period ?? '1', { ex: secondsUntilAfterPeriod(period) }).catch(() => undefined);
}

/** After the cap is raised or removed. */
export async function clearSpendingCapReached(organizationId: string): Promise<void> {
    remember(organizationId, false);
    const client = getRedis();
    if (!client) return;
    await client.del(reachedKey(organizationId)).catch(() => undefined);
}

/** Call with every usage charge's result. Never throws. */
export async function handleCapCharge(organizationId: string, result: CapChargeResult | null | undefined): Promise<void> {
    if (!result) return;
    try {
        if (result.cap_reached) await setReached(organizationId, result.period);
        const level = Number(result.alert_pct);
        if (SPENDING_CAP_ALERT_LEVELS.includes(level as 50 | 80 | 100)) {
            const spend = Number(result.spend_usd) || 0;
            const cap = Number(result.spending_cap_usd) || 0;
            await notifyCapLevel(organizationId, { level, spend_usd: round2(spend), spending_cap_usd: round2(cap), period: result.period ?? null });
        }
    } catch (error) {
        console.warn('[SpendingCap] Handling a charge failed:', error instanceof Error ? error.message : error);
    }
}

const round2 = (n: number) => Math.round(n * 100) / 100;

interface CapAlert {
    level: number;
    spend_usd: number;
    spending_cap_usd: number;
    period: string | null;
}

async function notifyCapLevel(organizationId: string, alert: CapAlert): Promise<void> {
    const db = createAdminClient();
    const { data: org } = await db.from('organizations').select('name').eq('id', organizationId).maybeSingle();
    const name = (org as { name?: string | null } | null)?.name ?? 'your organization';
    const payload = { organization_id: organizationId, ...alert, cap_reached: alert.level >= 100 };
    await Promise.allSettled([notifyByEmail(db, organizationId, name, alert), notifyByWebhook(db, organizationId, payload)]);
}

async function notifyByWebhook(db: ReturnType<typeof createAdminClient>, organizationId: string, payload: Record<string, unknown>) {
    const { data: projects } = await db.from('projects').select('id').eq('organization_id', organizationId).limit(100);
    const { triggerWebhooks } = await import('@/lib/webhooks/trigger');
    const { WEBHOOK_EVENTS } = await import('@/lib/webhooks/deliver');
    await Promise.allSettled(((projects ?? []) as Array<{ id: string }>).map((project) =>
        triggerWebhooks(project.id, WEBHOOK_EVENTS.SPENDING_CAP_THRESHOLD, { ...payload, project_id: project.id })));
}

export function capAlertCopy(orgName: string, alert: Pick<CapAlert, 'level' | 'spend_usd' | 'spending_cap_usd'>): { subject: string; lead: string; detail: string } {
    const spend = `$${alert.spend_usd.toFixed(2)}`;
    const cap = `$${alert.spending_cap_usd.toFixed(2)}`;
    if (alert.level >= 100) {
        return {
            subject: `${orgName} reached its ${cap} Cencori spending cap`,
            lead: `${orgName} has spent ${spend} this month, reaching the ${cap} cap you set.`,
            detail: "Calls on Cencori's models, Cencori Web and other paid services are paused until you raise the cap or the month ends. Calls on your own provider keys keep working.",
        };
    }
    return {
        subject: `${orgName} has used ${alert.level}% of its Cencori spending cap`,
        lead: `${orgName} has spent ${spend} of its ${cap} monthly cap (${alert.level}%).`,
        detail: 'Paid services pause when the cap is reached. You can raise it on the billing page.',
    };
}

async function notifyByEmail(db: ReturnType<typeof createAdminClient>, organizationId: string, orgName: string, alert: CapAlert) {
    const { data: members } = await db.from('organization_members')
        .select('user_id, profiles:user_id(email)')
        .eq('organization_id', organizationId)
        .in('role', ['owner', 'admin']);
    const emails = ((members ?? []) as Array<{ profiles?: { email?: string } | null }>)
        .map((m) => m.profiles?.email).filter((e): e is string => !!e);
    if (emails.length === 0) return;
    const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] as string);
    const copy = capAlertCopy(orgName, alert);
    const { sendEmail } = await import('@/lib/email/sendbyte');
    await sendEmail({
        from: 'Cencori <system@send.cencori.com>',
        to: emails,
        subject: copy.subject,
        html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;margin:0;padding:0;color:#111;">
<div style="max-width:560px;margin:0 auto;padding:32px 24px;">
  <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#555;">${escape(copy.lead)}</p>
  <p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#555;">${escape(copy.detail)}</p>
  <div style="text-align:center;margin:32px 0;">
    <a href="https://cencori.com/dashboard" style="display:inline-block;font-size:14px;font-weight:500;line-height:16px;color:#ffffff;background:#171413;padding:8px 12px;border-radius:8px;text-decoration:none;">Open billing</a>
  </div>
  <p style="margin:0;font-size:13px;line-height:1.6;color:#999;">You'll hear once at 50%, 80% and 100% of the cap each month.</p>
</div>
</body></html>`,
    });
}

/** Set or clear (null) the cap. Re-arms the alerts and clears the reached flag. */
export async function setSpendingCap(organizationId: string, capUsd: number | null): Promise<{ ok: true; spend_usd: number; cap_reached: boolean } | { ok: false; error: string }> {
    const { data, error } = await createAdminClient().rpc('set_spending_cap', { p_org_id: organizationId, p_cap_usd: capUsd });
    if (error) return { ok: false, error: error.message };
    const result = (Array.isArray(data) ? data[0] : data) as { success?: boolean; error_message?: string; spend_usd?: number | string; cap_reached?: boolean } | null;
    if (!result?.success) return { ok: false, error: result?.error_message ?? 'Could not save the cap' };
    if (result.cap_reached) {
        const { currentIncludedPeriod } = await import('@/lib/billing/included-usage');
        await setReached(organizationId, currentIncludedPeriod());
    }
    else await clearSpendingCapReached(organizationId);
    return { ok: true, spend_usd: Number(result.spend_usd) || 0, cap_reached: Boolean(result.cap_reached) };
}

/** The cap and this month's spend, for the console and the API. */
export async function getSpendingCapState(organizationId: string): Promise<{ spending_cap_usd: number | null; spend_usd: number; period: string } | null> {
    const { data, error } = await createAdminClient().from('organizations')
        .select('spending_cap_usd, usage_spend_period, usage_spend_usd')
        .eq('id', organizationId).maybeSingle();
    if (error || !data) return null;
    const row = data as { spending_cap_usd?: number | string | null; usage_spend_period?: string | null; usage_spend_usd?: number | string | null };
    const { currentIncludedPeriod } = await import('@/lib/billing/included-usage');
    const period = currentIncludedPeriod();
    return {
        spending_cap_usd: row.spending_cap_usd === null || row.spending_cap_usd === undefined ? null : Number(row.spending_cap_usd),
        spend_usd: row.usage_spend_period === period ? round2(Number(row.usage_spend_usd) || 0) : 0,
        period,
    };
}

/**
 * Emails about a usage bill that couldn't be charged, to the organization's
 * owners, admins and billing email. See lib/billing/usage-bills.ts.
 */
import type { createAdminClient } from '@/lib/supabaseAdmin';
import type { UsageBill } from '@/lib/billing/usage-bills';

type Db = ReturnType<typeof createAdminClient>;

export type UsageBillEmailKind = 'payment_failed' | 'card_update' | 'pause_warning' | 'paused';

const CONSOLE = 'https://console.cencori.com';

export function usageBillEmailCopy(
    kind: UsageBillEmailKind,
    input: { orgName: string; number: string; amountUsd: number; code?: string; nextAttemptAt?: string | null; pauseOn?: string | null },
): { subject: string; lead: string; detail: string; button: string } {
    const amount = `$${input.amountUsd.toFixed(2)}`;
    const when = (iso: string | null | undefined) => iso
        ? new Date(iso).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'Africa/Lagos' })
        : null;
    const pause = when(input.pauseOn);
    switch (kind) {
        case 'card_update':
            return {
                subject: `Update the card for ${input.orgName}'s Cencori bill`,
                lead: `We couldn't charge ${amount} for bill ${input.number}: ${input.code === 'expired_card' ? 'the card has expired' : input.code === 'card_required' ? 'there is no saved card' : 'the bank declined the card'}.`,
                detail: `Add or choose another card and we'll charge it straight away.${pause ? ` If the bill is still unpaid on ${pause}, calls beyond your credits pause.` : ''}`,
                button: 'Update card',
            };
        case 'pause_warning':
            return {
                subject: `${input.orgName}'s Cencori bill is unpaid: paid usage pauses in 3 days`,
                lead: `Bill ${input.number} for ${amount} is still unpaid.`,
                detail: `On ${pause ?? 'the seventh day'}, calls beyond your credits and included usage pause until it's paid. Calls on your own provider keys keep working.`,
                button: 'Pay the bill',
            };
        case 'paused':
            return {
                subject: `${input.orgName}'s paid Cencori usage is paused`,
                lead: `Bill ${input.number} for ${amount} has been unpaid for 7 days, so calls beyond your credits and included usage are paused.`,
                detail: 'They resume as soon as the bill is paid. Calls on your own provider keys, and anything your credits cover, keep working.',
                button: 'Pay the bill',
            };
        case 'payment_failed':
        default: {
            const next = when(input.nextAttemptAt);
            return {
                subject: `We couldn't charge ${input.orgName}'s Cencori bill`,
                lead: `The charge of ${amount} for bill ${input.number} didn't go through${input.code === 'insufficient_funds' ? ': the card had insufficient funds' : ''}.`,
                detail: `${next ? `We'll try again on ${next}. ` : ''}You can also choose another card now.${pause ? ` If it's still unpaid on ${pause}, calls beyond your credits pause.` : ''}`,
                button: 'Open billing',
            };
        }
    }
}

export async function sendUsageBillEmail(
    db: Db,
    bill: UsageBill,
    kind: UsageBillEmailKind,
    extra: { code?: string; nextAttemptAt?: string | null } = {},
): Promise<void> {
    const { data: org } = await db.from('organizations').select('name, slug, billing_email').eq('id', bill.organization_id).maybeSingle();
    const o = org as { name?: string | null; slug?: string | null; billing_email?: string | null } | null;
    const { data: members } = await db.from('organization_members')
        .select('user_id, profiles:user_id(email)')
        .eq('organization_id', bill.organization_id)
        .in('role', ['owner', 'admin']);
    const emails = new Set(((members ?? []) as Array<{ profiles?: { email?: string } | null }>)
        .map((m) => m.profiles?.email).filter((e): e is string => !!e));
    if (o?.billing_email) emails.add(o.billing_email);
    if (emails.size === 0) return;

    const failedAt = bill.failed_at ?? new Date().toISOString();
    const pauseOn = new Date(new Date(failedAt).getTime() + 7 * 86_400_000).toISOString();
    const copy = usageBillEmailCopy(kind, {
        orgName: o?.name ?? 'Your organization',
        number: bill.number,
        amountUsd: Number(bill.usage_usd),
        code: extra.code ?? bill.failure_code ?? undefined,
        nextAttemptAt: extra.nextAttemptAt ?? bill.next_attempt_at,
        pauseOn: kind === 'paused' ? null : pauseOn,
    });
    const link = o?.slug ? `${CONSOLE}/${encodeURIComponent(o.slug)}/~/billing${kind === 'card_update' ? '?card=update' : ''}` : `${CONSOLE}`;
    const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] as string);
    const { sendEmail } = await import('@/lib/email/sendbyte');
    await sendEmail({
        from: 'Cencori <system@send.cencori.com>',
        to: [...emails],
        subject: copy.subject,
        html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;margin:0;padding:0;color:#111;">
<div style="max-width:560px;margin:0 auto;padding:32px 24px;">
  <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#555;">${escape(copy.lead)}</p>
  <p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#555;">${escape(copy.detail)}</p>
  <div style="text-align:center;margin:32px 0;">
    <a href="${escape(link)}" style="display:inline-block;font-size:14px;font-weight:500;line-height:16px;color:#ffffff;background:#171413;padding:8px 12px;border-radius:8px;text-decoration:none;">${escape(copy.button)}</a>
  </div>
  <p style="margin:0;font-size:13px;line-height:1.6;color:#999;">You're receiving this because you manage billing for ${escape(o?.name ?? 'this organization')} on Cencori.</p>
</div>
</body></html>`,
    });
}

/**
 * Billing afterwards: bills for usage beyond included usage and credits,
 * charged to the organization's default saved card: a dollar card through
 * Stripe, a naira card through Bachs.
 *
 * The database decides what to bill and when (database/brimble/8700_usage_bills.sql):
 * a period bill on the renewal day ($5 or more; less rolls over), an early bill
 * once unbilled usage reaches 80% of the credit limit, a final bill when
 * billing afterwards ends. This module charges each bill and records
 * the outcome:
 *
 *   chargeBill        mark the attempt, charge the card (USD, or naira at
 *                     ₦1,500/$ on a naira card, where Bachs adds its fee on top)
 *   settleFromPayment paid / failed from a payment's status
 *   handleUsageBillCollection  the same from the collection.* webhook
 *   runUsageBilling   the hourly cron: period bills, retries, stuck charges,
 *                     the warning 3 days before a pause, and pauses
 *
 * Failures: insufficient funds retries on days 1, 3 and 5; an expired or
 * unusable card waits for a new one (emailed straight away, with a link).
 * Seven days unpaid pauses paid calls beyond credits and included usage.
 */
import { createAdminClient } from '@/lib/supabaseAdmin';
import { platformPricesLive } from './platform-pricing';
import { chargeStripeCard, getStripePayment } from '@/lib/billing/stripe';
import { chargeSavedCard, getPayment, type BachsCollectionData, type BachsOffSessionPayment } from '@/lib/bachsClient';
import { CREDIT_NGN_PER_USD } from '@/lib/billing/credit-pricing';
import { CATEGORY_LABELS, type UsageCategory } from '@/lib/billing/meters';
import type { BachsInvoiceDocument, InvoiceOrg } from '@/lib/billing/bachs-invoices';
import { sendUsageBillEmail, type UsageBillEmailKind } from '@/lib/billing/usage-bill-emails';

type Db = ReturnType<typeof createAdminClient>;

export const MIN_PERIOD_BILL_USD = 5;
const PAUSE_AFTER_DAYS = 7;
const WARN_BEFORE_PAUSE_DAYS = 3;

export interface UsageBill {
    id: string;
    organization_id: string;
    number: string;
    kind: 'period' | 'early' | 'final';
    period_key: string | null;
    period_starts: string | null;
    period_ends: string | null;
    usage_usd: number | string;
    currency: string;
    fx_rate: number | string;
    amount: number | string | null;
    charged_amount: number | string | null;
    status: 'open' | 'processing' | 'paid' | 'failed' | 'void';
    bachs_payment_id: string | null;
    attempts: number;
    next_attempt_at: string | null;
    failure_code: string | null;
    failure_message: string | null;
    failed_at: string | null;
    lines: Array<{ category: string; amount_usd: number | string; included_usd: number | string }>;
    notified: Record<string, string>;
    created_at: string;
    paid_at: string | null;
}

/** Codes where a new card, not waiting, fixes it. */
const CARD_CODES = new Set(['expired_card', 'card_unusable', 'card_required', 'authentication_not_completed', 'bank_declined']);

const isStripePayment = (id: string) => id.startsWith('pi_');

const reference = (billId: string, attempt: number) => `usage_bill:${billId}:${attempt}`;
const idempotencyKey = (billId: string, attempt: number) => `usage-bill-${billId}-${attempt}`;

export function parseBillReference(value: string | null | undefined): { billId: string; attempt: number } | null {
    const m = /^usage_bill:([0-9a-f-]{36}):(\d+)$/.exec(value ?? '');
    return m ? { billId: m[1], attempt: Number(m[2]) } : null;
}

/** What the card is charged for a bill, before Bachs's fee if it's there: USD, or naira on a naira card. */
export function billCharge(usageUsd: number, cardCurrency: string | null | undefined): { currency: 'USD' | 'NGN'; fxRate: number; amount: string } {
    if ((cardCurrency ?? '').toUpperCase() === 'NGN') {
        return { currency: 'NGN', fxRate: CREDIT_NGN_PER_USD, amount: (Math.round(usageUsd * CREDIT_NGN_PER_USD * 100) / 100).toFixed(2) };
    }
    return { currency: 'USD', fxRate: 1, amount: (Math.round(usageUsd * 100) / 100).toFixed(2) };
}

/** Normalizes Bachs payment statuses to ours; null while it's still settling. */
export function paymentOutcome(status: string | null | undefined): 'paid' | 'failed' | null {
    const s = (status ?? '').toLowerCase();
    if (s === 'succeeded' || s === 'paid' || s === 'successful' || s === 'success') return 'paid';
    if (s === 'failed' || s === 'declined' || s === 'canceled' || s === 'cancelled' || s === 'abandoned' || s === 'expired') return 'failed';
    return null;
}

// One early-bill request per organization a minute: charges past 80% all ask.
const recentEarly = new Map<string, number>();

/** Bill now: unbilled usage has reached 80% of the credit limit. Called after a charge; never throws. */
export async function requestEarlyBill(organizationId: string, db: Db = createAdminClient()): Promise<void> {
    const now = Date.now();
    if ((recentEarly.get(organizationId) ?? 0) > now - 60_000) return;
    recentEarly.set(organizationId, now);
    try {
        const { data, error } = await db.rpc('create_usage_bill', { p_org_id: organizationId, p_kind: 'early', p_min_usd: 0 });
        if (error) throw error;
        const result = data as { bill_id?: string; existing?: boolean } | null;
        if (result?.bill_id && !result.existing) await chargeBill(result.bill_id, db);
    } catch (error) {
        console.error('[usage-bills] Early bill failed', { organizationId, error });
    }
}

/** Charge a bill's next attempt. Returns what happened. */
export async function chargeBill(billId: string, db: Db = createAdminClient()): Promise<'sent' | 'paid' | 'failed' | 'busy' | 'missing'> {
    const { data: mark } = await db.rpc('settle_usage_bill', { p_bill_id: billId, p_status: 'processing' });
    const marked = mark as { success?: boolean; attempt?: number; error_code?: string } | null;
    if (!marked?.success) return marked?.error_code === 'in_progress' ? 'busy' : 'missing';
    return sendCharge(billId, marked.attempt ?? 1, db);
}

/** Send (or, with the same key, re-send) one attempt's charge. */
async function sendCharge(billId: string, attempt: number, db: Db): Promise<'sent' | 'paid' | 'failed' | 'missing'> {
    const { data: bill } = await db.from('usage_bills').select('*').eq('id', billId).maybeSingle();
    if (!bill) return 'missing';
    const b = bill as UsageBill;
    const { data: account } = await db.from('billing_accounts')
        .select('bachs_customer_id, stripe_customer_id, card_provider, default_payment_method_id, card_currency')
        .eq('organization_id', b.organization_id)
        .maybeSingle();
    const acct = account as { bachs_customer_id: string | null; stripe_customer_id?: string | null; card_provider?: string | null; default_payment_method_id: string | null; card_currency: string | null } | null;
    const onStripe = acct?.card_provider === 'stripe';
    const customer = onStripe ? acct?.stripe_customer_id : acct?.bachs_customer_id;
    if (!customer || !acct?.default_payment_method_id) {
        return recordFailure(b, null, 'card_required', 'No saved card to charge', db);
    }

    const charge = billCharge(Number(b.usage_usd), acct.card_currency);
    await db.from('usage_bills').update({
        currency: charge.currency, fx_rate: charge.fxRate, amount: Number(charge.amount),
        payment_method_id: acct.default_payment_method_id, updated_at: new Date().toISOString(),
    }).eq('id', b.id);

    let payment: BachsOffSessionPayment;
    try {
        const shared = {
            amount: charge.amount,
            description: `Cencori usage, bill ${b.number}`,
            idempotencyKey: idempotencyKey(b.id, attempt),
            metadata: { purchase_type: 'usage_bill', bill_id: b.id, organization_id: b.organization_id, attempt: String(attempt) },
        };
        payment = onStripe
            ? await chargeStripeCard({ ...shared, customerId: customer, paymentMethodId: acct.default_payment_method_id })
            : await chargeSavedCard({ ...shared, customer, currency: charge.currency, reference: reference(b.id, attempt) });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const code = /NO_SAVED_PAYMENT_METHOD/i.test(message) ? 'card_required' : 'processing_error';
        return recordFailure(b, null, code, message.slice(0, 300), db);
    }

    await db.from('usage_bills').update({ bachs_payment_id: payment.payment_id, updated_at: new Date().toISOString() })
        .eq('id', b.id).eq('attempts', attempt).eq('status', 'processing');
    const outcome = await settleFromPayment({ ...b, attempts: attempt, status: 'processing' }, payment, db);
    return outcome ?? 'sent';
}

/** Settle a bill from a payment's status; null while it's still settling. */
export async function settleFromPayment(bill: UsageBill, payment: BachsOffSessionPayment, db: Db = createAdminClient()): Promise<'paid' | 'failed' | null> {
    const outcome = paymentOutcome(payment.status);
    if (outcome === 'paid') {
        await db.rpc('settle_usage_bill', {
            p_bill_id: bill.id, p_status: 'paid', p_payment_id: payment.payment_id,
            p_charged_amount: payment.amount ? Number(payment.amount) : null,
        });
        // Bachs's payments are recorded by its webhook.
        if (isStripePayment(payment.payment_id)) {
            const { recordStripePayment } = await import('@/lib/billing/stripe-events');
            await recordStripePayment(payment.payment_id, { organizationId: bill.organization_id, productType: 'usage_bill' }, db);
        }
        return 'paid';
    }
    if (outcome === 'failed') {
        await recordFailure(bill, payment.payment_id, payment.failure_code || 'bank_declined', payment.failure_message ?? null, db);
        return 'failed';
    }
    return null;
}

async function recordFailure(bill: UsageBill, paymentId: string | null, code: string, message: string | null, db: Db): Promise<'failed'> {
    const { data } = await db.rpc('settle_usage_bill', {
        p_bill_id: bill.id, p_status: 'failed', p_payment_id: paymentId,
        p_failure_code: code, p_failure_message: message,
    });
    const result = data as { first_failure?: boolean; next_attempt_at?: string | null } | null;
    // Email on the first failure, and whenever a new card is what it needs.
    if (result?.first_failure || CARD_CODES.has(code)) {
        await notify(bill, CARD_CODES.has(code) ? 'card_update' : 'payment_failed', db, { code, nextAttemptAt: result?.next_attempt_at ?? null });
    }
    return 'failed';
}

/**
 * A usage bill's collection.succeeded / collection.failed. Matched by the
 * charge's reference (bill and attempt); an older attempt's event is ignored.
 * Returns false when the event isn't a usage bill's.
 */
export async function handleUsageBillCollection(data: BachsCollectionData, succeeded: boolean, db: Db = createAdminClient()): Promise<boolean> {
    const ref = parseBillReference(data.reference)
        ?? (data.metadata?.purchase_type === 'usage_bill' && data.metadata.bill_id
            ? { billId: data.metadata.bill_id, attempt: Number(data.metadata.attempt) || 0 }
            : null);
    if (!ref) return false;
    const { data: bill } = await db.from('usage_bills').select('*').eq('id', ref.billId).maybeSingle();
    if (!bill) return true;
    const b = bill as UsageBill;
    if (ref.attempt && ref.attempt !== b.attempts && !succeeded) return true;
    await settleFromPayment(b, {
        payment_id: b.bachs_payment_id ?? data.charge_id ?? '',
        status: succeeded ? 'succeeded' : 'failed',
        amount: data.amount,
        currency: data.currency,
        failure_code: data.failure_code ?? null,
        failure_message: data.reason ?? null,
    }, db);
    return true;
}

/** A new card was saved or made default: retry what's failed now. */
export async function retryFailedBills(organizationId: string, db: Db = createAdminClient()): Promise<number> {
    const { data } = await db.from('usage_bills').select('id').eq('organization_id', organizationId).eq('status', 'failed');
    const ids = ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
    for (const id of ids) await chargeBill(id, db);
    return ids.length;
}

/** The hourly cron. */
export async function runUsageBilling(db: Db = createAdminClient(), now: Date = new Date()): Promise<Record<string, number>> {
    const counts = { defaulted_on: 0, period_bills: 0, early_bills: 0, retries: 0, checked: 0, warned: 0, paused: 0 };

    // 0. Billing afterwards is on by default from the platform price start: Pro
    //    organizations with a saved card that haven't turned it off.
    if (platformPricesLive(now)) {
        const { data: turnedOn, error: defaultError } = await db.rpc('enable_default_postpaid', {});
        if (defaultError) console.error('[usage-bills] Could not turn on billing afterwards by default', defaultError);
        else counts.defaulted_on = ((turnedOn ?? []) as string[]).length;
    }

    // 1. Renewal day: period bills ($5+), and final bills.
    const { data: created, error } = await db.rpc('run_period_bills', { p_min_usd: MIN_PERIOD_BILL_USD });
    if (error) throw error;
    for (const id of (created ?? []) as string[]) {
        counts.period_bills++;
        await chargeBill(id, db);
    }

    // 2. Early bills a charge didn't ask for (a lost request).
    const { data: near } = await db.from('organizations')
        .select('id, unbilled_usage_usd, postpaid_credit_limit_usd')
        .eq('postpaid_enabled', true)
        .gt('unbilled_usage_usd', 0);
    for (const o of (near ?? []) as Array<{ id: string; unbilled_usage_usd: number | string; postpaid_credit_limit_usd: number | string }>) {
        if (Number(o.unbilled_usage_usd) >= 0.8 * Number(o.postpaid_credit_limit_usd)) {
            recentEarly.delete(o.id);
            await requestEarlyBill(o.id, db);
            counts.early_bills++;
        }
    }

    // 3. Retries that are due.
    const { data: due } = await db.from('usage_bills').select('id')
        .eq('status', 'failed').not('next_attempt_at', 'is', null).lte('next_attempt_at', now.toISOString());
    for (const r of (due ?? []) as Array<{ id: string }>) {
        counts.retries++;
        await chargeBill(r.id, db);
    }

    // 4. Charges with no outcome after 10 minutes: ask what became of them (or re-send the same attempt to learn its payment).
    const { data: stuck } = await db.from('usage_bills').select('*')
        .eq('status', 'processing').lte('updated_at', new Date(now.getTime() - 10 * 60_000).toISOString());
    for (const bill of (stuck ?? []) as UsageBill[]) {
        counts.checked++;
        try {
            if (bill.bachs_payment_id) await settleFromPayment(bill, await (isStripePayment(bill.bachs_payment_id) ? getStripePayment : getPayment)(bill.bachs_payment_id), db);
            else await sendCharge(bill.id, bill.attempts, db);
        } catch (err) {
            console.error('[usage-bills] Could not check a charge', { bill: bill.id, err });
        }
    }

    // 5. Three days before the pause.
    const warnBefore = new Date(now.getTime() - (PAUSE_AFTER_DAYS - WARN_BEFORE_PAUSE_DAYS) * 86_400_000).toISOString();
    const { data: overdue } = await db.from('usage_bills').select('*')
        .eq('status', 'failed').lte('failed_at', warnBefore);
    for (const bill of (overdue ?? []) as UsageBill[]) {
        if (bill.notified?.pause_warning) continue;
        await notify(bill, 'pause_warning', db);
        counts.warned++;
    }

    // 6. Seven days unpaid: pause.
    const { data: paused } = await db.rpc('pause_overdue_postpaid');
    for (const orgId of (paused ?? []) as string[]) {
        counts.paused++;
        const { data: bill } = await db.from('usage_bills').select('*')
            .eq('organization_id', orgId).eq('status', 'failed').order('failed_at').limit(1).maybeSingle();
        if (bill) await notify(bill as UsageBill, 'paused', db);
    }
    return counts;
}

async function notify(bill: UsageBill, kind: UsageBillEmailKind, db: Db, extra: { code?: string; nextAttemptAt?: string | null } = {}): Promise<void> {
    try {
        await sendUsageBillEmail(db, bill, kind, extra);
        await db.from('usage_bills').update({ notified: { ...(bill.notified ?? {}), [kind]: new Date().toISOString() } }).eq('id', bill.id);
    } catch (error) {
        console.error('[usage-bills] Email failed', { bill: bill.id, kind, error });
    }
}

/** The organization's bills, newest first, for Billing > Invoices. */
export async function listUsageBills(organizationId: string, db: Db = createAdminClient()): Promise<UsageBill[]> {
    const { data, error } = await db.from('usage_bills').select('*')
        .eq('organization_id', organizationId).neq('status', 'void')
        .order('created_at', { ascending: false }).limit(100);
    if (error) {
        if (error.code === '42P01' || error.code === 'PGRST205') return []; // Before the migration runs.
        throw error;
    }
    return (data ?? []) as UsageBill[];
}

function periodLabel(bill: UsageBill): string {
    if (!bill.period_starts || !bill.period_ends) return '';
    const fmt = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Africa/Lagos' });
    return `${fmt(new Date(bill.period_starts))} to ${fmt(new Date(new Date(bill.period_ends).getTime() - 1))}`;
}

/** A paid bill as an invoice: usage by category, then the card fee. */
export function composeUsageInvoice(org: InvoiceOrg, bill: UsageBill): BachsInvoiceDocument {
    const usage = Number(bill.usage_usd);
    const fx = Number(bill.fx_rate) || 1;
    const charged = bill.charged_amount != null ? Number(bill.charged_amount) / fx : null;
    const fee = charged != null ? Math.max(0, Math.round((charged - usage) * 100) / 100) : 0;
    const period = periodLabel(bill);
    const kind = bill.kind === 'early' ? 'Usage billed early on reaching 80% of the credit limit'
        : bill.kind === 'final' ? 'Final usage bill' : 'Usage for the billing period';

    const byCategory = (bill.lines ?? []).map((l) => ({
        title: CATEGORY_LABELS[l.category as UsageCategory] ?? l.category,
        amount: Math.round((Number(l.amount_usd) - Number(l.included_usd)) * 100) / 100,
    })).filter((l) => l.amount > 0);
    const listed = Math.round(byCategory.reduce((s, l) => s + l.amount, 0) * 100) / 100;
    // Credits and earlier bills in the period cover some usage: the bill is the rest.
    const lines: BachsInvoiceDocument['lines'] = listed > 0 && Math.abs(listed - usage) < 0.01
        ? byCategory.map((l) => ({ title: l.title, detail: period ? `Usage, ${period}` : 'Usage', amountUsd: l.amount }))
        : [{ title: 'Usage', detail: `${kind}${period ? `, ${period}` : ''}${byCategory.length ? ` (${byCategory.map((l) => l.title).join(', ')})` : ''}`, amountUsd: usage }];
    if (fee > 0) lines.push({ title: 'Card Processing Fee', detail: 'Charged by our payment processor', amountUsd: fee });

    const notes = [
        bill.status === 'paid' ? 'This invoice is for a payment already received. No balance is due.' : 'This bill has not been paid yet.',
        `${kind}, after included usage and credits.`,
    ];
    if (bill.currency === 'NGN' && bill.charged_amount != null) {
        notes.push(`Charged ₦${Number(bill.charged_amount).toLocaleString('en-US', { minimumFractionDigits: 2 })} to your card at ₦${fx.toLocaleString('en-US')} per dollar.`);
    }
    return {
        number: bill.number,
        paidAt: bill.paid_at ?? bill.created_at,
        chargeId: bill.bachs_payment_id ?? bill.number,
        org,
        lines,
        totalUsd: Math.round((usage + fee) * 100) / 100,
        netCreditsUsd: 0,
        notes,
    };
}


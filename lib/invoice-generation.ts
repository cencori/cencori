/**
 * Invoices for a project's customers.
 *
 * An invoice is cut from the usage ledger (end_user_usage_events) by
 * claim_end_user_invoice: the customer's production usage in a period that is
 * on no invoice yet, in one currency. So usage is never billed twice, whatever
 * dates are chosen, and test traffic is never billed. Voiding releases the
 * usage to be billed again.
 *
 * Collecting: through the organization's Stripe Connect account, or the
 * project's own Paystack or Flutterwave account (a payment link). An invoice
 * can also be marked paid by hand. When an invoice is paid, Cencori's fee
 * (INVOICE_FEE_PERCENT of it) goes on the organization's Cencori bill.
 */

import 'server-only';

import { createAdminClient } from '@/lib/supabaseAdmin';
import { createEndUserInvoice, voidEndUserStripeInvoice } from '@/lib/stripe-connect';
import { writeAuditLog } from '@/lib/audit-log';
import { decryptApiKey, encryptApiKey } from '@/lib/encryption';
import { getMainSiteUrl } from '@/lib/main-site-url';
import { PLATFORM_PRICES_START } from '@/lib/billing/platform-prices';
import { PAYMENT_PROVIDERS, PaymentProviderError } from '@/lib/integrations/payment-providers';

type Admin = ReturnType<typeof createAdminClient>;

/** Cencori's fee on each paid customer invoice, as a percentage of it. */
export const INVOICE_FEE_PERCENT = 1;
/** The fee starts with the platform prices, so projects get the same notice. */
export const INVOICE_FEE_START = PLATFORM_PRICES_START;

export type InvoiceRail = 'stripe' | 'paystack' | 'flutterwave';
export type BillingCycle = 'daily' | 'weekly' | 'monthly';

// ──────────────────────────────────────────────
// Periods
// ──────────────────────────────────────────────

const DAY_MS = 86_400_000;
const utcDay = (date: Date) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

/**
 * The last complete period of a billing cycle, in UTC, end exclusive: daily is
 * yesterday, weekly the last full Monday-to-Monday week, monthly last month.
 */
export function lastCompletePeriod(cycle: BillingCycle, now = new Date()): { start: Date; end: Date } {
    const today = utcDay(now);
    if (cycle === 'daily') return { start: new Date(today.getTime() - DAY_MS), end: today };
    if (cycle === 'weekly') {
        const sinceMonday = (today.getUTCDay() + 6) % 7;
        const end = new Date(today.getTime() - sinceMonday * DAY_MS);
        return { start: new Date(end.getTime() - 7 * DAY_MS), end };
    }
    const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    return { start: new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 1, 1)), end };
}

/** A period from two YYYY-MM-DD dates, the end exclusive. Null when they don't make one. */
export function parsePeriod(start: unknown, end: unknown): { start: Date; end: Date } | null {
    const read = (value: unknown) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null);
    const s = read(start);
    const e = read(end);
    if (!s || !e || Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e <= s) return null;
    return { start: s, end: e };
}

const ymd = (date: Date) => date.toISOString().slice(0, 10);

// ──────────────────────────────────────────────
// Payment accounts (Paystack, Flutterwave)
// ──────────────────────────────────────────────

export interface InvoicePaymentAccount {
    provider: 'paystack' | 'flutterwave';
    mode: 'live' | 'test';
    currency: string;
    connected_at: string;
}

export async function getInvoicePaymentAccount(db: Admin, projectId: string): Promise<(InvoicePaymentAccount & { encrypted_key: string }) | null> {
    const { data } = await db.from('end_user_payment_accounts').select('provider, mode, currency, connected_at, encrypted_key').eq('project_id', projectId).maybeSingle();
    return (data as (InvoicePaymentAccount & { encrypted_key: string }) | null) ?? null;
}

export async function connectInvoicePayments(db: Admin, opts: { projectId: string; organizationId: string; provider: 'paystack' | 'flutterwave'; secretKey: string }): Promise<{ ok: true; account: InvoicePaymentAccount } | { ok: false; status: number; message: string }> {
    const provider = PAYMENT_PROVIDERS[opts.provider];
    const key = opts.secretKey.trim();
    const mode = provider.keyMode(key);
    if (!mode) return { ok: false, status: 400, message: `That isn't a ${provider.name} secret key. ${provider.keyHelp}` };
    let currency: string;
    try {
        ({ currency } = await provider.connect(key));
    } catch (error) {
        return { ok: false, status: 422, message: error instanceof PaymentProviderError && error.status >= 400 && error.status < 500 ? `${provider.name} didn't accept that key.` : `Couldn't reach ${provider.name} to check the key. Try again.` };
    }
    const account = { provider: opts.provider, mode, currency: currency.toUpperCase(), connected_at: new Date().toISOString() };
    const { error } = await db.from('end_user_payment_accounts').upsert({ project_id: opts.projectId, encrypted_key: encryptApiKey(key, opts.organizationId), ...account }, { onConflict: 'project_id' });
    if (error) return { ok: false, status: 502, message: "Couldn't save the key. Try again." };
    return { ok: true, account };
}

export async function disconnectInvoicePayments(db: Admin, projectId: string): Promise<void> {
    await db.from('end_user_payment_accounts').delete().eq('project_id', projectId);
}

// ──────────────────────────────────────────────
// Generating
// ──────────────────────────────────────────────

interface InvoiceRow {
    id: string;
    project_id: string;
    end_user_id: string;
    status: string;
    currency: string;
    total: number | string;
    total_usd: number | string;
    period_start: string;
    period_end: string;
    period_end_at: string | null;
    line_items: Array<{ item: string; quantity: number; tokens: number; amount: number }>;
    stripe_invoice_id: string | null;
    payment_provider: string | null;
    payment_reference: string | null;
    payment_url: string | null;
}

const INVOICE_COLUMNS = 'id, project_id, end_user_id, status, currency, total, total_usd, period_start, period_end, period_end_at, line_items, stripe_invoice_id, payment_provider, payment_reference, payment_url';

export interface GeneratedInvoice {
    invoiceId: string;
    endUserId: string;
    externalId: string;
    currency: string;
    total: number;
    status: 'draft' | 'sent';
    paymentUrl: string | null;
}

export interface GenerateInvoiceParams {
    projectId: string;
    organizationId: string;
    /** YYYY-MM-DD, end exclusive. Both or neither: neither means the last complete period of the project's cycle. */
    periodStart?: string;
    periodEnd?: string;
    endUserIds?: string[];
    /** Send each invoice for payment as it is made (Stripe, Paystack or Flutterwave, whichever takes its currency). */
    send?: boolean;
    actorId?: string;
    actorEmail?: string | null;
}

export async function generateInvoices(params: GenerateInvoiceParams): Promise<{
    period: { start: string; end: string };
    generated: GeneratedInvoice[];
    skipped: { endUserId: string; reason: string }[];
    errors: { endUserId: string; error: string }[];
}> {
    const db = createAdminClient();
    const generated: GeneratedInvoice[] = [];
    const skipped: { endUserId: string; reason: string }[] = [];
    const errors: { endUserId: string; error: string }[] = [];

    let period: { start: Date; end: Date } | null;
    if (params.periodStart || params.periodEnd) {
        period = parsePeriod(params.periodStart, params.periodEnd);
        if (!period) throw new InvoiceError(400, 'The period needs a start and end date (YYYY-MM-DD), the end after the start.');
    } else {
        const { data: project } = await db.from('projects').select('billing_cycle').eq('id', params.projectId).maybeSingle();
        const cycle = ((project as { billing_cycle?: string } | null)?.billing_cycle ?? 'monthly') as BillingCycle;
        period = lastCompletePeriod(['daily', 'weekly', 'monthly'].includes(cycle) ? cycle : 'monthly');
    }
    if (period.end.getTime() > Date.now() + DAY_MS) throw new InvoiceError(400, "The period can't end in the future.");

    // Who has unbilled usage up to the end of the period, in which currencies:
    // distinct pairs from SQL, however many events there are.
    const { data: pending, error: pendingError } = await db.rpc('end_user_invoice_candidates', {
        p_project_id: params.projectId,
        p_end: period.end.toISOString(),
        p_end_user_ids: params.endUserIds?.length ? params.endUserIds : null,
    });
    if (pendingError) throw new Error(`Couldn't read usage: ${pendingError.message}`);
    const pairs = new Map<string, { endUserId: string; currency: string }>();
    for (const row of (pending ?? []) as Array<{ end_user_id: string; currency: string }>) {
        pairs.set(`${row.end_user_id}:${row.currency}`, { endUserId: row.end_user_id, currency: row.currency });
    }

    const userIds = [...new Set([...pairs.values()].map((p) => p.endUserId))];
    const { data: users } = userIds.length
        ? await db.from('end_users').select('id, external_id').in('id', userIds)
        : { data: [] };
    const externalOf = new Map(((users ?? []) as Array<{ id: string; external_id: string }>).map((u) => [u.id, u.external_id]));

    for (const { endUserId, currency } of pairs.values()) {
        try {
            const { data, error } = await db.rpc('claim_end_user_invoice', {
                p_project_id: params.projectId,
                p_end_user_id: endUserId,
                p_currency: currency,
                p_start: period.start.toISOString(),
                p_end: period.end.toISOString(),
            });
            if (error) throw new Error(error.message);
            const claimed = data as { invoice_id: string; total: number } | null;
            if (!claimed?.invoice_id) {
                skipped.push({ endUserId, reason: `Nothing to bill in ${currency}` });
                continue;
            }
            let status: 'draft' | 'sent' = 'draft';
            let paymentUrl: string | null = null;
            if (params.send) {
                const sent = await sendInvoice(db, claimed.invoice_id, params.organizationId);
                if (sent.ok) {
                    status = 'sent';
                    paymentUrl = sent.paymentUrl;
                } else {
                    errors.push({ endUserId, error: `Invoice made but not sent: ${sent.message}` });
                }
            }
            generated.push({ invoiceId: claimed.invoice_id, endUserId, externalId: externalOf.get(endUserId) ?? endUserId, currency, total: Number(claimed.total), status, paymentUrl });
        } catch (error) {
            errors.push({ endUserId, error: error instanceof Error ? error.message : 'Unknown error' });
        }
    }

    if (params.actorId) {
        writeAuditLog({
            organizationId: params.organizationId,
            projectId: params.projectId,
            category: 'billing',
            action: 'created',
            resourceType: 'end_user_invoices',
            resourceId: params.projectId,
            actorId: params.actorId,
            actorEmail: params.actorEmail || null,
            actorType: 'user',
            description: `Generated ${generated.length} invoice(s) for ${ymd(period.start)} to ${ymd(period.end)}`,
            metadata: { period_start: ymd(period.start), period_end: ymd(period.end), generated: generated.length, skipped: skipped.length, errors: errors.length, send: Boolean(params.send) },
        });
    }

    return { period: { start: ymd(period.start), end: ymd(period.end) }, generated, skipped, errors };
}

export class InvoiceError extends Error {
    constructor(readonly status: number, message: string) {
        super(message);
    }
}

// ──────────────────────────────────────────────
// Sending
// ──────────────────────────────────────────────

const ITEM_LABELS: Record<string, string> = {
    requests: 'AI usage',
    'runtime.runs': 'Agent runs',
    'runtime.delegations': 'Subagent runs',
    'runtime.sessions': 'Agent conversation turns',
    'apps.tool_calls': 'App actions',
    'memory.searches': 'Memory searches',
    'memory.rag': 'Knowledge searches',
    'memory.writes': 'Memories saved',
    'vision.documents': 'Document pages',
    'web.browse': 'Browser time',
    'web.agent_browser': 'Browser time',
    'web.proxy_data': 'Browser data',
    'channels.whatsapp': 'WhatsApp messages',
};

export function invoiceItemLabel(item: string): string {
    return ITEM_LABELS[item] ?? item.replace(/[._/]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

/**
 * Send a draft invoice for payment: Paystack or Flutterwave when the project
 * has one connected in the invoice's currency, else Stripe Connect. The
 * customer needs an email address.
 */
export async function sendInvoice(db: Admin, invoiceId: string, organizationId: string): Promise<{ ok: true; paymentUrl: string | null; rail: InvoiceRail } | { ok: false; message: string }> {
    const { data } = await db.from('end_user_invoices').select(INVOICE_COLUMNS).eq('id', invoiceId).maybeSingle();
    const invoice = data as InvoiceRow | null;
    if (!invoice) return { ok: false, message: 'Invoice not found.' };
    if (invoice.status !== 'draft') return { ok: false, message: `This invoice is ${invoice.status}, not a draft.` };

    const { data: user } = await db.from('end_users').select('external_id, display_name, email').eq('id', invoice.end_user_id).maybeSingle();
    const customer = user as { external_id: string; display_name: string | null; email: string | null } | null;
    if (!customer?.email) return { ok: false, message: 'The customer has no email address. Add one with the end users API, then send it.' };

    const total = Number(invoice.total);
    const description = `${invoiceItemLabel('requests')}, ${invoice.period_start} to ${invoice.period_end}`;
    const account = await getInvoicePaymentAccount(db, invoice.project_id);

    if (account && account.currency === invoice.currency) {
        const provider = PAYMENT_PROVIDERS[account.provider];
        const reference = `cinv_${invoice.id.replace(/-/g, '')}`;
        try {
            const key = decryptApiKey(account.encrypted_key, organizationId);
            const { link, providerRef } = await provider.start(key, {
                reference,
                amount: total,
                currency: invoice.currency,
                description,
                email: customer.email,
                returnUrl: getMainSiteUrl(`/api/billing/invoice-return?ref=${reference}`),
                metadata: { cencori_invoice: invoice.id },
            });
            await db.from('end_user_invoices').update({
                status: 'sent', sent_at: new Date().toISOString(), payment_provider: account.provider,
                payment_reference: providerRef ?? reference, payment_url: link,
            }).eq('id', invoice.id).eq('status', 'draft');
            return { ok: true, paymentUrl: link, rail: account.provider };
        } catch (error) {
            return { ok: false, message: error instanceof Error ? error.message : `${provider.name} couldn't create the payment link.` };
        }
    }

    const { data: connect } = await db.from('stripe_connect_accounts').select('stripe_account_id, status, charges_enabled').eq('organization_id', organizationId).maybeSingle();
    const stripe = connect as { stripe_account_id: string; status: string; charges_enabled: boolean } | null;
    if (!stripe || stripe.status !== 'active' || !stripe.charges_enabled) {
        return { ok: false, message: `No payment account takes ${invoice.currency}: connect Stripe, or Paystack or Flutterwave for naira.` };
    }
    try {
        const result = await createEndUserInvoice({
            stripeAccountId: stripe.stripe_account_id,
            endUserEmail: customer.email,
            endUserName: customer.display_name || customer.external_id,
            currency: invoice.currency,
            cencoriInvoiceId: invoice.id,
            lineItems: (invoice.line_items ?? []).filter((line) => Number(line.amount) > 0).map((line) => ({
                description: `${invoiceItemLabel(line.item)}, ${invoice.period_start} to ${invoice.period_end}`,
                amount: Number(line.amount),
            })),
        });
        await db.from('end_user_invoices').update({
            status: 'sent', sent_at: new Date().toISOString(), payment_provider: 'stripe',
            stripe_invoice_id: result.invoiceId, payment_reference: result.invoiceId, payment_url: result.hostedInvoiceUrl,
        }).eq('id', invoice.id).eq('status', 'draft');
        return { ok: true, paymentUrl: result.hostedInvoiceUrl, rail: 'stripe' };
    } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : 'Stripe could not create the invoice.' };
    }
}

// ──────────────────────────────────────────────
// Paid, void
// ──────────────────────────────────────────────

/** Mark an invoice paid (once), charge Cencori's fee and tell the project's webhooks. */
export async function markInvoicePaid(db: Admin, invoiceId: string, paidAt: string | null = null, opts: { voidedLink?: boolean } = {}): Promise<boolean> {
    const { data } = await db.from('end_user_invoices')
        .update({ status: 'paid', paid_at: paidAt ?? new Date().toISOString() })
        .eq('id', invoiceId)
        // Uncollectible too: a customer can pay late after Stripe gave up. And
        // a voided Paystack/Flutterwave link, whose usage was kept on it
        // (voidInvoice), when its payment is confirmed. The money arrived.
        .in('status', opts.voidedLink ? ['void'] : ['draft', 'sent', 'overdue', 'uncollectible'])
        .select(INVOICE_COLUMNS);
    const invoice = (data as InvoiceRow[] | null)?.[0];
    if (!invoice) return false;

    const { data: project } = await db.from('projects').select('organization_id').eq('id', invoice.project_id).maybeSingle();
    const organizationId = (project as { organization_id?: string } | null)?.organization_id;
    if (organizationId) await chargeInvoiceFee(db, organizationId, invoice);

    const { data: user } = await db.from('end_users').select('external_id').eq('id', invoice.end_user_id).maybeSingle();
    const { triggerWebhooks } = await import('@/lib/webhooks/trigger');
    const { WEBHOOK_EVENTS } = await import('@/lib/webhooks/deliver');
    await triggerWebhooks(invoice.project_id, WEBHOOK_EVENTS.END_USER_INVOICE_PAID, {
        invoice_id: invoice.id,
        end_user_id: (user as { external_id?: string } | null)?.external_id ?? null,
        currency: invoice.currency,
        total: Number(invoice.total),
        period_start: invoice.period_start,
        period_end: invoice.period_end,
    }).catch(() => undefined);
    return true;
}

/** Cencori's fee on a paid invoice, on the organization's Cencori bill. Charged once per invoice. */
async function chargeInvoiceFee(db: Admin, organizationId: string, invoice: InvoiceRow): Promise<void> {
    if (Date.now() < Date.parse(INVOICE_FEE_START)) return;
    const { data: org } = await db.from('organizations').select('subscription_tier').eq('id', organizationId).maybeSingle();
    if ((org as { subscription_tier?: string } | null)?.subscription_tier === 'enterprise') return;
    const feeUsd = Math.round(Number(invoice.total_usd) * INVOICE_FEE_PERCENT) / 100;
    if (!(feeUsd > 0)) return;
    const { deductCredits } = await import('@/lib/credits');
    const { usageFor } = await import('@/lib/billing/meters');
    const charged = await deductCredits(
        organizationId,
        feeUsd,
        'Usage charge: customer invoice fee',
        `invoice-fee:${invoice.id}`,
        usageFor('other.usage', { endpoint: 'invoices/fee', project_id: invoice.project_id }),
    );
    if (charged) await db.from('end_user_invoices').update({ fee_charged_usd: feeUsd }).eq('id', invoice.id);
}

/**
 * Void an unpaid invoice. A Stripe invoice is voided at Stripe too, and its
 * usage is released to be billed again. A sent Paystack/Flutterwave link
 * can't be cancelled, so its usage stays on it: if the customer still pays
 * it, the payment is recorded and nothing was billed twice.
 */
export async function voidInvoice(db: Admin, invoiceId: string, organizationId: string): Promise<{ ok: true; released: boolean } | { ok: false; message: string }> {
    const { data } = await db.from('end_user_invoices').select(INVOICE_COLUMNS).eq('id', invoiceId).maybeSingle();
    const invoice = data as InvoiceRow | null;
    if (!invoice) return { ok: false, message: 'Invoice not found.' };
    if (invoice.status === 'paid') return { ok: false, message: 'A paid invoice can’t be voided. Refund it with your payment provider.' };
    if (invoice.status === 'void') return { ok: true, released: false };

    let release = true;
    if (invoice.stripe_invoice_id) {
        const { data: connect } = await db.from('stripe_connect_accounts').select('stripe_account_id').eq('organization_id', organizationId).maybeSingle();
        const account = (connect as { stripe_account_id?: string } | null)?.stripe_account_id;
        if (!account) return { ok: false, message: 'Stripe isn’t connected, so the invoice can’t be voided there. Reconnect Stripe, or void it in your Stripe dashboard.' };
        try {
            await voidEndUserStripeInvoice(account, invoice.stripe_invoice_id);
        } catch (error) {
            return { ok: false, message: `Stripe didn't void it: ${error instanceof Error ? error.message : 'unknown error'}` };
        }
    } else if (invoice.payment_reference && (invoice.payment_provider === 'paystack' || invoice.payment_provider === 'flutterwave')) {
        const state = await checkInvoicePayment(db, invoice.id);
        if (state === 'paid') return { ok: false, message: 'This invoice has just been paid, so it can’t be voided.' };
        release = false;
    }
    const { error } = await db.rpc('release_end_user_invoice', { p_invoice_id: invoice.id, p_release: release });
    if (error) return { ok: false, message: error.message };
    return { ok: true, released: release };
}

// ──────────────────────────────────────────────
// Paystack and Flutterwave payments
// ──────────────────────────────────────────────

/** Ask the provider whether a sent Paystack/Flutterwave invoice was paid; mark it if so. */
export async function checkInvoicePayment(db: Admin, invoiceId: string): Promise<'paid' | 'unpaid' | 'unknown'> {
    const { data } = await db.from('end_user_invoices').select(INVOICE_COLUMNS).eq('id', invoiceId).maybeSingle();
    const invoice = data as InvoiceRow | null;
    if (!invoice) return 'unknown';
    if (invoice.status === 'paid') return 'paid';
    // A voided link invoice keeps being watched: its link still works.
    if (!['sent', 'overdue', 'void'].includes(invoice.status)) return 'unpaid';
    if (invoice.payment_provider !== 'paystack' && invoice.payment_provider !== 'flutterwave') return 'unknown';
    if (!invoice.payment_reference) return 'unknown';
    const account = await getInvoicePaymentAccount(db, invoice.project_id);
    const { data: project } = await db.from('projects').select('organization_id').eq('id', invoice.project_id).maybeSingle();
    const organizationId = (project as { organization_id?: string } | null)?.organization_id;
    if (!account || account.provider !== invoice.payment_provider || !organizationId) return 'unknown';
    try {
        const key = decryptApiKey(account.encrypted_key, organizationId);
        const result = await PAYMENT_PROVIDERS[account.provider].check(key, { reference: invoice.payment_reference });
        if (!result.paid) return 'unpaid';
        await markInvoicePaid(db, invoice.id, result.paidAt, { voidedLink: invoice.status === 'void' });
        return 'paid';
    } catch {
        return 'unknown';
    }
}

/** For the maintenance cron: check sent Paystack/Flutterwave invoices from the last 60 days. */
export async function sweepInvoicePayments(db: Admin, limit = 100): Promise<{ checked: number; paid: number }> {
    const since = new Date(Date.now() - 60 * DAY_MS).toISOString();
    const { data } = await db.from('end_user_invoices')
        .select('id')
        .in('status', ['sent', 'overdue', 'void'])
        .in('payment_provider', ['paystack', 'flutterwave'])
        .gte('sent_at', since)
        .order('sent_at', { ascending: true })
        .limit(limit);
    let paid = 0;
    const rows = (data ?? []) as Array<{ id: string }>;
    for (const row of rows) {
        if ((await checkInvoicePayment(db, row.id)) === 'paid') paid += 1;
    }
    return { checked: rows.length, paid };
}

/** Find an invoice by its Paystack/Flutterwave reference. */
export async function invoiceByPaymentReference(db: Admin, reference: string): Promise<string | null> {
    const { data } = await db.from('end_user_invoices').select('id').eq('payment_reference', reference).maybeSingle();
    return (data as { id?: string } | null)?.id ?? null;
}

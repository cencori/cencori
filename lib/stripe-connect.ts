import Stripe from 'stripe';
import { createAdminClient } from '@/lib/supabaseAdmin';

// Lazy-initialize Stripe so the module can be imported even when
// STRIPE_SECRET_KEY is not yet available (e.g. during build or tests).
let _stripe: Stripe | null = null;

function getStripe(): Stripe {
    if (!_stripe) {
        if (!process.env.STRIPE_SECRET_KEY) {
            throw new Error(
                'Missing STRIPE_SECRET_KEY environment variable. ' +
                'Set it before calling any Stripe Connect function.'
            );
        }
        _stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
            apiVersion: '2026-02-25.clover',
        });
    }
    return _stripe;
}

export interface ConnectAccountStatus {
    id: string;
    stripeAccountId: string;
    status: 'pending' | 'active' | 'restricted' | 'disabled' | 'disconnected';
    chargesEnabled: boolean;
    payoutsEnabled: boolean;
    onboardingCompleted: boolean;
}

/**
 * Create a Stripe Connect Standard account for an organization
 * and return the onboarding URL.
 */
export async function createConnectAccount(
    organizationId: string,
    returnUrl: string,
    refreshUrl: string,
): Promise<{ accountId: string; onboardingUrl: string }> {
    const stripe = getStripe();
    const supabase = createAdminClient();

    // Check if account already exists
    const { data: existing } = await supabase
        .from('stripe_connect_accounts')
        .select('stripe_account_id, status')
        .eq('organization_id', organizationId)
        .single();

    let stripeAccountId: string;

    if (existing?.stripe_account_id) {
        stripeAccountId = existing.stripe_account_id;
    } else {
        // Create new Stripe Connect account
        const account = await stripe.accounts.create({
            type: 'standard',
        });
        stripeAccountId = account.id;

        // Store in DB
        const { error: insertError } = await supabase.from('stripe_connect_accounts').insert({
            organization_id: organizationId,
            stripe_account_id: stripeAccountId,
            status: 'pending',
        });

        if (insertError) {
            console.error('[StripeConnect] Failed to save account to DB:', insertError);
            throw new Error(`Failed to save Stripe Connect account: ${insertError.message}`);
        }
    }

    // Create account link for onboarding
    const accountLink = await stripe.accountLinks.create({
        account: stripeAccountId,
        refresh_url: refreshUrl,
        return_url: returnUrl,
        type: 'account_onboarding',
    });

    return {
        accountId: stripeAccountId,
        onboardingUrl: accountLink.url,
    };
}

/**
 * Get the current status of a Connect account.
 */
export async function getConnectAccountStatus(
    organizationId: string
): Promise<ConnectAccountStatus | null> {
    const supabase = createAdminClient();

    const { data } = await supabase
        .from('stripe_connect_accounts')
        .select('*')
        .eq('organization_id', organizationId)
        .single();

    if (!data) return null;

    return {
        id: data.id,
        stripeAccountId: data.stripe_account_id,
        status: data.status,
        chargesEnabled: data.charges_enabled,
        payoutsEnabled: data.payouts_enabled,
        onboardingCompleted: data.onboarding_completed,
    };
}

/**
 * Sync Stripe account status from Stripe API to our DB.
 * Called from webhook or on-demand.
 */
export async function syncConnectAccountStatus(
    stripeAccountId: string
): Promise<void> {
    const stripe = getStripe();
    const supabase = createAdminClient();
    const account = await stripe.accounts.retrieve(stripeAccountId);

    const status = account.charges_enabled && account.payouts_enabled
        ? 'active'
        : account.requirements?.disabled_reason
            ? 'disabled'
            : account.requirements?.currently_due?.length
                ? 'restricted'
                : 'pending';

    await supabase
        .from('stripe_connect_accounts')
        .update({
            status,
            charges_enabled: account.charges_enabled ?? false,
            payouts_enabled: account.payouts_enabled ?? false,
            onboarding_completed: account.details_submitted ?? false,
            updated_at: new Date().toISOString(),
        })
        .eq('stripe_account_id', stripeAccountId);
}

/**
 * Create and finalize an invoice on the connected account for a customer's
 * usage, in the invoice's currency. Stripe emails it and collects payment
 * straight into the connected account. Cencori takes no application fee here:
 * its fee on paid invoices goes on the organization's Cencori bill
 * (lib/invoice-generation.ts), the same for every payment rail.
 */
export async function createEndUserInvoice(params: {
    stripeAccountId: string;
    endUserEmail: string;
    endUserName?: string;
    /** ISO code, e.g. USD or NGN. */
    currency: string;
    /** Cencori's invoice id, kept on the Stripe invoice so its webhooks find it. */
    cencoriInvoiceId: string;
    lineItems: Array<{
        description: string;
        /** In the currency's main unit (dollars, naira). */
        amount: number;
    }>;
}): Promise<{ invoiceId: string; hostedInvoiceUrl: string | null }> {
    const stripe = getStripe();
    const { stripeAccountId, endUserEmail, endUserName, lineItems } = params;
    const currency = params.currency.toLowerCase();
    const options = { stripeAccount: stripeAccountId };

    const customers = await stripe.customers.list({ email: endUserEmail, limit: 1 }, options);
    const customerId = customers.data[0]?.id
        ?? (await stripe.customers.create({ email: endUserEmail, name: endUserName }, options)).id;

    const invoice = await stripe.invoices.create(
        {
            customer: customerId,
            collection_method: 'send_invoice',
            days_until_due: 30,
            currency,
            metadata: { cencori_invoice: params.cencoriInvoiceId },
        },
        { ...options, idempotencyKey: `cencori-invoice-${params.cencoriInvoiceId}` },
    );

    // A retried send gets the same invoice back (its idempotency key). If an
    // earlier try already finalized it, it is done; if it stopped part way,
    // each line's own key keeps it from being added twice.
    // The replayed response is the original draft: read where it is now.
    const current = await stripe.invoices.retrieve(invoice.id!, {}, options);
    if (current.status !== 'draft') {
        return { invoiceId: current.id!, hostedInvoiceUrl: current.hosted_invoice_url ?? null };
    }
    for (const [index, item] of lineItems.entries()) {
        await stripe.invoiceItems.create(
            {
                customer: customerId,
                invoice: invoice.id,
                description: item.description,
                // Both supported currencies have two decimal places (cents, kobo).
                amount: Math.round(item.amount * 100),
                currency,
            },
            { ...options, idempotencyKey: `cencori-invoice-${params.cencoriInvoiceId}-line-${index}` },
        );
    }

    const finalized = await stripe.invoices.finalizeInvoice(invoice.id!, {}, options);
    await stripe.invoices.sendInvoice(finalized.id!, {}, options).catch(() => undefined);
    return { invoiceId: finalized.id!, hostedInvoiceUrl: finalized.hosted_invoice_url ?? null };
}

/** Void an open invoice on the connected account. A draft is deleted instead. */
export async function voidEndUserStripeInvoice(stripeAccountId: string, stripeInvoiceId: string): Promise<void> {
    const stripe = getStripe();
    const options = { stripeAccount: stripeAccountId };
    const invoice = await stripe.invoices.retrieve(stripeInvoiceId, {}, options);
    if (invoice.status === 'draft') {
        await stripe.invoices.del(stripeInvoiceId, options);
    } else if (invoice.status === 'open' || invoice.status === 'uncollectible') {
        await stripe.invoices.voidInvoice(stripeInvoiceId, {}, options);
    }
}

/** Get a Stripe instance for webhook signature verification etc. */
export { getStripe };

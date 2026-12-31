/** What Stripe's webhook events change (app/api/billing/stripe-webhook/route.ts). Each can safely run twice. */
import type Stripe from 'stripe';
import type { createAdminClient } from '@/lib/supabaseAdmin';
import { CREDIT_TOPUP_PACKS, netCreditsAfterFee } from '@/lib/bachsClient';
import { applyPaidCreditTopup } from '@/lib/billing/paid-credit-topups';
import { recordPaymentSafely, type PaymentRow } from '@/lib/billing/payments-ledger';
import { cancelRetiredSubscription, isRetiredSubscription, retireSubscription } from '@/lib/billing/retired-subscriptions';
import { adoptCard } from '@/lib/billing/saved-cards';
import { stripeBilling, stripeId } from '@/lib/billing/stripe';

type Db = ReturnType<typeof createAdminClient>;

type Org = {
    id: string;
    subscription_tier: string | null;
    subscription_id: string | null;
    billing_provider: string | null;
    bachs_customer_id: string | null;
};

const COLUMNS = 'id, subscription_tier, subscription_id, billing_provider, bachs_customer_id';

/** Statuses that keep Pro. Unpaid ones do too: plan-state.ts gives them 7 days and then pauses the projects. */
const KEEPS_PRO = new Set<Stripe.Subscription.Status>(['active', 'trialing', 'past_due', 'unpaid']);

async function findOrg(db: Db, orgId: string | undefined, customerId: string | null): Promise<Org | null> {
    for (const [column, value] of [['id', orgId], ['stripe_customer_id', customerId]] as const) {
        if (!value) continue;
        const { data, error } = await db.from('organizations').select(COLUMNS).eq(column, value).maybeSingle();
        if (error) throw error;
        if (data) return data as Org;
    }
    return null;
}

/** Bring the organization's plan in step with a subscription, read from Stripe so a late event can't undo a newer one. */
export async function applyStripeSubscription(subscriptionId: string, db: Db): Promise<void> {
    if (await isRetiredSubscription(db, subscriptionId)) return;
    const subscription = await stripeBilling().subscriptions.retrieve(subscriptionId);
    const customerId = stripeId(subscription.customer);
    const org = await findOrg(db, subscription.metadata.org_id, customerId);
    if (!org) throw new Error(`No organization for Stripe subscription ${subscriptionId}`);

    const keepsPro = KEEPS_PRO.has(subscription.status);
    const current = org.billing_provider === 'stripe' && org.subscription_id === subscriptionId;
    // One that never started, or an old one ending, says nothing about the plan they have now.
    if (!keepsPro && !current) return;
    if (org.subscription_tier === 'enterprise') {
        console.error('[Stripe billing] An Enterprise organization has a Pro subscription; refund and cancel it', { org: org.id, subscriptionId });
        return;
    }
    const item = subscription.items.data[0];
    // Set by our checkout. The price isn't checked: one sold before a price change is still Pro.
    if (subscription.metadata.tier !== 'pro') throw new Error(`Stripe subscription ${subscriptionId} isn't for Pro`);

    // A card subscription this one takes the place of. Recorded first, so none of its events can undo this.
    const replaced = !current && org.subscription_id && (org.billing_provider === 'bachs' || org.billing_provider === 'stripe')
        ? { id: org.subscription_id, provider: org.billing_provider } as const : null;
    if (replaced) await retireSubscription(db, org.id, replaced.id, replaced.provider);

    const at = (seconds: number | undefined) => seconds ? new Date(seconds * 1000).toISOString() : null;
    const { error } = await db.from('organizations').update({
        billing_provider: 'stripe',
        stripe_customer_id: customerId,
        subscription_id: subscriptionId,
        subscription_tier: keepsPro ? 'pro' : 'free',
        // Trialing is how Stripe names time already paid for before the first charge.
        subscription_status: !keepsPro ? 'cancelled' : subscription.status === 'trialing' ? 'active' : subscription.status,
        subscription_current_period_start: at(item?.current_period_start),
        subscription_current_period_end: at(item?.current_period_end),
    }).eq('id', org.id);
    if (error) throw new Error(`Could not apply the subscription: ${error.message}`);

    // They have their Pro either way; a cancel that fails is retried hourly.
    if (replaced) await cancelRetiredSubscription(db, replaced.id, replaced.provider);
}

export async function applyStripeTopup(session: Stripe.Checkout.Session, db: Db): Promise<void> {
    if (session.payment_status !== 'paid') return; // A slower payment: async_payment_succeeded follows.
    const orgId = session.metadata?.org_id;
    const pack = CREDIT_TOPUP_PACKS.find((one) => one.label.toLowerCase() === session.metadata?.pack);
    const payment = stripeId(session.payment_intent);
    if (!orgId || !pack || !payment || session.currency !== 'usd' || session.amount_total !== pack.price) {
        throw new Error(`Stripe top-up ${session.id} doesn't match a credit pack`);
    }
    await applyPaidCreditTopup({
        supabase: db,
        provider: 'stripe',
        paymentReference: payment,
        organizationId: orgId,
        amountUsd: netCreditsAfterFee(pack.credits),
        metadata: { gross_credits_usd: pack.credits, charged_usd: pack.price / 100 },
    });
    await recordStripePayment(payment, { organizationId: orgId, productType: 'credits_topup' }, db);
}

/** The card just subscribed with, or saved without a payment, becomes the one to use. */
export async function saveStripeCard(session: Stripe.Checkout.Session, db: Db): Promise<void> {
    const setup = stripeId(session.setup_intent);
    const subscription = stripeId(session.subscription);
    const customerId = stripeId(session.customer);
    if (!customerId) return;
    const org = await findOrg(db, session.metadata?.org_id, customerId);
    if (!org) throw new Error(`No organization for Stripe customer ${customerId}`);
    const card = subscription ? stripeId((await stripeBilling().subscriptions.retrieve(subscription)).default_payment_method)
        : setup ? stripeId((await stripeBilling().setupIntents.retrieve(setup)).payment_method) : null;
    if (card) await adoptCard(org.id, { bachs: org.bachs_customer_id, stripe: customerId }, { provider: 'stripe', id: card }, db);
}

/** A renewal or first payment in the revenue ledger. */
export async function recordStripeInvoice(invoice: Stripe.Invoice, subscriptionId: string, db: Db): Promise<void> {
    if (!invoice.id || invoice.amount_paid <= 0) return;
    if (await isRetiredSubscription(db, subscriptionId)) {
        console.error('[Stripe billing] A replaced card subscription was charged; refund needed', { subscriptionId, invoice: invoice.id });
    }
    const org = await findOrg(db, invoice.parent?.subscription_details?.metadata?.org_id, stripeId(invoice.customer));
    const { data } = await stripeBilling().invoicePayments.list({ invoice: invoice.id, status: 'paid', limit: 1 });
    const payment = stripeId(data[0]?.payment.payment_intent);
    if (!payment) return;
    const { items } = await stripeBilling().subscriptions.retrieve(subscriptionId);
    await recordStripePayment(payment, {
        organizationId: org?.id ?? null,
        productType: 'subscription',
        interval: items.data[0]?.price.recurring?.interval === 'year' ? 'year' : 'month',
    }, db);
}

/** Never throws: what was bought has been given by now. */
export async function recordStripePayment(
    paymentIntentId: string,
    bought: { organizationId: string | null; productType: string; interval?: 'month' | 'year' },
    db: Db,
): Promise<void> {
    try {
        const intent = await stripeBilling().paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge.balance_transaction'] });
        const charge = typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
        const settled = charge && typeof charge.balance_transaction === 'object' ? charge.balance_transaction : null;
        const amount = intent.amount_received / 100;
        const row: PaymentRow = {
            provider: 'stripe',
            provider_payment_id: intent.id,
            organization_id: bought.organizationId,
            product_type: bought.productType,
            product_id: null,
            billing_interval: bought.interval ?? null,
            amount,
            currency: intent.currency.toUpperCase(),
            amount_usd: amount,
            fx_ngn_per_usd: null,
            processing_fee: settled ? settled.fee / 100 : null,
            settlement_amount: settled ? settled.net / 100 : null,
            settlement_currency: settled ? settled.currency.toUpperCase() : null,
            payment_method: charge?.payment_method_details?.type ?? 'card',
            customer_email: charge?.billing_details.email ?? null,
            paid_at: new Date((charge?.created ?? intent.created) * 1000).toISOString(),
        };
        await recordPaymentSafely(db, row, 'Stripe');
    } catch (error) {
        console.error('[Stripe billing] Could not record a payment', { paymentIntentId, error });
    }
}

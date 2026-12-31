/**
 * Cencori's own dollar card payments, on Stripe: Pro, credit top-ups, saved cards and usage bills.
 * Naira stays on Bachs. Not Stripe Connect (lib/stripe-connect.ts), which is our customers' money.
 *
 * Checkout is Stripe's hosted page. What a payment buys is given by the webhook
 * (app/api/billing/stripe-webhook/route.ts), so no checkout opens without its secret.
 */
import Stripe from 'stripe';
import type { createAdminClient } from '@/lib/supabaseAdmin';
import type { BachsOffSessionPayment, BachsSavedPaymentMethod } from '@/lib/bachsClient';
import { CENCORI_PAID_PLANS, type PlanBillingInterval } from '@/lib/billing/plans';

type Db = ReturnType<typeof createAdminClient>;

let client: Stripe | null = null;

export function stripeBilling(): Stripe {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) throw new Error('Missing STRIPE_SECRET_KEY');
    client ??= new Stripe(key, { apiVersion: '2026-02-25.clover' });
    return client;
}

export function stripeWebhookSecret(): string {
    const secret = process.env.STRIPE_BILLING_WEBHOOK_SECRET;
    if (!secret) throw new Error('Missing STRIPE_BILLING_WEBHOOK_SECRET');
    return secret;
}

/** For opening a checkout: a payment whose webhook can't be read would be taken and never applied. */
function checkoutStripe(): Stripe {
    stripeWebhookSecret();
    return stripeBilling();
}

export const stripeId = (value: string | { id: string } | null | undefined): string | null =>
    typeof value === 'string' ? value : value?.id ?? null;

const PRICE_ENV: Record<PlanBillingInterval, string> = { month: 'STRIPE_PRICE_PRO_MONTHLY', year: 'STRIPE_PRICE_PRO_ANNUAL' };

/** Whether a Stripe price is exactly Pro for this interval: active, recurring, dollars, the plan's price. */
export function isProPrice(price: Pick<Stripe.Price, 'active' | 'currency' | 'unit_amount' | 'recurring'>, interval: PlanBillingInterval): boolean {
    return price.active && price.currency === 'usd' && price.unit_amount === CENCORI_PAID_PLANS.pro.prices[interval]
        && price.recurring?.interval === interval && price.recurring.interval_count === 1;
}

const checkedPrices = new Set<string>();

/** Pro's Stripe price, once Stripe confirms it costs what the plan says. */
async function proPriceId(stripe: Stripe, interval: PlanBillingInterval): Promise<string> {
    const id = process.env[PRICE_ENV[interval]];
    if (!id) throw new Error(`Missing ${PRICE_ENV[interval]}`);
    if (checkedPrices.has(id)) return id;
    if (!isProPrice(await stripe.prices.retrieve(id), interval)) throw new Error(`Stripe price ${id} doesn't match Pro (${interval})`);
    checkedPrices.add(id);
    return id;
}

export interface StripeCustomerOrg {
    id: string;
    slug: string;
    name: string | null;
    billing_email: string | null;
    stripe_customer_id: string | null;
}

/** The organization's Stripe customer, created and saved on first use. */
export async function ensureStripeCustomer(db: Db, org: StripeCustomerOrg, fallback: { email: string; name: string }): Promise<string> {
    if (org.stripe_customer_id) return org.stripe_customer_id;
    const customer = await checkoutStripe().customers.create({
        email: org.billing_email || fallback.email,
        name: org.name || fallback.name,
        metadata: { org_id: org.id, org_slug: org.slug },
    });
    // Only claim it if no concurrent request saved one first.
    const { data: saved, error } = await db.from('organizations').update({ stripe_customer_id: customer.id })
        .eq('id', org.id).is('stripe_customer_id', null).select('stripe_customer_id').maybeSingle();
    if (error) throw new Error(`Could not save the Stripe customer: ${error.message}`);
    if (saved?.stripe_customer_id) return saved.stripe_customer_id as string;
    const { data: current } = await db.from('organizations').select('stripe_customer_id').eq('id', org.id).maybeSingle();
    if (!current?.stripe_customer_id) throw new Error('Could not save the Stripe customer');
    return current.stripe_customer_id as string;
}

function checkoutUrl(session: Stripe.Checkout.Session): string {
    if (!session.url) throw new Error('Stripe returned no checkout page');
    return session.url;
}

/** Stripe accepts a first charge no sooner than 48 hours away. */
const MIN_DELAY_MS = 49 * 3_600_000;

/** When Pro is already paid (or given) for a while yet, the card is first charged when that ends. */
export function firstChargeAt(paidUntil: string | null | undefined, now = new Date()): number | undefined {
    const end = paidUntil ? Date.parse(paidUntil) : NaN;
    return end - now.getTime() >= MIN_DELAY_MS ? Math.floor(end / 1000) : undefined;
}

export async function proCheckout(input: {
    customerId: string;
    organizationId: string;
    interval: PlanBillingInterval;
    paidUntil: string | null;
    successUrl: string;
    cancelUrl: string;
}): Promise<string> {
    const stripe = checkoutStripe();
    const metadata = { org_id: input.organizationId, purchase_type: 'subscription', tier: 'pro', interval: input.interval };
    return checkoutUrl(await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: input.customerId,
        payment_method_types: ['card'],
        line_items: [{ price: await proPriceId(stripe, input.interval), quantity: 1 }],
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        metadata,
        subscription_data: { metadata, trial_end: firstChargeAt(input.paidUntil) },
    }));
}

export async function topupCheckout(input: {
    customerId: string;
    organizationId: string;
    pack: string;
    amountCents: number;
    successUrl: string;
    cancelUrl: string;
}): Promise<string> {
    const metadata = { org_id: input.organizationId, purchase_type: 'credits_topup', pack: input.pack };
    return checkoutUrl(await checkoutStripe().checkout.sessions.create({
        mode: 'payment',
        customer: input.customerId,
        payment_method_types: ['card'],
        line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: input.amountCents, product_data: { name: 'Cencori credits' } } }],
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        metadata,
        payment_intent_data: { metadata, description: 'Cencori credits' },
    }));
}

/** Saves a card without charging it. */
export async function cardSetupCheckout(input: { customerId: string; organizationId: string; successUrl: string; cancelUrl: string }): Promise<string> {
    return checkoutUrl(await checkoutStripe().checkout.sessions.create({
        mode: 'setup',
        customer: input.customerId,
        payment_method_types: ['card'],
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        metadata: { org_id: input.organizationId, purchase_type: 'card_setup' },
    }));
}

/** The customer's cards, in the shape Bachs's come in. */
export async function listStripeCards(customerId: string): Promise<BachsSavedPaymentMethod[]> {
    const stripe = stripeBilling();
    const [customer, methods] = await Promise.all([
        stripe.customers.retrieve(customerId),
        stripe.paymentMethods.list({ customer: customerId, type: 'card', limit: 100 }),
    ]);
    const main = customer.deleted ? null : stripeId(customer.invoice_settings.default_payment_method);
    return methods.data.map((pm) => ({
        id: pm.id,
        customer_id: customerId,
        type: 'card',
        card_brand: pm.card?.brand ?? null,
        card_last4: pm.card?.last4 ?? null,
        card_exp_month: pm.card?.exp_month ?? null,
        card_exp_year: pm.card?.exp_year ?? null,
        currency: 'USD',
        status: 'active',
        is_default: pm.id === main,
        created_at: new Date(pm.created * 1000).toISOString(),
    }));
}

/** Use this card from now on, its subscription included, and pay a renewal that failed on the last one. */
export async function setDefaultStripeCard(customerId: string, paymentMethodId: string): Promise<void> {
    const stripe = stripeBilling();
    await stripe.customers.update(customerId, { invoice_settings: { default_payment_method: paymentMethodId } });
    const { data: subscriptions } = await stripe.subscriptions.list({ customer: customerId, limit: 10 });
    for (const subscription of subscriptions) {
        if (stripeId(subscription.default_payment_method) !== paymentMethodId) {
            await stripe.subscriptions.update(subscription.id, { default_payment_method: paymentMethodId });
        }
        const invoice = stripeId(subscription.latest_invoice);
        if ((subscription.status !== 'past_due' && subscription.status !== 'unpaid') || !invoice) continue;
        try {
            await stripe.invoices.pay(invoice, { payment_method: paymentMethodId });
        } catch (error) {
            // The card is still the default, and Stripe keeps retrying the invoice.
            console.error('[Stripe billing] The new card could not pay the overdue renewal', { subscription: subscription.id, error });
        }
    }
}

export async function removeStripeCard(paymentMethodId: string): Promise<void> {
    await stripeBilling().paymentMethods.detach(paymentMethodId);
}

/** Stripe's refusals in the codes usage bills already act on (lib/billing/usage-bills.ts). */
function failureCode(error: { code?: string | null; decline_code?: string | null } | null | undefined): string {
    if (error?.decline_code === 'insufficient_funds') return 'insufficient_funds';
    if (error?.code === 'expired_card') return 'expired_card';
    if (error?.code === 'authentication_required' || error?.decline_code === 'authentication_required') return 'authentication_not_completed';
    if (error?.code === 'processing_error') return 'processing_error';
    return 'bank_declined';
}

function toPayment(intent: Stripe.PaymentIntent): BachsOffSessionPayment {
    const failed = intent.status !== 'succeeded' && intent.status !== 'processing';
    return {
        payment_id: intent.id,
        status: intent.status === 'succeeded' ? 'succeeded' : failed ? 'failed' : 'open',
        amount: (intent.amount_received / 100).toFixed(2),
        currency: intent.currency.toUpperCase(),
        failure_code: failed ? failureCode(intent.last_payment_error) : null,
        failure_message: failed ? intent.last_payment_error?.message ?? null : null,
    };
}

/** Charge a saved card with nobody present. A declined card is an answer, not an error. */
export async function chargeStripeCard(input: {
    customerId: string;
    paymentMethodId: string;
    amount: string;
    description: string;
    idempotencyKey: string;
    metadata: Record<string, string>;
}): Promise<BachsOffSessionPayment> {
    try {
        return toPayment(await stripeBilling().paymentIntents.create({
            amount: Math.round(Number(input.amount) * 100),
            currency: 'usd',
            customer: input.customerId,
            payment_method: input.paymentMethodId,
            payment_method_types: ['card'],
            off_session: true,
            confirm: true,
            description: input.description,
            metadata: input.metadata,
        }, { idempotencyKey: input.idempotencyKey }));
    } catch (error) {
        if (error instanceof Stripe.errors.StripeCardError && error.payment_intent) {
            return { ...toPayment(error.payment_intent), status: 'failed', failure_code: failureCode(error), failure_message: error.message };
        }
        throw error;
    }
}

export async function getStripePayment(paymentIntentId: string): Promise<BachsOffSessionPayment> {
    return toPayment(await stripeBilling().paymentIntents.retrieve(paymentIntentId));
}

export async function cancelStripeSubscription(subscriptionId: string): Promise<void> {
    const stripe = stripeBilling();
    const { status } = await stripe.subscriptions.retrieve(subscriptionId);
    if (status !== 'canceled' && status !== 'incomplete_expired') await stripe.subscriptions.cancel(subscriptionId);
}

/** Stripe's own page for the subscription, cards and receipts. */
export async function stripePortal(customerId: string, returnUrl: string): Promise<string> {
    const stripe = stripeBilling();
    // Stripe opens the page only with a configuration, so the first visit makes one.
    const { data: configurations } = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
    const configuration = configurations.find((one) => one.metadata?.cencori === 'billing') ?? await stripe.billingPortal.configurations.create({
        metadata: { cencori: 'billing' },
        business_profile: { privacy_policy_url: 'https://cencori.com/privacy-policy', terms_of_service_url: 'https://cencori.com/terms-of-service' },
        features: {
            invoice_history: { enabled: true },
            payment_method_update: { enabled: true },
            subscription_cancel: { enabled: true, mode: 'at_period_end' },
        },
    });
    return (await stripe.billingPortal.sessions.create({ customer: customerId, configuration: configuration.id, return_url: returnUrl })).url;
}

/** Billing details on receipts. */
export async function updateStripeCustomer(customerId: string, details: { name: string; email: string; address: Stripe.AddressParam | null }): Promise<void> {
    await stripeBilling().customers.update(customerId, { name: details.name, email: details.email, address: details.address ?? '' });
}

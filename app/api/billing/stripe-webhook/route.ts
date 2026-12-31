/**
 * Stripe's events for Cencori's own dollar card payments (lib/billing/stripe.ts): Pro, credit
 * top-ups and saved cards. Usage bills are settled when they are charged. Set up in Stripe with
 * checkout.session.*, customer.subscription.* and invoice.paid / payment_failed.
 */
import { NextRequest, NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { stripeBilling, stripeId, stripeWebhookSecret } from '@/lib/billing/stripe';
import { applyStripeSubscription, applyStripeTopup, recordStripeInvoice, saveStripeCard } from '@/lib/billing/stripe-events';

export const runtime = 'nodejs';

type Db = ReturnType<typeof createAdminClient>;

async function handle(event: Stripe.Event, db: Db): Promise<void> {
    switch (event.type) {
        case 'checkout.session.completed':
        case 'checkout.session.async_payment_succeeded': {
            const session = event.data.object;
            if (session.metadata?.purchase_type === 'credits_topup') return applyStripeTopup(session, db);
            const subscription = stripeId(session.subscription);
            if (subscription) await applyStripeSubscription(subscription, db);
            return saveStripeCard(session, db);
        }
        case 'customer.subscription.created':
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted':
            return applyStripeSubscription(event.data.object.id, db);
        case 'invoice.paid':
        case 'invoice.payment_failed': {
            const subscription = stripeId(event.data.object.parent?.subscription_details?.subscription);
            if (!subscription) return;
            await applyStripeSubscription(subscription, db);
            if (event.type === 'invoice.paid') await recordStripeInvoice(event.data.object, subscription, db);
        }
    }
}

export async function POST(req: NextRequest) {
    let event: Stripe.Event;
    try {
        event = stripeBilling().webhooks.constructEvent(await req.text(), req.headers.get('stripe-signature') ?? '', stripeWebhookSecret());
    } catch (error) {
        console.error('[Stripe webhook] Rejected:', error instanceof Error ? error.message : error);
        return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
    }

    const db = createAdminClient();
    try {
        const { data: seen, error } = await db.from('webhook_events').select('id').eq('event_id', event.id).maybeSingle();
        if (error) throw error;
        if (seen) return NextResponse.json({ received: true });

        await handle(event, db);

        const { error: recordError } = await db.from('webhook_events').insert({
            event_id: event.id,
            event_type: event.type,
            charge_id: null,
            checkout_id: event.type.startsWith('checkout.session.') ? (event.data.object as Stripe.Checkout.Session).id : null,
            processed_at: new Date().toISOString(),
        });
        // Everything above can safely run twice, so a lost record only means doing it again.
        if (recordError && recordError.code !== '23505') console.error('[Stripe webhook] Could not record the event', recordError);
    } catch (error) {
        // Stripe sends it again.
        console.error('[Stripe webhook] Processing failed:', { event: event.id, type: event.type, error });
        return NextResponse.json({ error: 'Processing failed' }, { status: 500 });
    }
    return NextResponse.json({ received: true });
}

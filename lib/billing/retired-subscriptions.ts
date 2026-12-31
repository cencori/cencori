/**
 * A card subscription is replaced when an overdue customer pays for Pro in naira
 * instead, or when one on Bachs moves to Stripe. It is then retired: canceled
 * where it was made, so the card is never charged for the same Pro, and its later
 * webhooks ignored, so its end can't take away the Pro just paid for.
 */
import type { createAdminClient } from '@/lib/supabaseAdmin';
import { cancelSubscription, getSubscription } from '@/lib/bachsClient';
import { cancelStripeSubscription } from '@/lib/billing/stripe';

export type CardProvider = 'bachs' | 'stripe';

type Db = ReturnType<typeof createAdminClient>;
// The table is newer than the generated database types.
const table = (db: Db) => db.from('retired_card_subscriptions' as never);

export async function retireSubscription(db: Db, organizationId: string, subscriptionId: string, provider: CardProvider = 'bachs'): Promise<void> {
    const { error } = await table(db).upsert(
        { subscription_id: subscriptionId, organization_id: organizationId, provider } as never,
        { onConflict: 'subscription_id', ignoreDuplicates: true },
    );
    if (error) throw new Error(`Could not retire the card subscription: ${error.message}`);
}

export async function isRetiredSubscription(db: Db, subscriptionId: string): Promise<boolean> {
    const { data, error } = await table(db).select('subscription_id').eq('subscription_id', subscriptionId).maybeSingle();
    if (error) throw error;
    return Boolean(data);
}

/** Cancels it at its provider. Never throws: false leaves it for the next hourly run. */
export async function cancelRetiredSubscription(db: Db, subscriptionId: string, provider: CardProvider = 'bachs'): Promise<boolean> {
    try {
        if (provider === 'stripe') {
            await cancelStripeSubscription(subscriptionId);
        } else {
            // One Bachs already canceled may refuse a second cancel, so look first.
            const current = await getSubscription(subscriptionId);
            if (current.status !== 'canceled') await cancelSubscription(subscriptionId, 'Pro is now paid another way');
        }
        const { error } = await table(db).update({ canceled_at: new Date().toISOString() } as never).eq('subscription_id', subscriptionId);
        if (error) throw error;
        return true;
    } catch (error) {
        console.error('[billing] Could not cancel a replaced card subscription; it can still charge the card', {
            subscriptionId,
            error: error instanceof Error ? error.message : error,
        });
        return false;
    }
}

/** Hourly (app/api/cron/usage-bills). */
export async function cancelRetiredSubscriptions(db: Db): Promise<{ canceled: number; failed: number }> {
    const { data, error } = await table(db).select('subscription_id, provider').is('canceled_at', null).limit(50);
    if (error) throw error;
    const result = { canceled: 0, failed: 0 };
    for (const row of (data ?? []) as unknown as Array<{ subscription_id: string; provider?: CardProvider }>) {
        if (await cancelRetiredSubscription(db, row.subscription_id, row.provider)) result.canceled += 1;
        else result.failed += 1;
    }
    return result;
}

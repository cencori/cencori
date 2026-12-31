/**
 * The organization's saved cards: dollar cards at Stripe, naira cards at Bachs.
 *
 * They keep the cards. billing_accounts keeps the default card's details so billing can tell
 * whether an organization has a card, and where to charge it, without calling either
 * (database/brimble/8600_billing_accounts.sql). Every change here re-reads the lists and writes
 * that row, so they can't drift for long.
 */
import { createAdminClient } from '@/lib/supabaseAdmin';
import {
    listSavedPaymentMethods,
    removePaymentMethod,
    setDefaultPaymentMethod,
    type BachsPaymentMethodSavedData,
    type BachsSavedPaymentMethod,
} from '@/lib/bachsClient';
import type { CardProvider } from '@/lib/billing/retired-subscriptions';
import { listStripeCards, removeStripeCard, setDefaultStripeCard } from '@/lib/billing/stripe';

type AdminClient = ReturnType<typeof createAdminClient>;

export interface SavedCard {
    id: string;
    brand: string | null;
    last4: string | null;
    expMonth: number | null;
    expYear: number | null;
    currency: string | null;
    isDefault: boolean;
    expired: boolean;
}

export function toSavedCard(pm: BachsSavedPaymentMethod, now: Date = new Date()): SavedCard {
    const year = pm.card_exp_year ?? null;
    const month = pm.card_exp_month ?? null;
    // A card works through the last day of its expiry month.
    const expired = year !== null && month !== null
        && (year < now.getUTCFullYear() || (year === now.getUTCFullYear() && month < now.getUTCMonth() + 1));
    return {
        id: pm.id,
        brand: pm.card_brand ?? null,
        last4: pm.card_last4 ?? null,
        expMonth: month,
        expYear: year,
        currency: pm.currency ?? null,
        isDefault: Boolean(pm.is_default),
        expired,
    };
}

/** Active cards only, the default first. */
export function usableCards(methods: BachsSavedPaymentMethod[]): BachsSavedPaymentMethod[] {
    return methods
        .filter((pm) => pm.type === 'card' && (pm.status ?? 'active') === 'active')
        .sort((a, b) => Number(b.is_default) - Number(a.is_default));
}

/** The organization's customer at each provider. */
export interface CardCustomers { bachs: string | null; stripe: string | null }

interface CardRef { provider: CardProvider; id: string }

type ProviderCard = BachsSavedPaymentMethod & { provider: CardProvider };

/** The default card on record. */
async function recordedDefault(db: AdminClient, organizationId: string): Promise<CardRef | null> {
    const { data, error } = await db.from('billing_accounts')
        .select('default_payment_method_id, card_provider').eq('organization_id', organizationId).maybeSingle();
    if (error) throw new Error(`Could not read the recorded card: ${error.message}`);
    return data?.default_payment_method_id
        ? { provider: data.card_provider === 'stripe' ? 'stripe' : 'bachs', id: data.default_payment_method_id } : null;
}

const same = (a: CardRef, b: CardRef | null | undefined) => a.id === b?.id && a.provider === b.provider;

/** Write the default card (or none) to billing_accounts. */
async function recordDefault(db: AdminClient, organizationId: string, customers: CardCustomers, card: ProviderCard | null): Promise<void> {
    const { error } = await db.from('billing_accounts').upsert({
        organization_id: organizationId,
        bachs_customer_id: customers.bachs,
        stripe_customer_id: customers.stripe,
        card_provider: card?.provider ?? 'bachs',
        default_payment_method_id: card?.id ?? null,
        card_brand: card?.card_brand ?? null,
        card_last4: card?.card_last4 ?? null,
        card_exp_month: card?.card_exp_month ?? null,
        card_exp_year: card?.card_exp_year ?? null,
        card_currency: card?.currency ?? null,
        card_saved_at: card ? card.created_at : null,
        updated_at: new Date().toISOString(),
    } as never, { onConflict: 'organization_id' });
    if (error) throw new Error(`Could not record the saved card: ${error.message}`);
}

/** Read the cards from both providers and bring billing_accounts in step. `prefer` becomes the default. */
export async function syncSavedCards(organizationId: string, customers: CardCustomers, db: AdminClient = createAdminClient(), prefer?: CardRef): Promise<SavedCard[]> {
    const read = async (provider: CardProvider, customer: string | null): Promise<ProviderCard[]> => {
        if (!customer) return [];
        const methods = await (provider === 'stripe' ? listStripeCards : listSavedPaymentMethods)(customer);
        return usableCards(methods).map((pm) => ({ ...pm, provider }));
    };
    const [results, recorded] = await Promise.all([
        Promise.allSettled([read('stripe', customers.stripe), read('bachs', customers.bachs)]),
        recordedDefault(db, organizationId),
    ]);
    const cards = results.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
    const failed = results.find((result) => result.status === 'rejected');
    if (failed && cards.length === 0) throw failed.reason;

    const main = cards.find((card) => same(card, prefer)) ?? cards.find((card) => same(card, recorded))
        ?? cards.find((card) => card.is_default) ?? cards[0] ?? null;
    // With one provider unreadable, the default may only be out of sight: leave the record alone.
    if (!failed || (main && same(main, prefer))) await recordDefault(db, organizationId, customers, main);
    return cards.map((card) => ({ ...toSavedCard(card), isDefault: card === main }))
        .sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
}

/** The default card as last recorded, for when neither provider can be read. */
export async function recordedCards(organizationId: string, db: AdminClient = createAdminClient()): Promise<SavedCard[]> {
    const { data, error } = await db
        .from('billing_accounts')
        .select('default_payment_method_id, card_brand, card_last4, card_exp_month, card_exp_year, card_currency, card_saved_at')
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw new Error(`Could not read the recorded card: ${error.message}`);
    if (!data?.default_payment_method_id) return [];
    return [toSavedCard({
        id: data.default_payment_method_id,
        customer_id: '',
        type: 'card',
        card_brand: data.card_brand,
        card_last4: data.card_last4,
        card_exp_month: data.card_exp_month,
        card_exp_year: data.card_exp_year,
        currency: data.card_currency,
        status: 'active',
        is_default: true,
        created_at: data.card_saved_at ?? '',
    })];
}

/** Which provider holds this card for this organization. Another organization's card is in neither list. */
async function findCard(customers: CardCustomers, paymentMethodId: string): Promise<CardRef> {
    if (customers.stripe && (await listStripeCards(customers.stripe)).some((pm) => pm.id === paymentMethodId)) return { provider: 'stripe', id: paymentMethodId };
    if (customers.bachs && (await listSavedPaymentMethods(customers.bachs)).some((pm) => pm.id === paymentMethodId)) return { provider: 'bachs', id: paymentMethodId };
    throw new Error('No such card');
}

/** Make a card the default where it is kept and on record, then pay whatever failed on the last one. */
export async function adoptCard(organizationId: string, customers: CardCustomers, card: CardRef, db: AdminClient = createAdminClient()): Promise<SavedCard[]> {
    if (card.provider === 'stripe') await setDefaultStripeCard(customers.stripe!, card.id);
    else await setDefaultPaymentMethod(customers.bachs!, card.id);
    const cards = await syncSavedCards(organizationId, customers, db, card);
    await retryBillsWithNewCard(organizationId, db);
    return cards;
}

export async function makeDefaultCard(organizationId: string, customers: CardCustomers, paymentMethodId: string, db: AdminClient = createAdminClient()): Promise<SavedCard[]> {
    return adoptCard(organizationId, customers, await findCard(customers, paymentMethodId), db);
}

export async function removeCard(organizationId: string, customers: CardCustomers, paymentMethodId: string, db: AdminClient = createAdminClient()): Promise<SavedCard[]> {
    const card = await findCard(customers, paymentMethodId);
    if (card.provider === 'bachs') {
        await removePaymentMethod(customers.bachs!, card.id);
        return syncSavedCards(organizationId, customers, db);
    }
    await removeStripeCard(card.id);
    // Stripe leaves the subscription with no card, so another one takes over.
    const [next] = await listStripeCards(customers.stripe!);
    if (next && !next.is_default) await setDefaultStripeCard(customers.stripe!, next.id);
    return syncSavedCards(organizationId, customers, db);
}

/** The customer a payment_method.saved event is about, under whichever name it came. */
export function savedEventCustomerId(data: BachsPaymentMethodSavedData): string | null {
    if (typeof data.customer_id === 'string' && data.customer_id) return data.customer_id;
    const customer = data.customer;
    if (typeof customer === 'string' && customer) return customer;
    if (customer && typeof customer === 'object') return customer.id || customer.customer_id || null;
    return null;
}

/**
 * payment_method.saved: find the organization by its Bachs customer (or the
 * checkout's org_id) and re-read its cards. Returns false when the event
 * belongs to no organization (a Tensor or business customer, say).
 */
export async function handlePaymentMethodSaved(data: BachsPaymentMethodSavedData, db: AdminClient = createAdminClient()): Promise<boolean> {
    const customerId = savedEventCustomerId(data);
    const orgId = data.metadata?.org_id ?? null;
    type OrgRow = { id: string; bachs_customer_id: string | null; stripe_customer_id: string | null };
    let org: OrgRow | null = null;
    if (customerId) {
        const { data: row, error } = await db.from('organizations').select('id, bachs_customer_id, stripe_customer_id').eq('bachs_customer_id', customerId).limit(1).maybeSingle();
        if (error) throw error;
        org = row as OrgRow | null;
    }
    if (!org && orgId) {
        const { data: row, error } = await db.from('organizations').select('id, bachs_customer_id, stripe_customer_id').eq('id', orgId).maybeSingle();
        if (error) throw error;
        org = row as OrgRow | null;
    }
    const customer = org?.bachs_customer_id ?? customerId;
    if (!org || !customer) return false;
    await syncSavedCards(org.id, { bachs: customer, stripe: org.stripe_customer_id }, db);
    await retryBillsWithNewCard(org.id, db);
    return true;
}

/**
 * A bill that failed on the old card is charged to the new one straight away,
 * and (from the platform price start) a saved card turns billing afterwards on
 * unless the organization turned it off. Never throws.
 */
async function retryBillsWithNewCard(organizationId: string, db: AdminClient): Promise<void> {
    try {
        const { platformPricesLive } = await import('@/lib/billing/platform-pricing');
        if (platformPricesLive()) {
            const { error } = await db.rpc('enable_default_postpaid', { p_org_id: organizationId });
            if (error) console.error('[saved-cards] Could not turn on billing afterwards', { organizationId, error });
        }
    } catch (error) {
        console.error('[saved-cards] Could not turn on billing afterwards', { organizationId, error });
    }
    try {
        const { retryFailedBills } = await import('@/lib/billing/usage-bills');
        await retryFailedBills(organizationId, db);
    } catch (error) {
        console.error('[saved-cards] Could not retry failed usage bills', { organizationId, error });
    }
}

/**
 * The organization's saved cards (docs: usage billing design, 2026-12-13).
 *
 * Bachs keeps the cards. billing_accounts keeps the default card's details so
 * billing can tell whether an organization has a card without calling Bachs
 * (database/brimble/8600_billing_accounts.sql). Every change here re-reads
 * the list from Bachs and writes that row, so the two can't drift for long.
 */
import { createAdminClient } from '@/lib/supabaseAdmin';
import {
    createCardSetupCheckout,
    listSavedPaymentMethods,
    removePaymentMethod,
    setDefaultPaymentMethod,
    type BachsPaymentMethodSavedData,
    type BachsSavedPaymentMethod,
} from '@/lib/bachsClient';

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

/** Write the default card (or none) to billing_accounts. */
async function recordDefault(db: AdminClient, organizationId: string, customerId: string, methods: BachsSavedPaymentMethod[]): Promise<void> {
    const card = usableCards(methods).find((pm) => pm.is_default) ?? null;
    const now = new Date().toISOString();
    const { error } = await db.from('billing_accounts').upsert({
        organization_id: organizationId,
        bachs_customer_id: customerId,
        default_payment_method_id: card?.id ?? null,
        card_brand: card?.card_brand ?? null,
        card_last4: card?.card_last4 ?? null,
        card_exp_month: card?.card_exp_month ?? null,
        card_exp_year: card?.card_exp_year ?? null,
        card_currency: card?.currency ?? null,
        card_saved_at: card ? card.created_at : null,
        updated_at: now,
    } as never, { onConflict: 'organization_id' });
    if (error) throw new Error(`Could not record the saved card: ${error.message}`);
}

/** Read the cards from Bachs and bring billing_accounts in step. */
export async function syncSavedCards(organizationId: string, customerId: string, db: AdminClient = createAdminClient()): Promise<SavedCard[]> {
    const methods = await listSavedPaymentMethods(customerId);
    await recordDefault(db, organizationId, customerId, methods);
    return usableCards(methods).map((pm) => toSavedCard(pm));
}

/** The default card as last recorded, for when Bachs can't be read. The full list lives only there. */
export async function recordedCards(organizationId: string, db: AdminClient = createAdminClient()): Promise<SavedCard[]> {
    const { data, error } = await db
        .from('billing_accounts')
        .select('bachs_customer_id, default_payment_method_id, card_brand, card_last4, card_exp_month, card_exp_year, card_currency, card_saved_at')
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw new Error(`Could not read the recorded card: ${error.message}`);
    if (!data?.default_payment_method_id) return [];
    return [toSavedCard({
        id: data.default_payment_method_id,
        customer_id: data.bachs_customer_id ?? '',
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

export async function makeDefaultCard(organizationId: string, customerId: string, paymentMethodId: string, db: AdminClient = createAdminClient()): Promise<SavedCard[]> {
    await setDefaultPaymentMethod(customerId, paymentMethodId);
    const cards = await syncSavedCards(organizationId, customerId, db);
    await retryBillsWithNewCard(organizationId, db);
    return cards;
}

export async function removeCard(organizationId: string, customerId: string, paymentMethodId: string, db: AdminClient = createAdminClient()): Promise<SavedCard[]> {
    await removePaymentMethod(customerId, paymentMethodId);
    return syncSavedCards(organizationId, customerId, db);
}

/** A Bachs checkout that saves a USD card without charging it. */
export async function startCardSetup(input: {
    organizationId: string;
    organizationSlug: string;
    customerId: string;
    returnUrl: string;
}): Promise<string> {
    const success = new URL(input.returnUrl);
    success.searchParams.set('card', 'saved');
    const cancel = new URL(input.returnUrl);
    cancel.searchParams.set('card', 'cancelled');
    const session = await createCardSetupCheckout({
        customerId: input.customerId,
        successUrl: success.toString(),
        cancelUrl: cancel.toString(),
        metadata: { org_id: input.organizationId, org_slug: input.organizationSlug, purchase_type: 'card_setup' },
    });
    return session.checkout_url;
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
    type OrgRow = { id: string; bachs_customer_id: string | null };
    let org: OrgRow | null = null;
    if (customerId) {
        const { data: row, error } = await db.from('organizations').select('id, bachs_customer_id').eq('bachs_customer_id', customerId).limit(1).maybeSingle();
        if (error) throw error;
        org = row as OrgRow | null;
    }
    if (!org && orgId) {
        const { data: row, error } = await db.from('organizations').select('id, bachs_customer_id').eq('id', orgId).maybeSingle();
        if (error) throw error;
        org = row as OrgRow | null;
    }
    const customer = org?.bachs_customer_id ?? customerId;
    if (!org || !customer) return false;
    await syncSavedCards(org.id, customer, db);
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

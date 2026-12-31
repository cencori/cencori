'use server'
import { getAuthUser } from "@/lib/auth/get-auth-user";
import { PLATFORM_PRICES_START, platformPricesLive } from '@/lib/billing/platform-pricing';

import { createServerClient } from "@/lib/supabaseServer";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { checkInternalAccess } from '@/lib/internal-access';
import { adjustCredits } from "@/lib/credits";
import { revalidatePath } from "next/cache";
import { listBachsTopups, toInvoiceSummary } from "@/lib/billing/bachs-invoices";
import { updateCustomer } from "@/lib/bachsClient";
import { updateStripeCustomer } from "@/lib/billing/stripe";

type OrgBillingDetails = {
    id: string;
    slug: string;
    name: string;
    owner_id: string;
    billing_email: string | null;
    billing_address_line1: string | null;
    billing_address_line2: string | null;
    billing_city: string | null;
    billing_state: string | null;
    billing_zip: string | null;
    billing_country: string | null;
    billing_tax_id: string | null;
    bachs_customer_id: string | null;
    billing_provider: 'stripe' | 'bachs' | 'polar' | null;
    subscription_id: string | null;
    subscription_tier: 'free' | 'pro' | 'team' | 'enterprise';
    billing_frozen?: boolean | null;
    billing_freeze_reason?: string | null;
    billing_frozen_at?: string | null;
};

type OperatorContext = {
    org: OrgBillingDetails;
    actor: {
        userId: string;
        email: string | null;
    };
};

export type BillingInvoice = {
    id: string;
    orderId: string;
    date: string;
    amount: number;
    status: 'paid' | 'pending' | 'failed' | 'refunded';
    pdfUrl: string | null;
};

export type BillingAuditEvent = {
    id: string;
    action: 'manual_refund' | 'manual_adjustment' | 'freeze' | 'unfreeze';
    amount: number | null;
    reason: string | null;
    actorEmail: string | null;
    metadata: Record<string, unknown> | null;
    createdAt: string;
};

export type BillingOperationsState = {
    allowed: boolean;
    frozen: boolean;
    freezeReason: string | null;
    frozenAt: string | null;
    events: BillingAuditEvent[];
};

async function getAuthorizedOrgBillingDetails(orgSlug: string): Promise<{ org: OrgBillingDetails } | { error: string }> {
    const supabase = await createServerClient();
    const { data: { user }, error: userError } = await getAuthUser(supabase);

    if (userError || !user) {
        return { error: 'Unauthorized' };
    }

    const { data: org, error: orgError } = await supabase
        .from('organizations')
        .select('id, slug, name, owner_id, billing_email, billing_address_line1, billing_address_line2, billing_city, billing_state, billing_zip, billing_country, billing_tax_id, bachs_customer_id, billing_provider, subscription_id, subscription_tier')
        .eq('slug', orgSlug)
        .maybeSingle();

    if (orgError || !org) {
        return { error: 'Organization not found' };
    }

    let hasAccess = org.owner_id === user.id;
    if (!hasAccess) {
        const { data: membership, error: membershipError } = await supabase
            .from('organization_members')
            .select('role')
            .eq('organization_id', org.id)
            .eq('user_id', user.id)
            .maybeSingle();

        if (membershipError) {
            console.error('[Billing Actions] Membership check failed:', membershipError);
            return { error: 'Failed to verify organization access' };
        }

        hasAccess = !!membership;
    }

    if (!hasAccess) {
        return { error: 'Forbidden' };
    }

    return {
        org: org as OrgBillingDetails
    };
}

async function getAuthorizedOrgOperatorContext(orgSlug: string): Promise<OperatorContext | { error: string }> {
    const supabase = await createServerClient();
    const { data: { user }, error: userError } = await getAuthUser(supabase);

    if (userError || !user) {
        return { error: 'Unauthorized' };
    }

    // Cencori staff only. These controls add credit without a payment and freeze billing; being
    // the organization's owner or admin is not enough, or every customer could credit themselves.
    if (!(await checkInternalAccess(user.id, user.email))) {
        return { error: 'Forbidden' };
    }

    const { data: org, error: orgError } = await supabase
        .from('organizations')
        .select('id, slug, name, owner_id, billing_email, bachs_customer_id, billing_provider, subscription_id, subscription_tier, billing_frozen, billing_freeze_reason, billing_frozen_at')
        .eq('slug', orgSlug)
        .maybeSingle();

    if (orgError || !org) {
        return { error: 'Organization not found' };
    }

    if (org.owner_id === user.id) {
        return {
            org: org as OrgBillingDetails,
            actor: {
                userId: user.id,
                email: user.email ?? null,
            },
        };
    }

    const { data: membership, error: membershipError } = await supabase
        .from('organization_members')
        .select('role')
        .eq('organization_id', org.id)
        .eq('user_id', user.id)
        .maybeSingle();

    if (membershipError) {
        console.error('[Billing Actions] Operator membership check failed:', membershipError);
        return { error: 'Failed to verify organization access' };
    }

    if (membership?.role !== 'admin') {
        return { error: 'Forbidden' };
    }

    return {
        org: org as OrgBillingDetails,
        actor: {
            userId: user.id,
            email: user.email ?? null,
        },
    };
}

async function writeBillingAuditEvent(params: {
    organizationId: string;
    actorUserId: string;
    actorEmail: string | null;
    action: 'manual_refund' | 'manual_adjustment' | 'freeze' | 'unfreeze';
    amount?: number | null;
    reason?: string | null;
    metadata?: Record<string, unknown>;
}) {
    const adminClient = createAdminClient();
    const { error } = await adminClient
        .from('billing_audit_events')
        .insert({
            organization_id: params.organizationId,
            actor_user_id: params.actorUserId,
            actor_email: params.actorEmail,
            action: params.action,
            amount: params.amount ?? null,
            reason: params.reason ?? null,
            metadata: params.metadata ?? {},
        });

    if (error) {
        console.error('[Billing Actions] Failed to write billing audit event:', error);
    }
}

export async function getInvoices(orgSlug: string) {
    const orgResult = await getAuthorizedOrgBillingDetails(orgSlug);
    if ('error' in orgResult) {
        return [];
    }
    const { org } = orgResult;

    try {
        const admin = createAdminClient();
        const { listUsageBills } = await import('@/lib/billing/usage-bills');
        const [topups, bills] = await Promise.all([
            listBachsTopups(admin, org.id),
            listUsageBills(org.id, admin).catch((error) => {
                console.error("Error fetching usage bills:", error);
                return [];
            }),
        ]);
        const usage = bills.map((bill): BillingInvoice => ({
            id: bill.id,
            orderId: bill.number,
            date: bill.paid_at ?? bill.created_at,
            amount: Number(bill.usage_usd),
            status: bill.status === 'paid' ? 'paid' : bill.status === 'failed' ? 'failed' : 'pending',
            pdfUrl: bill.status === 'paid' ? `/api/billing/usage-bills/${bill.id}?org=${encodeURIComponent(org.slug)}` : null,
        }));
        return [...topups.map((topup): BillingInvoice => toInvoiceSummary(org.slug, topup)), ...usage]
            .sort((a, b) => b.date.localeCompare(a.date));
    } catch (error) {
        console.error("Error fetching Bachs invoices:", error);
        return [];
    }
}

type BillingProfileAddress = {
    line1: string;
    line2: string;
    city: string;
    state: string;
    postalCode: string;
    country: string;
};

function normalizeText(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function toNullableText(value: unknown): string | null {
    const normalized = normalizeText(value);
    return normalized.length > 0 ? normalized : null;
}

function toBillingProfileAddress(input: BillingProfileAddress): BillingProfileAddress {
    return {
        line1: normalizeText(input.line1),
        line2: normalizeText(input.line2),
        city: normalizeText(input.city),
        state: normalizeText(input.state),
        postalCode: normalizeText(input.postalCode),
        country: normalizeText(input.country).toUpperCase(),
    };
}

export async function updateBillingDetails(orgSlug: string, formData: FormData) {
    const orgResult = await getAuthorizedOrgBillingDetails(orgSlug);
    if ('error' in orgResult) {
        return { error: orgResult.error };
    }

    const supabase = await createServerClient();
    const name = String(formData.get('name') || '').trim();
    const email = String(formData.get('email') || '').trim();
    const address = toBillingProfileAddress({
        line1: normalizeText(formData.get('line1')),
        line2: normalizeText(formData.get('line2')),
        city: normalizeText(formData.get('city')),
        state: normalizeText(formData.get('state')),
        postalCode: normalizeText(formData.get('zip')),
        country: normalizeText(formData.get('country')),
    });
    // Kept in Cencori and printed on invoices; Bachs has no tax ID field.
    const taxId = normalizeText(formData.get('taxId'));

    if (!name || !email) {
        return { error: 'Organization name and billing email are required.' };
    }

    const { error } = await supabase
        .from('organizations')
        .update({
            name,
            billing_email: email,
            billing_address_line1: toNullableText(address.line1),
            billing_address_line2: toNullableText(address.line2),
            billing_city: toNullableText(address.city),
            billing_state: toNullableText(address.state),
            billing_zip: toNullableText(address.postalCode),
            billing_country: toNullableText(address.country),
            billing_tax_id: toNullableText(taxId),
        })
        .eq('id', orgResult.org.id);

    if (error) {
        console.error('Error updating billing details:', error);
        return { error: error.message };
    }

    // Keep the Bachs customer (receipts, the billing portal) in step. Bachs
    // replaces the whole address and needs line 1 and the country, so an
    // incomplete address clears it there.
    let warning: string | undefined;
    if (orgResult.org.bachs_customer_id) {
        try {
            const country = address.country;
            await updateCustomer(orgResult.org.bachs_customer_id, {
                name,
                email,
                billing_address: address.line1 && /^[A-Z]{2}$/.test(country)
                    ? {
                        line1: address.line1,
                        line2: toNullableText(address.line2),
                        city: toNullableText(address.city),
                        state: toNullableText(address.state),
                        postal_code: toNullableText(address.postalCode),
                        country,
                    }
                    : null,
            });
        } catch (bachsError) {
            console.error('[Billing Actions] Bachs customer sync failed:', bachsError);
            warning = 'Billing details were saved, but receipts may show the old details until the next update.';
        }
    }
    const { data: stripe } = await createAdminClient().from('organizations').select('stripe_customer_id').eq('id', orgResult.org.id).maybeSingle();
    if (stripe?.stripe_customer_id) {
        try {
            await updateStripeCustomer(stripe.stripe_customer_id, {
                name,
                email,
                address: address.line1 && /^[A-Z]{2}$/.test(address.country)
                    ? {
                        line1: address.line1,
                        line2: address.line2,
                        city: address.city,
                        state: address.state,
                        postal_code: address.postalCode,
                        country: address.country,
                    }
                    : null,
            });
        } catch (stripeError) {
            console.error('[Billing Actions] Stripe customer sync failed:', stripeError);
            warning = 'Billing details were saved, but receipts may show the old details until the next update.';
        }
    }

    revalidatePath(`/${orgSlug}/~/billing`);
    return { success: true, warning };
}

export async function getBillingOperationsState(orgSlug: string): Promise<BillingOperationsState> {
    const operatorContext = await getAuthorizedOrgOperatorContext(orgSlug);
    if ('error' in operatorContext) {
        return {
            allowed: false,
            frozen: false,
            freezeReason: null,
            frozenAt: null,
            events: [],
        };
    }

    const adminClient = createAdminClient();
    const { data: events, error } = await adminClient
        .from('billing_audit_events')
        .select('id, action, amount, reason, actor_email, metadata, created_at')
        .eq('organization_id', operatorContext.org.id)
        .order('created_at', { ascending: false })
        .limit(20);

    if (error) {
        console.error('[Billing Actions] Failed to load billing audit events:', error);
    }

    return {
        allowed: true,
        frozen: Boolean(operatorContext.org.billing_frozen),
        freezeReason: operatorContext.org.billing_freeze_reason ?? null,
        frozenAt: operatorContext.org.billing_frozen_at ?? null,
        events: (events || []).map((event) => ({
            id: event.id,
            action: event.action,
            amount: event.amount !== null ? Number(event.amount) : null,
            reason: event.reason,
            actorEmail: event.actor_email,
            metadata: (event.metadata ?? {}) as Record<string, unknown>,
            createdAt: event.created_at,
        })),
    };
}

export async function applyManualCreditOperation(
    orgSlug: string,
    input: {
        operation: 'refund' | 'adjustment';
        amount: number;
        reason: string;
        direction?: 'credit' | 'debit';
    }
) {
    const operatorContext = await getAuthorizedOrgOperatorContext(orgSlug);
    if ('error' in operatorContext) {
        return { error: operatorContext.error };
    }

    const amount = Number(input.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
        return { error: 'Amount must be greater than 0.' };
    }

    const reason = input.reason?.trim();
    if (!reason) {
        return { error: 'Reason is required.' };
    }

    let delta = amount;
    if (input.operation === 'adjustment' && input.direction === 'debit') {
        delta = -amount;
    }

    const transactionType = input.operation === 'refund' ? 'refund' : 'adjustment';
    const action = input.operation === 'refund' ? 'manual_refund' : 'manual_adjustment';

    const description = input.operation === 'refund'
        ? `Manual refund: ${reason}`
        : `Manual adjustment: ${reason}`;

    const success = await adjustCredits(
        operatorContext.org.id,
        delta,
        transactionType,
        description,
        {
            operator_user_id: operatorContext.actor.userId,
            operator_email: operatorContext.actor.email,
            direction: delta >= 0 ? 'credit' : 'debit',
            source: 'billing_operational_controls',
        }
    );

    if (!success) {
        return { error: 'Unable to apply this credit operation. Check balance and try again.' };
    }

    await writeBillingAuditEvent({
        organizationId: operatorContext.org.id,
        actorUserId: operatorContext.actor.userId,
        actorEmail: operatorContext.actor.email,
        action,
        amount: delta,
        reason,
        metadata: {
            operation: input.operation,
            direction: delta >= 0 ? 'credit' : 'debit',
            source: 'billing_operational_controls',
        },
    });

    revalidatePath(`/${orgSlug}/~/billing`);
    return { success: true };
}

export async function setBillingFreezeState(
    orgSlug: string,
    input: {
        frozen: boolean;
        reason?: string;
    }
) {
    const operatorContext = await getAuthorizedOrgOperatorContext(orgSlug);
    if ('error' in operatorContext) {
        return { error: operatorContext.error };
    }

    const reason = input.reason?.trim() || null;
    if (input.frozen && !reason) {
        return { error: 'Freeze reason is required.' };
    }

    const adminClient = createAdminClient();
    const nowIso = new Date().toISOString();

    const { error } = await adminClient
        .from('organizations')
        .update({
            billing_frozen: input.frozen,
            billing_freeze_reason: input.frozen ? reason : null,
            billing_frozen_at: input.frozen ? nowIso : null,
            billing_frozen_by: input.frozen ? operatorContext.actor.userId : null,
        })
        .eq('id', operatorContext.org.id);

    if (error) {
        console.error('[Billing Actions] Failed to update billing freeze state:', error);
        return { error: 'Failed to update billing freeze state.' };
    }

    await writeBillingAuditEvent({
        organizationId: operatorContext.org.id,
        actorUserId: operatorContext.actor.userId,
        actorEmail: operatorContext.actor.email,
        action: input.frozen ? 'freeze' : 'unfreeze',
        reason: reason ?? (input.frozen ? 'Manual freeze applied' : 'Manual freeze removed'),
        metadata: {
            source: 'billing_operational_controls',
            frozen: input.frozen,
        },
    });

    revalidatePath(`/${orgSlug}/~/billing`);
    return { success: true };
}

export type SpendingCapState = {
    capUsd: number | null;
    spendUsd: number;
    canEdit: boolean;
};

/** Owners and admins may change the spending cap; any member may see it. */
async function spendingCapAccess(orgSlug: string): Promise<{ orgId: string; canEdit: boolean } | { error: string }> {
    const orgResult = await getAuthorizedOrgBillingDetails(orgSlug);
    if ('error' in orgResult) return { error: orgResult.error };
    const supabase = await createServerClient();
    const { data: { user } } = await getAuthUser(supabase);
    if (!user) return { error: 'Unauthorized' };
    if (orgResult.org.owner_id === user.id) return { orgId: orgResult.org.id, canEdit: true };
    const { data: membership } = await supabase
        .from('organization_members')
        .select('role')
        .eq('organization_id', orgResult.org.id)
        .eq('user_id', user.id)
        .maybeSingle();
    const role = (membership as { role?: string } | null)?.role;
    return { orgId: orgResult.org.id, canEdit: role === 'owner' || role === 'admin' };
}

export async function getSpendingCap(orgSlug: string): Promise<SpendingCapState | null> {
    const access = await spendingCapAccess(orgSlug);
    if ('error' in access) return null;
    const { getSpendingCapState } = await import('@/lib/billing/spending-cap');
    const state = await getSpendingCapState(access.orgId);
    if (!state) return null;
    return { capUsd: state.spending_cap_usd, spendUsd: state.spend_usd, canEdit: access.canEdit };
}

export async function updateSpendingCap(orgSlug: string, capUsd: number | null): Promise<{ success: true } | { error: string }> {
    const access = await spendingCapAccess(orgSlug);
    if ('error' in access) return { error: access.error };
    if (!access.canEdit) return { error: 'Only owners and admins can change the spending cap.' };
    if (capUsd !== null && (!Number.isFinite(capUsd) || capUsd <= 0 || capUsd > 1_000_000)) {
        return { error: 'Enter a cap above $0, up to $1,000,000.' };
    }
    const { setSpendingCap } = await import('@/lib/billing/spending-cap');
    const result = await setSpendingCap(access.orgId, capUsd === null ? null : Math.round(capUsd * 100) / 100);
    if (!result.ok) return { error: result.error };
    revalidatePath(`/${orgSlug}/~/billing`);
    return { success: true };
}

/** The billing period's usage so far, by category, meter and source, with a projection. Any member may see it. */
export async function getCurrentPeriodSpend(orgSlug: string) {
    const orgResult = await getAuthorizedOrgBillingDetails(orgSlug);
    if ('error' in orgResult) return null;
    const { getPeriodSpend } = await import('@/lib/billing/period-spend');
    return getPeriodSpend(orgResult.org.id, orgResult.org.subscription_tier);
}

export type PostpaidState = {
    eligible: boolean;
    reason: 'plan_required' | 'card_required' | null;
    enabled: boolean;
    paused: boolean;
    unbilledUsd: number;
    outstandingUsd: number;
    creditLimitUsd: number;
    spendingCapUsd: number | null;
    canEdit: boolean;
    /** Turned off by someone in the organization: the default never turns it back on. */
    optedOut: boolean;
    /** When it turns on by itself (on Pro, with a card, unless turned off); null once that has passed. */
    autoOnAt: string | null;
};

/** Billing afterwards: whether it's on, and whether it can be. Any member may see it. */
export async function getPostpaidState(orgSlug: string): Promise<PostpaidState | null> {
    const access = await spendingCapAccess(orgSlug);
    if ('error' in access) return null;
    const admin = createAdminClient();
    const [{ data: org }, { data: account }, { data: headroom }, { data: optOut }] = await Promise.all([
        admin.from('organizations').select('subscription_tier, postpaid_enabled, postpaid_paused_at, unbilled_usage_usd, postpaid_credit_limit_usd, spending_cap_usd').eq('id', access.orgId).maybeSingle(),
        admin.from('billing_accounts').select('default_payment_method_id').eq('organization_id', access.orgId).maybeSingle(),
        admin.rpc('billing_headroom', { p_org_id: access.orgId }),
        admin.from('postpaid_opt_outs').select('organization_id').eq('organization_id', access.orgId).maybeSingle(),
    ]);
    if (!org) return null;
    const o = org as { subscription_tier: string | null; postpaid_enabled: boolean | null; postpaid_paused_at: string | null; unbilled_usage_usd: number | string | null; postpaid_credit_limit_usd: number | string | null; spending_cap_usd: number | string | null };
    const paidPlan = o.subscription_tier === 'pro' || o.subscription_tier === 'team';
    const hasCard = !!(account as { default_payment_method_id?: string | null } | null)?.default_payment_method_id;
    return {
        eligible: paidPlan && hasCard,
        reason: !paidPlan ? 'plan_required' : !hasCard ? 'card_required' : null,
        enabled: !!o.postpaid_enabled,
        paused: !!o.postpaid_paused_at,
        unbilledUsd: Number(o.unbilled_usage_usd) || 0,
        outstandingUsd: Number((headroom as { outstanding_usd?: number | string } | null)?.outstanding_usd) || 0,
        creditLimitUsd: Number(o.postpaid_credit_limit_usd) || 50,
        spendingCapUsd: o.spending_cap_usd == null ? null : Number(o.spending_cap_usd),
        canEdit: access.canEdit,
        optedOut: !!optOut,
        autoOnAt: paidPlan && !o.postpaid_enabled && !optOut && !platformPricesLive() ? PLATFORM_PRICES_START : null,
    };
}

/**
 * Turn billing afterwards on or off. On: usage beyond included usage and
 * credits goes on a bill charged to the default card on the renewal day.
 * Off: what's unbilled is billed once more at the next hourly run.
 * `capUsd` sets a spending cap at the same time (the console suggests $100).
 */
export async function setPostpaid(orgSlug: string, enabled: boolean, capUsd?: number | null): Promise<{ success: true } | { error: string }> {
    const access = await spendingCapAccess(orgSlug);
    if ('error' in access) return { error: access.error };
    if (!access.canEdit) return { error: 'Only owners and admins can change how usage is billed.' };
    const admin = createAdminClient();
    const { data, error } = await admin.rpc('set_postpaid', { p_org_id: access.orgId, p_enabled: enabled });
    const result = data as { success?: boolean; error_code?: string } | null;
    if (error || !result?.success) {
        if (result?.error_code === 'plan_required') return { error: 'Billing afterwards is part of Pro.' };
        if (result?.error_code === 'card_required') return { error: 'Save a card first.' };
        console.error('[Billing Actions] set_postpaid failed:', error ?? result);
        return { error: 'Could not change billing. Try again shortly.' };
    }
    if (enabled && capUsd != null && Number.isFinite(capUsd) && capUsd > 0) {
        const { setSpendingCap } = await import('@/lib/billing/spending-cap');
        await setSpendingCap(access.orgId, Math.round(capUsd * 100) / 100);
    }
    revalidatePath(`/${orgSlug}/~/billing`);
    return { success: true };
}

/**
 * What the platform costs beyond models and web (set 2026-12-13): agent runs,
 * session turns, outside-app tool calls, memory, document pages, browser
 * time, WhatsApp messages and traces over the plan's allowance.
 *
 * Each price is charged from the same pool as model usage: the period's
 * included usage first, then credits, then billing afterwards
 * (charge_organization_usage, database/brimble/8500_usage_billing.sql).
 * Enterprise is covered by its contract. Failed work is free.
 *
 * Prices start on PLATFORM_PRICES_START, so customers have notice (set 2026-12-13 for January 1, 2027).
 * Before then the usage still shows on the bill's breakdown, at $0.
 *
 * Set against comparable products: LangSmith Deployment ($0.005 a run),
 * LangGraph ($0.001 a step), Mem0 Pro (about $0.005 a retrieval), LlamaParse
 * (about $0.003 a page), Browserbase ($0.12 an hour), Langfuse ($8 per 100k).
 * Change a price here; the pricing page and docs read these numbers.
 */
import { usageFor } from './meters';

import { PLATFORM_PRICE_STARTS, PLATFORM_PRICES_START, PLATFORM_PRICES_USD } from './platform-prices';

export { PLATFORM_PRICE_STARTS, PLATFORM_PRICES_START, PLATFORM_PRICES_USD };

export type PlatformMeter = keyof typeof PLATFORM_PRICES_USD;

/** Whether prices apply yet: `meter`'s own start date, or the general one. */
export function platformPricesLive(now: Date = new Date(), meter?: PlatformMeter): boolean {
    const start = (meter && PLATFORM_PRICE_STARTS[meter]) || PLATFORM_PRICES_START;
    return now.getTime() >= Date.parse(start);
}

/** The charge for `quantity` units of a platform meter, rounded to a millionth of a dollar. */
export function platformCharge(meter: PlatformMeter, quantity = 1, now: Date = new Date()): number {
    if (!platformPricesLive(now, meter) || !(quantity > 0)) return 0;
    return Math.round(PLATFORM_PRICES_USD[meter] * quantity * 1_000_000) / 1_000_000;
}

export interface PlatformUsage {
    organizationId: string;
    meter: PlatformMeter;
    /** Units used; 1 unless the meter counts pages, minutes or spans. */
    quantity?: number;
    /**
     * Unique per charge (a run id, a request id plus its meter). A second charge
     * with the same reference is skipped, so retries never charge twice.
     */
    reference: string;
    /** The endpoint or operation, as it shows on the breakdown ("runs.execute", "/v1/memory/search"). */
    endpoint?: string;
    /** The app, model or other thing used ("gmail"). */
    detail?: string;
    projectId?: string | null;
    apiKeyId?: string | null;
    /** The organization's plan when the caller has it; read otherwise. */
    tier?: string | null;
    now?: Date;
    /**
     * The project's customer this was for. When the project charges its
     * customers (lib/end-user-billing.ts), the same usage is billed to them at
     * this charge plus their plan's markup.
     */
    endUserId?: string | null;
    /** 'production' or 'test', for the customer's usage. */
    environment?: string | null;
}

type AdminClient = ReturnType<typeof import('@/lib/supabaseAdmin').createAdminClient>;

async function organizationTier(supabase: AdminClient, organizationId: string): Promise<string | null> {
    const { data } = await supabase
        .from('organizations')
        .select('subscription_tier')
        .eq('id', organizationId)
        .maybeSingle();
    return (data as { subscription_tier?: string | null } | null)?.subscription_tier ?? null;
}

/**
 * Charge one platform usage event, or record it at $0 before prices start
 * (and on Enterprise). Never throws: billing must not break the call it bills.
 * Returns the amount charged.
 */
export async function chargePlatformUsage(usage: PlatformUsage): Promise<number> {
    const quantity = usage.quantity ?? 1;
    if (!usage.organizationId || !(quantity > 0)) return 0;
    try {
        const { createAdminClient } = await import('@/lib/supabaseAdmin');
        const supabase = createAdminClient();
        const record = usageFor(usage.meter, {
            quantity,
            ...(usage.endpoint ? { endpoint: usage.endpoint } : {}),
            ...(usage.detail ? { detail: usage.detail } : {}),
            ...(usage.projectId ? { project_id: usage.projectId } : {}),
            ...(usage.apiKeyId ? { api_key_id: usage.apiKeyId } : {}),
        });

        const tier = usage.tier !== undefined ? usage.tier : await organizationTier(supabase, usage.organizationId);
        const amount = tier === 'enterprise' ? 0 : platformCharge(usage.meter, quantity, usage.now);
        await meterPlatformUsageForEndUser(usage, amount);
        const { recordFreeUsage, deductCredits } = await import('@/lib/credits');
        if (!(amount > 0)) {
            await recordFreeUsage(usage.organizationId, record);
            return 0;
        }

        const { data: existing } = await supabase
            .from('credit_transactions')
            .select('id')
            .eq('organization_id', usage.organizationId)
            .eq('transaction_type', 'usage')
            .eq('reference_id', usage.reference)
            .maybeSingle();
        if ((existing as { id?: string } | null)?.id) return 0;

        const charged = await deductCredits(
            usage.organizationId,
            amount,
            `Usage charge: ${usage.endpoint ?? usage.meter}`,
            usage.reference,
            record,
        );
        return charged ? amount : 0;
    } catch (error) {
        console.warn(`[Billing] Could not charge ${usage.meter} for ${usage.organizationId}:`, error instanceof Error ? error.message : error);
        return 0;
    }
}

/** Bill a platform charge on to the project's customer, when there is one and the project charges them. */
async function meterPlatformUsageForEndUser(usage: PlatformUsage, amountUsd: number): Promise<void> {
    const customer = usage.endUserId?.trim();
    if (!customer || !usage.projectId) return;
    const { projectBillsEndUsers, meterEndUser } = await import('@/lib/end-user-billing');
    if (!(await projectBillsEndUsers(usage.projectId))) return;
    meterEndUser({
        projectId: usage.projectId,
        externalUserId: customer,
        ref: `platform:${usage.meter}:${usage.reference}`,
        environment: usage.environment ?? 'production',
        occurredAt: usage.now?.getTime(),
        kind: 'platform',
        meter: usage.meter,
        model: usage.detail ?? null,
        costBasisUsd: amountUsd,
        providerCostUsd: 0,
    });
}

/** Fire and forget: for hot paths that must not wait on billing. */
export function chargePlatformUsageLater(usage: PlatformUsage): void {
    void chargePlatformUsage(usage);
}

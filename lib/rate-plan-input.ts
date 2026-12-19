/**
 * Checks and cleans the fields of a rate plan (the price list a project
 * charges its customers on) before it is saved. Shared by the dashboard and
 * the /v1/rate-plans API. Browser-safe.
 */

export const RATE_PLAN_CURRENCIES = ['USD', 'NGN'] as const;
export const PRICING_MODELS = ['flat', 'tiered', 'volume'] as const;

export interface PricingTier {
    /** Month-to-date tokens this tier runs up to; null for the last tier. */
    up_to: number | null;
    /** Price per token, in the plan's currency. */
    unit_amount: number;
}

const LIMIT_FIELDS = [
    'daily_token_limit', 'monthly_token_limit',
    'daily_request_limit', 'monthly_request_limit', 'requests_per_minute',
    'daily_cost_limit_usd', 'monthly_cost_limit_usd',
] as const;

type Result = { ok: true; fields: Record<string, unknown> } | { ok: false; error: string };

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Validate the pricing fields present in `body`; fields absent are left out. */
export function cleanRatePlanInput(body: Record<string, unknown>): Result {
    const fields: Record<string, unknown> = {};

    if ('currency' in body) {
        const currency = typeof body.currency === 'string' ? body.currency.trim().toUpperCase() : '';
        if (!(RATE_PLAN_CURRENCIES as readonly string[]).includes(currency)) return { ok: false, error: 'currency must be USD or NGN' };
        fields.currency = currency;
    }
    if ('markup_percentage' in body) {
        const v = body.markup_percentage;
        if (v === null) fields.markup_percentage = null;
        else if (!isNum(v) || v < 0 || v > 10_000) return { ok: false, error: 'markup_percentage must be a number from 0 to 10000' };
        else fields.markup_percentage = v;
    }
    if ('flat_rate_per_request' in body) {
        const v = body.flat_rate_per_request;
        if (v === null) fields.flat_rate_per_request = null;
        else if (!isNum(v) || v < 0) return { ok: false, error: 'flat_rate_per_request must be 0 or more, in the plan\'s currency' };
        else fields.flat_rate_per_request = v;
    }
    for (const key of LIMIT_FIELDS) {
        if (!(key in body)) continue;
        const v = body[key];
        if (v === null || v === '') fields[key] = null;
        else if (!isNum(v) || v < 0) return { ok: false, error: `${key} must be 0 or more, or null for no limit` };
        else fields[key] = v;
    }
    if ('overage_action' in body) {
        if (body.overage_action !== 'block' && body.overage_action !== 'alert_only') return { ok: false, error: 'overage_action must be block or alert_only' };
        fields.overage_action = body.overage_action;
    }
    if ('allowed_models' in body) {
        const v = body.allowed_models;
        if (v === null) fields.allowed_models = null;
        else if (!Array.isArray(v) || !v.every((m) => typeof m === 'string')) return { ok: false, error: 'allowed_models must be a list of model names, or null for all' };
        else fields.allowed_models = v.map((m) => m.trim()).filter(Boolean);
    }
    if ('pricing_model' in body) {
        if (!(PRICING_MODELS as readonly unknown[]).includes(body.pricing_model)) return { ok: false, error: 'pricing_model must be flat, tiered or volume' };
        fields.pricing_model = body.pricing_model;
    }
    if ('pricing_tiers' in body) {
        const tiers = cleanTiers(body.pricing_tiers);
        if (typeof tiers === 'string') return { ok: false, error: tiers };
        fields.pricing_tiers = tiers;
    }
    const model = fields.pricing_model ?? body.pricing_model;
    if ((model === 'tiered' || model === 'volume') && 'pricing_model' in fields && !('pricing_tiers' in fields)) {
        return { ok: false, error: `A ${model} plan needs pricing_tiers` };
    }
    return { ok: true, fields };
}

/** Tiers in order, each ending above the last, the final one open-ended. */
export function cleanTiers(value: unknown): PricingTier[] | null | string {
    if (value === null) return null;
    if (!Array.isArray(value) || value.length === 0 || value.length > 20) return 'pricing_tiers must be a list of 1 to 20 tiers';
    const tiers: PricingTier[] = [];
    let previous = 0;
    for (const [i, raw] of value.entries()) {
        const tier = raw as { up_to?: unknown; unit_amount?: unknown };
        const last = i === value.length - 1;
        if (!isNum(tier.unit_amount) || tier.unit_amount < 0) return `Tier ${i + 1}: unit_amount must be 0 or more (price per token)`;
        if (last) {
            if (tier.up_to !== null && tier.up_to !== undefined) return 'The last tier must have up_to null (no ceiling)';
            tiers.push({ up_to: null, unit_amount: tier.unit_amount });
        } else {
            if (!isNum(tier.up_to) || !Number.isInteger(tier.up_to) || tier.up_to <= previous) return `Tier ${i + 1}: up_to must be a whole number of tokens above the tier before`;
            previous = tier.up_to;
            tiers.push({ up_to: tier.up_to, unit_amount: tier.unit_amount });
        }
    }
    return tiers;
}

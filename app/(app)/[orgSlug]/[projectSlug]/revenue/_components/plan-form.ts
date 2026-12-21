import { type RatePlanForm, type TierFormRow, type PricingTier, type RatePlan } from "./types";

export const emptyForm: RatePlanForm = {
  name: "", slug: "", is_default: false,
  daily_token_limit: "", monthly_token_limit: "",
  daily_request_limit: "", monthly_request_limit: "", requests_per_minute: "",
  daily_cost_limit_usd: "", monthly_cost_limit_usd: "",
  markup_percentage: "",
  flat_rate_per_request: "",
  currency: "USD",
  pricing_model: "flat",
  pricing_tiers: [],
  allowed_models: "", overage_action: "block",
};

export const DEFAULT_TIER_ROWS: TierFormRow[] = [
  { up_to: "1000000", price_per_million: "" },
  { up_to: "", price_per_million: "" },
];

export function tiersToForm(tiers: PricingTier[] | null): TierFormRow[] {
  if (!tiers?.length) return [];
  return tiers.map((tier) => ({
    up_to: tier.up_to == null ? "" : String(tier.up_to),
    price_per_million: String(Number((tier.unit_amount * 1_000_000).toPrecision(12))),
  }));
}

/** Browser-side check of a tier list; returns an error message or null. */
export function validateTierRows(rows: TierFormRow[]): string | null {
  if (rows.length === 0) return "Add at least one tier.";
  let previous = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const isLast = i === rows.length - 1;
    const price = row.price_per_million.trim();
    if (price === "" || !Number.isFinite(Number(price)) || Number(price) < 0) {
      return `Tier ${i + 1}: enter a price of 0 or more.`;
    }
    if (isLast) break;
    const upTo = Number(row.up_to);
    if (row.up_to.trim() === "" || !Number.isFinite(upTo) || upTo <= 0) {
      return `Tier ${i + 1}: enter an "Up to" token count.`;
    }
    if (upTo <= previous) return "Each tier's \"Up to\" must be higher than the one before.";
    previous = upTo;
  }
  return null;
}

export function planToForm(plan: RatePlan): RatePlanForm {
  return {
    name: plan.name, slug: plan.slug, is_default: plan.is_default,
    daily_token_limit: plan.daily_token_limit?.toString() ?? "",
    monthly_token_limit: plan.monthly_token_limit?.toString() ?? "",
    daily_request_limit: plan.daily_request_limit?.toString() ?? "",
    monthly_request_limit: plan.monthly_request_limit?.toString() ?? "",
    requests_per_minute: plan.requests_per_minute?.toString() ?? "",
    daily_cost_limit_usd: plan.daily_cost_limit_usd?.toString() ?? "",
    monthly_cost_limit_usd: plan.monthly_cost_limit_usd?.toString() ?? "",
    markup_percentage: plan.markup_percentage?.toString() ?? "",
    flat_rate_per_request: plan.flat_rate_per_request?.toString() ?? "",
    currency: plan.currency === "NGN" ? "NGN" : "USD",
    pricing_model: plan.pricing_model ?? "flat",
    pricing_tiers: tiersToForm(plan.pricing_tiers),
    allowed_models: plan.allowed_models?.join(", ") ?? "",
    overage_action: plan.overage_action,
  };
}

export function formToPayload(form: RatePlanForm) {
  const parseNum = (v: string) => (v.trim() === "" ? null : Number(v));
  return {
    name: form.name, slug: form.slug, is_default: form.is_default,
    daily_token_limit: parseNum(form.daily_token_limit),
    monthly_token_limit: parseNum(form.monthly_token_limit),
    daily_request_limit: parseNum(form.daily_request_limit),
    monthly_request_limit: parseNum(form.monthly_request_limit),
    requests_per_minute: parseNum(form.requests_per_minute),
    daily_cost_limit_usd: parseNum(form.daily_cost_limit_usd),
    monthly_cost_limit_usd: parseNum(form.monthly_cost_limit_usd),
    markup_percentage: parseNum(form.markup_percentage),
    flat_rate_per_request: parseNum(form.flat_rate_per_request),
    currency: form.currency,
    pricing_model: form.pricing_model,
    pricing_tiers: form.pricing_model === "flat"
      ? null
      : form.pricing_tiers.map((row, index) => ({
          up_to: index === form.pricing_tiers.length - 1 ? null : Number(row.up_to),
          unit_amount: Number(row.price_per_million) / 1_000_000,
        })),
    allowed_models: form.allowed_models.trim()
      ? form.allowed_models.split(",").map(s => s.trim()).filter(Boolean)
      : null,
    overage_action: form.overage_action,
  };
}

export const OVERAGE_LABELS: Record<string, string> = { block: "block", alert_only: "alert" };

export const OVERAGE_COLORS: Record<string, string> = {
  block: "bg-red-500/20 text-red-400",
  alert_only: "bg-amber-500/20 text-amber-400",
};

export interface BillingConfig {
  end_user_billing_enabled: boolean;
  customer_markup_percentage: number;
  billing_cycle: "daily" | "weekly" | "monthly";
  default_rate_plan_id: string | null;
}

export interface DailyBreakdown {
  date: string;
  requests: number;
  tokens: number;
  cost: number;
  revenue: number;
  total_customers: number;
  active_customers: number;
}

export interface TopUser {
  end_user_id: string;
  requests: number;
  tokens: number;
  provider_cost_usd: number;
  customer_revenue_usd: number;
}

export interface BillingStats {
  period: string;
  total_end_users: number;
  active_end_users: number;
  total_requests: number;
  total_tokens: number;
  provider_cost_usd: number;
  customer_revenue_usd: number;
  margin_usd: number;
  margin_percentage: number;
  environment?: StatsEnvironment;
  revenue_by_currency?: Partial<Record<PlanCurrency, number>>;
  top_users: TopUser[];
  daily_breakdown: DailyBreakdown[];
}

export type StatsEnvironment = "production" | "test";

export type PlanCurrency = "USD" | "NGN";

export type PricingModel = "flat" | "tiered" | "volume";

export interface PricingTier {
  up_to: number | null;
  unit_amount: number;
}

export interface TierFormRow {
  up_to: string;
  price_per_million: string;
}

export interface PaymentAccount {
  connected: boolean;
  provider?: "paystack" | "flutterwave";
  mode?: "live" | "test";
  currency?: string;
  connected_at?: string;
}

export interface EndUser {
  id: string;
  external_id: string;
  display_name: string | null;
  rate_plan_id: string | null;
  rate_plan_name: string | null;
  status: "active" | "blocked";
  metadata: Record<string, unknown> | null;
  requests_30d: number;
  tokens_30d: number;
  cost_30d: number;
  last_seen_at: string | null;
  created_at: string;
}

export interface EndUserStats {
  total_end_users: number;
  active_end_users: number;
  total_requests: number;
  total_tokens: number;
  customer_revenue_usd: number;
  daily_breakdown: DailyBreakdown[];
}

export interface Pagination {
  page: number;
  per_page: number;
  total: number;
  total_pages: number;
}

export interface DailyUsage {
  date: string;
  requests: number;
  tokens: number;
  cost: number;
}

export interface RatePlan {
  id: string;
  name: string;
  slug: string;
  is_default: boolean;
  daily_token_limit: number | null;
  monthly_token_limit: number | null;
  daily_request_limit: number | null;
  monthly_request_limit: number | null;
  requests_per_minute: number | null;
  daily_cost_limit_usd: number | null;
  monthly_cost_limit_usd: number | null;
  markup_percentage: number | null;
  flat_rate_per_request: number | null;
  currency: PlanCurrency;
  pricing_model: PricingModel;
  pricing_tiers: PricingTier[] | null;
  allowed_models: string[] | null;
  overage_action: "block" | "alert_only";
  end_user_count: number;
  created_at: string;
}

export interface RatePlanForm {
  name: string;
  slug: string;
  is_default: boolean;
  daily_token_limit: string;
  monthly_token_limit: string;
  daily_request_limit: string;
  monthly_request_limit: string;
  requests_per_minute: string;
  daily_cost_limit_usd: string;
  monthly_cost_limit_usd: string;
  markup_percentage: string;
  flat_rate_per_request: string;
  currency: PlanCurrency;
  pricing_model: PricingModel;
  pricing_tiers: TierFormRow[];
  allowed_models: string;
  overage_action: "block" | "alert_only";
}

export interface Invoice {
  id: string;
  end_user_id: string;
  end_user_external_id: string | null;
  end_user_name: string | null;
  end_user_email: string | null;
  stripe_invoice_id: string | null;
  period_start: string;
  period_end: string;
  total_requests: number;
  total_tokens: number;
  subtotal_usd: number;
  markup_usd: number;
  total_usd: number;
  currency: PlanCurrency;
  total: number;
  payment_provider: "stripe" | "paystack" | "flutterwave" | null;
  payment_url: string | null;
  fee_charged_usd: number | null;
  voided_at: string | null;
  status: InvoiceStatus;
  sent_at: string | null;
  paid_at: string | null;
  created_at: string;
}

export type InvoiceStatus = "draft" | "sent" | "paid" | "void" | "overdue" | "uncollectible";

export type InvoiceAction = "send" | "void" | "mark_paid" | "check";

export interface GenerateInvoicesResult {
  period: { start: string; end: string };
  generated: number;
  skipped: number;
  errors: number;
  invoices: Invoice[];
  error_details?: unknown;
}

export interface PageProps {
  params: Promise<{ orgSlug: string; projectSlug: string }>;
}

export type Tab = "configuration" | "end_users" | "rate_plans" | "revenue";

export type PaymentProviderId = "stripe" | "paystack" | "flutterwave";

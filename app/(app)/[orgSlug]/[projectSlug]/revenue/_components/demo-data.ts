import {
  type BillingConfig,
  type RatePlan,
  type EndUser,
  type DailyBreakdown,
  type StatsEnvironment,
  type BillingStats,
  type EndUserStats,
  type DailyUsage,
  type Invoice,
} from "./types";

// Demo fixtures stay entirely in the browser. They never pass through an API
// route and are only used when the page is opened with `?demo=1`.
export const DEMO_BILLING_CONFIG: BillingConfig = {
  end_user_billing_enabled: true,
  customer_markup_percentage: 68,
  billing_cycle: "monthly",
  default_rate_plan_id: "demo-growth",
};

export const DEMO_RATE_PLANS: RatePlan[] = [
  {
    id: "demo-starter", name: "Starter", slug: "starter", is_default: false,
    daily_token_limit: 250_000, monthly_token_limit: 5_000_000,
    daily_request_limit: 500, monthly_request_limit: 10_000, requests_per_minute: 30,
    daily_cost_limit_usd: 15, monthly_cost_limit_usd: 250,
    markup_percentage: 55,
    flat_rate_per_request: 0.004, currency: "USD", pricing_model: "flat", pricing_tiers: null,
    allowed_models: ["gpt-5-mini", "claude-haiku-4-5"], overage_action: "block",
    end_user_count: 128, created_at: "2026-05-12T10:00:00.000Z",
  },
  {
    id: "demo-growth", name: "Growth", slug: "growth", is_default: true,
    daily_token_limit: 2_000_000, monthly_token_limit: 45_000_000,
    daily_request_limit: 3_000, monthly_request_limit: 75_000, requests_per_minute: 120,
    daily_cost_limit_usd: 90, monthly_cost_limit_usd: 1_800,
    markup_percentage: null,
    flat_rate_per_request: 0.002, currency: "USD", pricing_model: "flat", pricing_tiers: null,
    allowed_models: ["gpt-5", "claude-sonnet-4-5", "gemini-2.5-pro"], overage_action: "alert_only",
    end_user_count: 64, created_at: "2026-05-18T10:00:00.000Z",
  },
  {
    id: "demo-scale", name: "Scale", slug: "scale", is_default: false,
    daily_token_limit: null, monthly_token_limit: 300_000_000,
    daily_request_limit: null, monthly_request_limit: 500_000, requests_per_minute: 600,
    daily_cost_limit_usd: null, monthly_cost_limit_usd: 18_000_000,
    markup_percentage: null,
    flat_rate_per_request: null, currency: "NGN", pricing_model: "tiered",
    pricing_tiers: [
      { up_to: 10_000_000, unit_amount: 0.012 },
      { up_to: 100_000_000, unit_amount: 0.009 },
      { up_to: null, unit_amount: 0.006 },
    ],
    allowed_models: null, overage_action: "alert_only",
    end_user_count: 18, created_at: "2026-06-02T10:00:00.000Z",
  },
];

export const DEMO_USERS: EndUser[] = [
  { id: "demo-user-1", external_id: "usr_northstar", display_name: "Northstar Labs", rate_plan_id: "demo-scale", rate_plan_name: "Scale", status: "active", metadata: { segment: "enterprise" }, requests_30d: 5_842, tokens_30d: 118_420_500, cost_30d: 858.55, last_seen_at: new Date(Date.now() - 8 * 60_000).toISOString(), created_at: "2026-05-08T09:15:00.000Z" },
  { id: "demo-user-2", external_id: "usr_kinetic", display_name: "Kinetic AI", rate_plan_id: "demo-growth", rate_plan_name: "Growth", status: "active", metadata: { segment: "startup" }, requests_30d: 4_291, tokens_30d: 82_930_100, cost_30d: 601.24, last_seen_at: new Date(Date.now() - 31 * 60_000).toISOString(), created_at: "2026-05-21T11:40:00.000Z" },
  { id: "demo-user-3", external_id: "usr_helio", display_name: "Helio Health", rate_plan_id: "demo-growth", rate_plan_name: "Growth", status: "active", metadata: { segment: "growth" }, requests_30d: 3_766, tokens_30d: 71_118_200, cost_30d: 515.61, last_seen_at: new Date(Date.now() - 2 * 3_600_000).toISOString(), created_at: "2026-06-03T16:20:00.000Z" },
  { id: "demo-user-4", external_id: "usr_papertrail", display_name: "Papertrail", rate_plan_id: "demo-starter", rate_plan_name: "Starter", status: "active", metadata: null, requests_30d: 2_884, tokens_30d: 48_664_000, cost_30d: 352.81, last_seen_at: new Date(Date.now() - 5 * 3_600_000).toISOString(), created_at: "2026-06-16T08:05:00.000Z" },
  { id: "demo-user-5", external_id: "usr_daybreak", display_name: "Daybreak Studio", rate_plan_id: "demo-growth", rate_plan_name: "Growth", status: "active", metadata: null, requests_30d: 2_112, tokens_30d: 39_504_800, cost_30d: 286.41, last_seen_at: new Date(Date.now() - 19 * 3_600_000).toISOString(), created_at: "2026-06-22T13:10:00.000Z" },
  { id: "demo-user-6", external_id: "usr_orbit", display_name: "Orbit Finance", rate_plan_id: "demo-scale", rate_plan_name: "Scale", status: "active", metadata: { segment: "enterprise" }, requests_30d: 1_978, tokens_30d: 36_110_400, cost_30d: 261.80, last_seen_at: new Date(Date.now() - 2 * 86_400_000).toISOString(), created_at: "2026-07-01T10:30:00.000Z" },
  { id: "demo-user-7", external_id: "usr_lumen", display_name: "Lumen Works", rate_plan_id: "demo-starter", rate_plan_name: "Starter", status: "active", metadata: null, requests_30d: 1_405, tokens_30d: 22_981_700, cost_30d: 166.62, last_seen_at: new Date(Date.now() - 4 * 86_400_000).toISOString(), created_at: "2026-07-07T15:45:00.000Z" },
  { id: "demo-user-8", external_id: "usr_ember", display_name: "Ember Support", rate_plan_id: "demo-starter", rate_plan_name: "Starter", status: "blocked", metadata: { reason: "limit_exceeded" }, requests_30d: 922, tokens_30d: 14_808_500, cost_30d: 107.36, last_seen_at: new Date(Date.now() - 7 * 86_400_000).toISOString(), created_at: "2026-07-11T12:00:00.000Z" },
];

export function demoDate(daysAgo: number): string {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() - daysAgo);
  return date.toISOString().slice(0, 10);
}

export function createDemoBreakdown(days: number): DailyBreakdown[] {
  return Array.from({ length: days }, (_, index) => {
    const age = days - index - 1;
    const requests = Math.round(470 + index * 4.2 + Math.sin(index * 0.72) * 86 + (index % 7 === 5 ? 115 : 0));
    const tokens = Math.round(requests * (18_400 + (index % 5) * 1_350));
    const cost = Number(((tokens / 1_000_000) * 7.25).toFixed(2));
    const revenue = Number((cost * 1.68 + requests * 0.002).toFixed(2));
    return {
      date: demoDate(age), requests, tokens, cost, revenue,
      total_customers: 184 + Math.floor(index * 0.9),
      active_customers: 116 + (index % 8) * 4 + Math.floor(index * 0.35),
    };
  });
}

export function createDemoBillingStats(period: "7d" | "30d" | "90d", environment: StatsEnvironment = "production"): BillingStats {
  const days = Number(period.slice(0, -1));
  const scale = environment === "test" ? 0.04 : 1;
  const daily_breakdown = createDemoBreakdown(days).map((day) => ({
    ...day,
    requests: Math.round(day.requests * scale),
    tokens: Math.round(day.tokens * scale),
    cost: Number((day.cost * scale).toFixed(2)),
    revenue: Number((day.revenue * scale).toFixed(2)),
  }));
  const total_requests = daily_breakdown.reduce((sum, day) => sum + day.requests, 0);
  const total_tokens = daily_breakdown.reduce((sum, day) => sum + day.tokens, 0);
  const provider_cost_usd = Number(daily_breakdown.reduce((sum, day) => sum + day.cost, 0).toFixed(2));
  const customer_revenue_usd = Number(daily_breakdown.reduce((sum, day) => sum + day.revenue, 0).toFixed(2));
  const margin_usd = Number((customer_revenue_usd - provider_cost_usd).toFixed(2));
  return {
    period, total_end_users: 210, active_end_users: 167, total_requests, total_tokens,
    provider_cost_usd, customer_revenue_usd, margin_usd,
    margin_percentage: Number(((margin_usd / customer_revenue_usd) * 100).toFixed(1)),
    environment,
    revenue_by_currency: {
      USD: Number((customer_revenue_usd * 0.8).toFixed(2)),
      NGN: Number((customer_revenue_usd * 0.2 * 1_500).toFixed(2)),
    },
    top_users: DEMO_USERS.slice(0, 6).map((user) => ({
      end_user_id: user.external_id,
      requests: Math.round(user.requests_30d * days / 30 * scale),
      tokens: Math.round(user.tokens_30d * days / 30 * scale),
      provider_cost_usd: Number((user.cost_30d * days / 30 * scale).toFixed(2)),
      customer_revenue_usd: Number((user.cost_30d * 1.68 * days / 30 * scale).toFixed(2)),
    })),
    daily_breakdown,
  };
}

export function createDemoEndUserStats(): EndUserStats {
  const stats = createDemoBillingStats("30d");
  return {
    total_end_users: stats.total_end_users, active_end_users: stats.active_end_users,
    total_requests: stats.total_requests, total_tokens: stats.total_tokens,
    customer_revenue_usd: stats.customer_revenue_usd, daily_breakdown: stats.daily_breakdown,
  };
}

export function createDemoDailyUsage(userId: string | null): DailyUsage[] {
  const userIndex = Math.max(0, DEMO_USERS.findIndex((user) => user.id === userId));
  return createDemoBreakdown(7).map((day, index) => ({
    date: day.date,
    requests: Math.round(day.requests * (0.09 + userIndex * 0.008) + index * 2),
    tokens: Math.round(day.tokens * (0.085 + userIndex * 0.006)),
    cost: Number((day.cost * (0.085 + userIndex * 0.006)).toFixed(2)),
  }));
}

export const DEMO_INVOICES: Invoice[] = [
  { id: "demo-invoice-1", end_user_id: "demo-user-1", end_user_external_id: "usr_northstar", end_user_name: "Northstar Labs", end_user_email: "billing@northstarlabs.example", stripe_invoice_id: null, period_start: "2026-11-01", period_end: "2026-12-01", total_requests: 5_842, total_tokens: 118_420_500, subtotal_usd: 858.55, markup_usd: 583.81, total_usd: 1_442.36, currency: "NGN", total: 2_163_540, payment_provider: "paystack", payment_url: "https://checkout.paystack.com/demo-northstar", fee_charged_usd: null, voided_at: null, status: "paid", sent_at: "2026-12-01T08:00:00.000Z", paid_at: "2026-12-01T09:12:00.000Z", created_at: "2026-12-01T08:00:00.000Z" },
  { id: "demo-invoice-2", end_user_id: "demo-user-2", end_user_external_id: "usr_kinetic", end_user_name: "Kinetic AI", end_user_email: "finance@kinetic.example", stripe_invoice_id: "in_demo_02", period_start: "2026-11-01", period_end: "2026-12-01", total_requests: 4_291, total_tokens: 82_930_100, subtotal_usd: 601.24, markup_usd: 408.84, total_usd: 1_010.08, currency: "USD", total: 1_010.08, payment_provider: "stripe", payment_url: "https://invoice.stripe.com/i/demo_kinetic", fee_charged_usd: null, voided_at: null, status: "sent", sent_at: "2026-12-01T08:00:00.000Z", paid_at: null, created_at: "2026-12-01T08:00:00.000Z" },
  { id: "demo-invoice-3", end_user_id: "demo-user-3", end_user_external_id: "usr_helio", end_user_name: "Helio Health", end_user_email: "accounts@helio.example", stripe_invoice_id: null, period_start: "2026-11-01", period_end: "2026-12-01", total_requests: 3_766, total_tokens: 71_118_200, subtotal_usd: 515.61, markup_usd: 350.61, total_usd: 866.22, currency: "USD", total: 866.22, payment_provider: null, payment_url: null, fee_charged_usd: null, voided_at: null, status: "draft", sent_at: null, paid_at: null, created_at: "2026-12-01T08:00:00.000Z" },
];

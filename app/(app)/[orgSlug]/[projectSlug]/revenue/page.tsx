"use client";

import { use, useState, useEffect, Fragment } from "react";
import Image from "next/image";
import { useSearchParams } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
    Download,
    Search,
    ChevronLeft,
    ChevronRight,
    ShieldBan,
    ShieldCheck,
    MoreHorizontal,
    Layers,
    Trash2,
    CheckCircle2,
} from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useProjectIdBySlug } from "@/lib/hooks/useQueries";
import { useReducedMotion } from "framer-motion";
import { MetricCard, type MetricCardConfig } from "@/components/dashboard/project-overview/ProjectOverviewDashboard";

// ─── Types ───────────────────────────────────────────────────────────

interface BillingConfig {
  end_user_billing_enabled: boolean;
  customer_markup_percentage: number;
  billing_cycle: "daily" | "weekly" | "monthly";
  default_rate_plan_id: string | null;
}

interface DailyBreakdown {
  date: string;
  requests: number;
  tokens: number;
  cost: number;
  revenue: number;
  total_customers: number;
  active_customers: number;
}

interface TopUser {
  end_user_id: string;
  requests: number;
  tokens: number;
  provider_cost_usd: number;
  customer_revenue_usd: number;
}

interface BillingStats {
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

type StatsEnvironment = "production" | "test";
type PlanCurrency = "USD" | "NGN";
type PricingModel = "flat" | "tiered" | "volume";

interface PricingTier {
  up_to: number | null;
  unit_amount: number;
}

interface TierFormRow {
  up_to: string;
  price_per_million: string;
}

interface PaymentAccount {
  connected: boolean;
  provider?: "paystack" | "flutterwave";
  mode?: "live" | "test";
  currency?: string;
  connected_at?: string;
}

interface EndUser {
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

interface EndUserStats {
  total_end_users: number;
  active_end_users: number;
  total_requests: number;
  total_tokens: number;
  customer_revenue_usd: number;
  daily_breakdown: DailyBreakdown[];
}

interface Pagination {
  page: number;
  per_page: number;
  total: number;
  total_pages: number;
}

interface DailyUsage {
  date: string;
  requests: number;
  tokens: number;
  cost: number;
}

interface RatePlan {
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

interface RatePlanForm {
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

interface Invoice {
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

type InvoiceStatus = "draft" | "sent" | "paid" | "void" | "overdue" | "uncollectible";
type InvoiceAction = "send" | "void" | "mark_paid" | "check";

interface GenerateInvoicesResult {
  period: { start: string; end: string };
  generated: number;
  skipped: number;
  errors: number;
  invoices: Invoice[];
  error_details?: unknown;
}

interface PageProps {
  params: Promise<{ orgSlug: string; projectSlug: string }>;
}

type Tab = "configuration" | "end_users" | "rate_plans" | "revenue";

// Demo fixtures stay entirely in the browser. They never pass through an API
// route and are only used when the page is opened with `?demo=1`.
const DEMO_BILLING_CONFIG: BillingConfig = {
  end_user_billing_enabled: true,
  customer_markup_percentage: 68,
  billing_cycle: "monthly",
  default_rate_plan_id: "demo-growth",
};

const DEMO_RATE_PLANS: RatePlan[] = [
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

const DEMO_USERS: EndUser[] = [
  { id: "demo-user-1", external_id: "usr_northstar", display_name: "Northstar Labs", rate_plan_id: "demo-scale", rate_plan_name: "Scale", status: "active", metadata: { segment: "enterprise" }, requests_30d: 5_842, tokens_30d: 118_420_500, cost_30d: 858.55, last_seen_at: new Date(Date.now() - 8 * 60_000).toISOString(), created_at: "2026-05-08T09:15:00.000Z" },
  { id: "demo-user-2", external_id: "usr_kinetic", display_name: "Kinetic AI", rate_plan_id: "demo-growth", rate_plan_name: "Growth", status: "active", metadata: { segment: "startup" }, requests_30d: 4_291, tokens_30d: 82_930_100, cost_30d: 601.24, last_seen_at: new Date(Date.now() - 31 * 60_000).toISOString(), created_at: "2026-05-21T11:40:00.000Z" },
  { id: "demo-user-3", external_id: "usr_helio", display_name: "Helio Health", rate_plan_id: "demo-growth", rate_plan_name: "Growth", status: "active", metadata: { segment: "growth" }, requests_30d: 3_766, tokens_30d: 71_118_200, cost_30d: 515.61, last_seen_at: new Date(Date.now() - 2 * 3_600_000).toISOString(), created_at: "2026-06-03T16:20:00.000Z" },
  { id: "demo-user-4", external_id: "usr_papertrail", display_name: "Papertrail", rate_plan_id: "demo-starter", rate_plan_name: "Starter", status: "active", metadata: null, requests_30d: 2_884, tokens_30d: 48_664_000, cost_30d: 352.81, last_seen_at: new Date(Date.now() - 5 * 3_600_000).toISOString(), created_at: "2026-06-16T08:05:00.000Z" },
  { id: "demo-user-5", external_id: "usr_daybreak", display_name: "Daybreak Studio", rate_plan_id: "demo-growth", rate_plan_name: "Growth", status: "active", metadata: null, requests_30d: 2_112, tokens_30d: 39_504_800, cost_30d: 286.41, last_seen_at: new Date(Date.now() - 19 * 3_600_000).toISOString(), created_at: "2026-06-22T13:10:00.000Z" },
  { id: "demo-user-6", external_id: "usr_orbit", display_name: "Orbit Finance", rate_plan_id: "demo-scale", rate_plan_name: "Scale", status: "active", metadata: { segment: "enterprise" }, requests_30d: 1_978, tokens_30d: 36_110_400, cost_30d: 261.80, last_seen_at: new Date(Date.now() - 2 * 86_400_000).toISOString(), created_at: "2026-07-01T10:30:00.000Z" },
  { id: "demo-user-7", external_id: "usr_lumen", display_name: "Lumen Works", rate_plan_id: "demo-starter", rate_plan_name: "Starter", status: "active", metadata: null, requests_30d: 1_405, tokens_30d: 22_981_700, cost_30d: 166.62, last_seen_at: new Date(Date.now() - 4 * 86_400_000).toISOString(), created_at: "2026-07-07T15:45:00.000Z" },
  { id: "demo-user-8", external_id: "usr_ember", display_name: "Ember Support", rate_plan_id: "demo-starter", rate_plan_name: "Starter", status: "blocked", metadata: { reason: "limit_exceeded" }, requests_30d: 922, tokens_30d: 14_808_500, cost_30d: 107.36, last_seen_at: new Date(Date.now() - 7 * 86_400_000).toISOString(), created_at: "2026-07-11T12:00:00.000Z" },
];

function demoDate(daysAgo: number): string {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() - daysAgo);
  return date.toISOString().slice(0, 10);
}

function createDemoBreakdown(days: number): DailyBreakdown[] {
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

function createDemoBillingStats(period: "7d" | "30d" | "90d", environment: StatsEnvironment = "production"): BillingStats {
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

function createDemoEndUserStats(): EndUserStats {
  const stats = createDemoBillingStats("30d");
  return {
    total_end_users: stats.total_end_users, active_end_users: stats.active_end_users,
    total_requests: stats.total_requests, total_tokens: stats.total_tokens,
    customer_revenue_usd: stats.customer_revenue_usd, daily_breakdown: stats.daily_breakdown,
  };
}

function createDemoDailyUsage(userId: string | null): DailyUsage[] {
  const userIndex = Math.max(0, DEMO_USERS.findIndex((user) => user.id === userId));
  return createDemoBreakdown(7).map((day, index) => ({
    date: day.date,
    requests: Math.round(day.requests * (0.09 + userIndex * 0.008) + index * 2),
    tokens: Math.round(day.tokens * (0.085 + userIndex * 0.006)),
    cost: Number((day.cost * (0.085 + userIndex * 0.006)).toFixed(2)),
  }));
}

function downloadRevenueExport(format: "csv" | "json", stats: BillingStats, period: string) {
  const content = format === "json"
    ? JSON.stringify(stats, null, 2)
    : [
        "date,requests,tokens,provider_cost_usd,customer_revenue_usd,total_customers,active_customers",
        ...stats.daily_breakdown.map((day) => [
          day.date, day.requests, day.tokens, day.cost, day.revenue,
          day.total_customers, day.active_customers,
        ].join(",")),
      ].join("\n");
  const url = URL.createObjectURL(new Blob([content], {
    type: format === "json" ? "application/json" : "text/csv;charset=utf-8",
  }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `revenue-${period}.${format}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

const DEMO_INVOICES: Invoice[] = [
  { id: "demo-invoice-1", end_user_id: "demo-user-1", end_user_external_id: "usr_northstar", end_user_name: "Northstar Labs", end_user_email: "billing@northstarlabs.example", stripe_invoice_id: null, period_start: "2026-11-01", period_end: "2026-12-01", total_requests: 5_842, total_tokens: 118_420_500, subtotal_usd: 858.55, markup_usd: 583.81, total_usd: 1_442.36, currency: "NGN", total: 2_163_540, payment_provider: "paystack", payment_url: "https://checkout.paystack.com/demo-northstar", fee_charged_usd: null, voided_at: null, status: "paid", sent_at: "2026-12-01T08:00:00.000Z", paid_at: "2026-12-01T09:12:00.000Z", created_at: "2026-12-01T08:00:00.000Z" },
  { id: "demo-invoice-2", end_user_id: "demo-user-2", end_user_external_id: "usr_kinetic", end_user_name: "Kinetic AI", end_user_email: "finance@kinetic.example", stripe_invoice_id: "in_demo_02", period_start: "2026-11-01", period_end: "2026-12-01", total_requests: 4_291, total_tokens: 82_930_100, subtotal_usd: 601.24, markup_usd: 408.84, total_usd: 1_010.08, currency: "USD", total: 1_010.08, payment_provider: "stripe", payment_url: "https://invoice.stripe.com/i/demo_kinetic", fee_charged_usd: null, voided_at: null, status: "sent", sent_at: "2026-12-01T08:00:00.000Z", paid_at: null, created_at: "2026-12-01T08:00:00.000Z" },
  { id: "demo-invoice-3", end_user_id: "demo-user-3", end_user_external_id: "usr_helio", end_user_name: "Helio Health", end_user_email: "accounts@helio.example", stripe_invoice_id: null, period_start: "2026-11-01", period_end: "2026-12-01", total_requests: 3_766, total_tokens: 71_118_200, subtotal_usd: 515.61, markup_usd: 350.61, total_usd: 866.22, currency: "USD", total: 866.22, payment_provider: null, payment_url: null, fee_charged_usd: null, voided_at: null, status: "draft", sent_at: null, paid_at: null, created_at: "2026-12-01T08:00:00.000Z" },
];

// ─── Helpers ─────────────────────────────────────────────────────────

function fmt(n: number): string {
  return (n ?? 0).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
}

function fmtNum(n: number | undefined | null): string {
  return (n ?? 0).toLocaleString("en-US");
}

function fmtPct(n: number): string {
  return `${(n ?? 0).toFixed(1)}%`;
}

function formatTokens(n: number | undefined | null): string {
  const v = n ?? 0;
  if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(1)}B`;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(v);
}

function formatCurrency(n: number | undefined | null): string {
  return `$${(n ?? 0).toFixed(2)}`;
}

function formatRelativeTime(date: string | null): string {
  if (!date) return "Never";
  const d = new Date(date);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);
  if (diffMins < 1) return "Just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays < 30) return `${diffDays}d ago`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function formatChartDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function formatRatePlanNum(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n % 1_000 === 0 ? 0 : 1)}K`;
  return n.toLocaleString();
}

/** Money in USD ($, en-US) or NGN (₦, en-NG). */
function fmtMoney(n: number | string | null | undefined, currency: string = "USD"): string {
  const value = typeof n === "string" ? parseFloat(n) : (n ?? 0);
  const isNgn = currency === "NGN";
  return new Intl.NumberFormat(isNgn ? "en-NG" : "en-US", {
    style: "currency",
    currency: isNgn ? "NGN" : "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(value) ? value : 0);
}

function formatUSD(n: number | null | undefined, currency: string = "USD"): string {
  if (n == null) return "—";
  return fmtMoney(n, currency);
}

function currencySymbol(currency: string): string {
  return currency === "NGN" ? "₦" : "$";
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

const emptyForm: RatePlanForm = {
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

const DEFAULT_TIER_ROWS: TierFormRow[] = [
  { up_to: "1000000", price_per_million: "" },
  { up_to: "", price_per_million: "" },
];

function tiersToForm(tiers: PricingTier[] | null): TierFormRow[] {
  if (!tiers?.length) return [];
  return tiers.map((tier) => ({
    up_to: tier.up_to == null ? "" : String(tier.up_to),
    price_per_million: String(Number((tier.unit_amount * 1_000_000).toPrecision(12))),
  }));
}

/** Browser-side check of a tier list; returns an error message or null. */
function validateTierRows(rows: TierFormRow[]): string | null {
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

function planToForm(plan: RatePlan): RatePlanForm {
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

function formToPayload(form: RatePlanForm) {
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

const OVERAGE_LABELS: Record<string, string> = { block: "block", alert_only: "alert" };
const OVERAGE_COLORS: Record<string, string> = {
  block: "bg-red-500/20 text-red-400",
  alert_only: "bg-amber-500/20 text-amber-400",
};

type PaymentProviderId = "stripe" | "paystack" | "flutterwave";

const PAYMENT_PROVIDERS: Array<{
  id: PaymentProviderId;
  name: string;
  description: string;
}> = [
  { id: "stripe", name: "Stripe", description: "Cards, wallets, and bank payments." },
  { id: "paystack", name: "Paystack", description: "Local payment methods for African markets." },
  { id: "flutterwave", name: "Flutterwave", description: "Regional and international payment rails." },
];

function PaymentProviderMark({ provider }: { provider: PaymentProviderId }) {
  if (provider === "stripe") {
    return (
      <svg viewBox="0 0 24 24" className="size-4.5" fill="none" aria-hidden="true">
        <path d="M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.918 3.757 7.11c0 4.46 2.72 5.592 5.514 6.759 2.828 1.18 3.28 1.584 3.28 2.544 0 .951-.747 1.49-2.142 1.49-1.852 0-4.741-.936-6.628-2.187l-.894 5.572C4.45 22.41 7.326 24 11.342 24c2.627 0 4.768-.693 6.223-1.948 1.612-1.38 2.435-3.35 2.435-5.847 0-4.544-2.785-5.673-6.024-7.055z" fill="#635BFF" />
      </svg>
    );
  }

  if (provider === "paystack") {
    return (
      <svg viewBox="0 0 24 24" className="size-5" fill="none" aria-hidden="true">
        <path d="M4 5.5h16M4 9.5h16M4 13.5h11.5M4 17.5h8" stroke="#00C3F7" strokeWidth="2.6" strokeLinecap="round" />
      </svg>
    );
  }

  return <Image src="/logos/flutterwave.svg" alt="" width={22} height={18} className="h-5 w-auto" aria-hidden="true" />;
}

// ─── Hook: resolve projectId from slugs ──────────────────────────────

const compactNum = (n: number) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);

/** One-series card config in the overview's chart-card format. */
function revenueCardConfig(card: {
  title: string;
  detail: string;
  key: string;
  color: string;
  value: string;
  format: (n: number) => string;
  axis: (n: number) => string;
}): MetricCardConfig {
  return {
    title: card.title,
    detail: card.detail,
    series: [{ key: card.key, label: card.title, color: card.color, value: card.value }],
    formatValue: card.format,
    formatAxis: card.axis,
  };
}

function useProjectId(orgSlug: string, projectSlug: string) {
  return useProjectIdBySlug(orgSlug, projectSlug);
}

// ─── Main Page ───────────────────────────────────────────────────────

export default function UsageBillingPage({ params }: PageProps) {
  const { orgSlug, projectSlug } = use(params);
  const searchParams = useSearchParams();
  const isDemo = searchParams.get("demo") === "1";
  const queryClient = useQueryClient();
  const { data: projectId, isLoading: projectLoading } = useProjectId(orgSlug, projectSlug);

  const [demoRatePlans, setDemoRatePlans] = useState<RatePlan[]>(DEMO_RATE_PLANS);
  const [demoUsers, setDemoUsers] = useState<EndUser[]>(DEMO_USERS);
  const [demoInvoices, setDemoInvoices] = useState<Invoice[]>(DEMO_INVOICES);

  const [tab, setTab] = useState<Tab>("configuration");

  // ── Configuration state ──
  const [enabled, setEnabled] = useState(false);
  const [markupPct, setMarkupPct] = useState("20");
  const [billingCycle, setBillingCycle] = useState<"daily" | "weekly" | "monthly">("monthly");
  const [ratePlan, setRatePlan] = useState("");
  const [configDirty, setConfigDirty] = useState(false);

  // ── Revenue state ──
  const [period, setPeriod] = useState<"7d" | "30d" | "90d">("30d");
  const [statsEnv, setStatsEnv] = useState<StatsEnvironment>("production");
  const reduceMotion = useReducedMotion();

  // ── Customers state ──
  const [euSearch, setEuSearch] = useState("");
  const [euSearchInput, setEuSearchInput] = useState("");
  const [euRatePlanFilter, setEuRatePlanFilter] = useState("all");
  const [euStatusFilter, setEuStatusFilter] = useState("all");
  const [euPage, setEuPage] = useState(1);
  const [expandedRow, setExpandedRow] = useState<string | null>(null);

  // ── Pricing plans state ──
  const [rpDialogOpen, setRpDialogOpen] = useState(false);
  const [rpEditingPlan, setRpEditingPlan] = useState<RatePlan | null>(null);
  const [rpForm, setRpForm] = useState<RatePlanForm>(emptyForm);
  const [rpNameManual, setRpNameManual] = useState(false);
  const [rpDeleteTarget, setRpDeleteTarget] = useState<RatePlan | null>(null);

  // ── Invoices state ──
  const [invoiceDialogOpen, setInvoiceDialogOpen] = useState(false);
  const [invoiceSend, setInvoiceSend] = useState(false);
  const [invoiceRange, setInvoiceRange] = useState<"last" | "custom">("last");
  const [invoiceStart, setInvoiceStart] = useState("");
  const [invoiceEnd, setInvoiceEnd] = useState("");
  const [voidTarget, setVoidTarget] = useState<Invoice | null>(null);

  // ── Payment account (Paystack / Flutterwave) state ──
  const [connectProvider, setConnectProvider] = useState<"paystack" | "flutterwave" | null>(null);
  const [connectSecret, setConnectSecret] = useState("");
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [demoPaymentAccount, setDemoPaymentAccount] = useState<PaymentAccount>({
    connected: true, provider: "paystack", mode: "test", currency: "NGN", connected_at: "2026-12-01T08:00:00.000Z",
  });

  // ─── Queries ───

  const { data: persistedConfig, isLoading: persistedConfigLoading } = useQuery<BillingConfig>({
    queryKey: ["endUserBillingConfig", projectId],
    queryFn: async () => {
      const res = await fetch(`/api/projects/${projectId}/end-user-billing`);
      if (!res.ok) throw new Error("Failed to fetch billing config");
      return res.json();
    },
    enabled: !!projectId && !isDemo,
    staleTime: 30 * 1000,
  });
  const config = isDemo ? DEMO_BILLING_CONFIG : persistedConfig;
  const configLoading = !isDemo && persistedConfigLoading;

  // Stripe Connect status
  const { data: persistedStripeConnect, isLoading: persistedStripeLoading } = useQuery<{
    connected: boolean;
    status?: "pending" | "active" | "restricted" | "disabled";
    charges_enabled?: boolean;
    payouts_enabled?: boolean;
    onboarding_completed?: boolean;
    stripe_account_id?: string;
  }>({
    queryKey: ["stripeConnect", orgSlug],
    queryFn: async () => {
      const res = await fetch(`/api/organizations/${orgSlug}/stripe-connect`);
      if (!res.ok) throw new Error("Failed to fetch Stripe status");
      return res.json();
    },
    enabled: tab === "configuration" && !isDemo,
    staleTime: 60 * 1000,
  });
  const stripeConnect = isDemo
    ? { connected: true, status: "active" as const, charges_enabled: true, payouts_enabled: true, onboarding_completed: true, stripe_account_id: "acct_demo" }
    : persistedStripeConnect;
  const stripeLoading = !isDemo && persistedStripeLoading;

  const { data: persistedPaymentAccount, isLoading: persistedPaymentAccountLoading } = useQuery<PaymentAccount>({
    queryKey: ["paymentAccount", projectId],
    queryFn: async () => {
      const res = await fetch(`/api/projects/${projectId}/end-user-billing/payment-account`);
      if (!res.ok) throw new Error("Failed to fetch payment account");
      return res.json();
    },
    enabled: !!projectId && tab === "configuration" && !isDemo,
    staleTime: 60 * 1000,
  });
  const paymentAccount = isDemo ? demoPaymentAccount : persistedPaymentAccount;
  const paymentAccountLoading = !isDemo && persistedPaymentAccountLoading;

  const { data: persistedRatePlansData } = useQuery({
    queryKey: ["rate-plans", projectId],
    queryFn: async () => {
      const res = await fetch(`/api/projects/${projectId}/rate-plans`);
      if (!res.ok) return [];
      return res.json();
    },
    enabled: !!projectId && !isDemo,
    staleTime: 60 * 1000,
  });

  const ratePlansData = isDemo ? demoRatePlans : persistedRatePlansData;
  const ratePlans: RatePlan[] = ratePlansData?.rate_plans ?? ratePlansData?.ratePlans ?? (Array.isArray(ratePlansData) ? ratePlansData : []);
  const ratePlansList: { id: string; name: string }[] = ratePlans;

  const { data: persistedStats, isLoading: persistedStatsLoading } = useQuery<BillingStats>({
    queryKey: ["endUserBillingStats", projectId, period, statsEnv],
    queryFn: async () => {
      const envParam = statsEnv === "test" ? "&environment=test" : "";
      const res = await fetch(`/api/projects/${projectId}/end-user-billing/stats?period=${period}${envParam}`);
      if (!res.ok) throw new Error("Failed to fetch billing stats");
      return res.json();
    },
    enabled: !!projectId && enabled && tab === "revenue" && !isDemo,
    staleTime: 30 * 1000,
  });
  const stats = isDemo ? createDemoBillingStats(period, statsEnv) : persistedStats;
  const statsLoading = !isDemo && persistedStatsLoading;

  const { data: persistedEuStats, isLoading: persistedEuStatsLoading } = useQuery<EndUserStats>({
    queryKey: ["endUserStats", projectId],
    queryFn: async () => {
      const res = await fetch(`/api/projects/${projectId}/end-user-billing/stats?period=30d`);
      if (!res.ok) throw new Error("Failed to fetch stats");
      return res.json();
    },
    enabled: !!projectId && !isDemo && (tab === "end_users" || (tab === "configuration" && enabled)),
  });
  const euStats = isDemo ? createDemoEndUserStats() : persistedEuStats;
  const euStatsLoading = !isDemo && persistedEuStatsLoading;

  const { data: persistedUsersData, isLoading: persistedUsersLoading } = useQuery({
    queryKey: ["endUsers", projectId, euSearch, euRatePlanFilter, euStatusFilter, euPage],
    queryFn: async () => {
      const p = new URLSearchParams({ page: String(euPage), per_page: "50" });
      if (euSearch) p.set("search", euSearch);
      if (euRatePlanFilter !== "all") p.set("rate_plan_id", euRatePlanFilter);
      if (euStatusFilter !== "all") p.set("status", euStatusFilter);
      const res = await fetch(`/api/projects/${projectId}/end-users?${p}`);
      if (!res.ok) throw new Error("Failed to fetch customers");
      return res.json() as Promise<{ users: EndUser[]; pagination: Pagination }>;
    },
    enabled: !!projectId && tab === "end_users" && !isDemo,
  });

  const normalizedSearch = euSearch.trim().toLowerCase();
  const filteredDemoUsers = demoUsers.filter((user) => {
    const matchesSearch = !normalizedSearch
      || user.external_id.toLowerCase().includes(normalizedSearch)
      || user.display_name?.toLowerCase().includes(normalizedSearch);
    const matchesPlan = euRatePlanFilter === "all" || user.rate_plan_id === euRatePlanFilter;
    const matchesStatus = euStatusFilter === "all" || user.status === euStatusFilter;
    return matchesSearch && matchesPlan && matchesStatus;
  });
  const usersData = isDemo ? {
    users: filteredDemoUsers,
    pagination: { page: 1, per_page: 50, total: filteredDemoUsers.length, total_pages: 1 },
  } : persistedUsersData;
  const usersLoading = !isDemo && persistedUsersLoading;

  const { data: persistedDailyUsage } = useQuery<DailyUsage[]>({
    queryKey: ["endUserDailyUsage", projectId, expandedRow],
    queryFn: async () => {
      const res = await fetch(`/api/projects/${projectId}/end-users/${expandedRow}/usage?period=7d`);
      if (!res.ok) throw new Error("Failed to fetch usage");
      return res.json();
    },
    enabled: !!projectId && !!expandedRow && tab === "end_users" && !isDemo,
  });
  const dailyUsage = isDemo && expandedRow ? createDemoDailyUsage(expandedRow) : persistedDailyUsage;

  // ─── Sync config to form ───

  useEffect(() => {
    if (config) {
      setEnabled(config.end_user_billing_enabled ?? false);
      setMarkupPct(String(config.customer_markup_percentage ?? 20));
      setBillingCycle(config.billing_cycle || "monthly");
      setRatePlan(config.default_rate_plan_id || "");
      setConfigDirty(false);
    }
  }, [config]);

  // ─── Mutations ───

  const stripeConnectMutation = useMutation({
    mutationFn: async () => {
      if (isDemo) return { stripe_account_id: "acct_demo", onboarding_url: "" };
      const returnUrl = `${window.location.origin}/${orgSlug}/${projectSlug}/revenue`;
      const res = await fetch(`/api/organizations/${orgSlug}/stripe-connect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ return_url: returnUrl, refresh_url: returnUrl }),
      });
      if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.error || "Failed to connect Stripe"); }
      return res.json() as Promise<{ stripe_account_id: string; onboarding_url: string }>;
    },
    onSuccess: (data) => {
      if (isDemo) {
        toast.success("Stripe is already connected");
        return;
      }
      window.location.href = data.onboarding_url;
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const saveMutation = useMutation({
    mutationFn: async (markup: number) => {
      if (isDemo) return DEMO_BILLING_CONFIG;
      const res = await fetch(`/api/projects/${projectId}/end-user-billing`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          end_user_billing_enabled: enabled,
          customer_markup_percentage: markup,
          billing_cycle: billingCycle,
          default_rate_plan_id: ratePlan || null,
        }),
      });
      if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.error || "Failed to save"); }
      return res.json();
    },
    onSuccess: () => {
      toast.success("Billing configuration saved");
      setConfigDirty(false);
      if (!isDemo) queryClient.invalidateQueries({ queryKey: ["endUserBillingConfig", projectId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  function handleSaveConfig() {
    const trimmed = markupPct.trim();
    const markup = Number(trimmed);
    if (trimmed === "" || !Number.isFinite(markup) || markup < 0) {
      toast.error("Enter a default markup of 0% or more.");
      return;
    }
    saveMutation.mutate(markup);
  }

  const connectPaymentMutation = useMutation({
    mutationFn: async ({ provider, secret }: { provider: "paystack" | "flutterwave"; secret: string }): Promise<PaymentAccount> => {
      if (isDemo) {
        return {
          connected: true, provider, currency: "NGN", connected_at: new Date().toISOString(),
          mode: /test/i.test(secret) ? "test" : "live",
        };
      }
      const res = await fetch(`/api/projects/${projectId}/end-user-billing/payment-account`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, secret_key: secret }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.error) throw new Error(body.error || "Failed to connect");
      return body;
    },
    onSuccess: (account) => {
      if (isDemo) setDemoPaymentAccount(account);
      else queryClient.invalidateQueries({ queryKey: ["paymentAccount", projectId] });
      setConnectProvider(null);
      setConnectSecret("");
      toast.success(`${account.provider === "flutterwave" ? "Flutterwave" : "Paystack"} connected`);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const disconnectPaymentMutation = useMutation({
    mutationFn: async () => {
      if (isDemo) return { connected: false };
      const res = await fetch(`/api/projects/${projectId}/end-user-billing/payment-account`, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.error) throw new Error(body.error || "Failed to disconnect");
      return body as PaymentAccount;
    },
    onSuccess: () => {
      if (isDemo) setDemoPaymentAccount({ connected: false });
      else queryClient.invalidateQueries({ queryKey: ["paymentAccount", projectId] });
      setDisconnectOpen(false);
      toast.success("Disconnected");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const toggleStatusMutation = useMutation({
    mutationFn: async ({ userId, newStatus }: { userId: string; newStatus: "active" | "blocked" }) => {
      if (isDemo) return { userId, newStatus };
      const res = await fetch(`/api/projects/${projectId}/end-users/${userId}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });
      if (!res.ok) throw new Error("Failed to update status");
      const result = await res.json();
      return { userId, newStatus, result };
    },
    onSuccess: ({ userId, newStatus }) => {
      if (isDemo) {
        setDemoUsers((current) => current.map((user) => user.id === userId ? { ...user, status: newStatus } : user));
      } else {
        queryClient.invalidateQueries({ queryKey: ["endUsers", projectId] });
        queryClient.invalidateQueries({ queryKey: ["endUserStats", projectId] });
      }
      toast.success("User status updated");
    },
    onError: () => toast.error("Failed to update user status"),
  });

  const assignPlanMutation = useMutation({
    mutationFn: async ({ userId, ratePlanId }: { userId: string; ratePlanId: string | null }) => {
      if (isDemo) return { userId, ratePlanId };
      const res = await fetch(`/api/projects/${projectId}/end-users/${userId}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rate_plan_id: ratePlanId }),
      });
      if (!res.ok) throw new Error("Failed to assign plan");
      const result = await res.json();
      return { userId, ratePlanId, result };
    },
    onSuccess: ({ userId, ratePlanId }) => {
      if (isDemo) {
        const selectedPlan = demoRatePlans.find((plan) => plan.id === ratePlanId);
        setDemoUsers((current) => current.map((user) => user.id === userId ? {
          ...user,
          rate_plan_id: ratePlanId,
          rate_plan_name: selectedPlan?.name ?? null,
        } : user));
      } else {
        queryClient.invalidateQueries({ queryKey: ["endUsers", projectId] });
      }
      toast.success("Rate plan updated");
    },
    onError: () => toast.error("Failed to assign plan"),
  });

  const rpCreateMutation = useMutation({
    mutationFn: async (data: ReturnType<typeof formToPayload>) => {
      if (isDemo) return { id: `demo-plan-${Date.now()}`, ...data };
      const res = await fetch(`/api/projects/${projectId}/rate-plans`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) { const err = await res.json(); throw new Error(err.error || "Failed to create"); }
      return res.json();
    },
    onSuccess: (created) => {
      if (isDemo) {
        setDemoRatePlans((current) => [...current, {
          ...created,
          end_user_count: 0,
          created_at: new Date().toISOString(),
        } as RatePlan]);
      } else {
        queryClient.invalidateQueries({ queryKey: ["rate-plans", projectId] });
      }
      closeRpDialog();
      toast.success("Rate plan created");
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const rpUpdateMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: ReturnType<typeof formToPayload> }) => {
      if (isDemo) return { id, data, result: null };
      const res = await fetch(`/api/projects/${projectId}/rate-plans/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) { const err = await res.json(); throw new Error(err.error || "Failed to update"); }
      const result = await res.json();
      return { id, data, result };
    },
    onSuccess: ({ id, data }) => {
      if (isDemo) {
        setDemoRatePlans((current) => current.map((plan) => plan.id === id ? { ...plan, ...data } : plan));
      } else {
        queryClient.invalidateQueries({ queryKey: ["rate-plans", projectId] });
      }
      closeRpDialog();
      toast.success("Rate plan updated");
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const rpDeleteMutation = useMutation({
    mutationFn: async (id: string) => {
      if (isDemo) return { id };
      const res = await fetch(`/api/projects/${projectId}/rate-plans/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to delete");
      await res.json();
      return { id };
    },
    onSuccess: ({ id }) => {
      if (isDemo) {
        setDemoRatePlans((current) => current.filter((plan) => plan.id !== id));
        setDemoUsers((current) => current.map((user) => user.rate_plan_id === id ? { ...user, rate_plan_id: null, rate_plan_name: null } : user));
      } else {
        queryClient.invalidateQueries({ queryKey: ["rate-plans", projectId] });
      }
      setRpDeleteTarget(null);
      toast.success("Rate plan deleted");
    },
    onError: () => toast.error("Failed to delete plan"),
  });

  // ─── Pricing plan dialog helpers ───

  function closeRpDialog() {
    setRpDialogOpen(false);
    setRpEditingPlan(null);
    setRpForm(emptyForm);
    setRpNameManual(false);
  }

  function openRpCreate() {
    setRpEditingPlan(null);
    setRpForm(emptyForm);
    setRpNameManual(false);
    setRpDialogOpen(true);
  }

  function openRpEdit(plan: RatePlan) {
    setRpEditingPlan(plan);
    setRpForm(planToForm(plan));
    setRpNameManual(true);
    setRpDialogOpen(true);
  }

  function handleRpNameChange(name: string) {
    setRpForm(prev => ({ ...prev, name, slug: rpNameManual ? prev.slug : slugify(name) }));
  }

  function handleRpSubmit() {
    if (rpForm.pricing_model !== "flat") {
      const tierError = validateTierRows(rpForm.pricing_tiers);
      if (tierError) { toast.error(tierError); return; }
    }
    const payload = formToPayload(rpForm);
    if (rpEditingPlan) rpUpdateMutation.mutate({ id: rpEditingPlan.id, data: payload });
    else rpCreateMutation.mutate(payload);
  }

  // ─── Invoices ───

  const { data: persistedInvoicesData, isLoading: persistedInvoicesLoading } = useQuery<{
    invoices: Invoice[];
    pagination: Pagination;
  }>({
    queryKey: ["invoices", projectId],
    queryFn: async () => {
      const res = await fetch(`/api/projects/${projectId}/end-user-billing/invoices?per_page=50`);
      if (!res.ok) throw new Error("Failed to fetch invoices");
      return res.json();
    },
    enabled: !!projectId && enabled && tab === "revenue" && !isDemo,
    staleTime: 30 * 1000,
  });
  const invoicesData = isDemo ? {
    invoices: demoInvoices,
    pagination: { page: 1, per_page: 50, total: demoInvoices.length, total_pages: 1 },
  } : persistedInvoicesData;
  const invoicesLoading = !isDemo && persistedInvoicesLoading;

  const generateInvoicesMutation = useMutation({
    mutationFn: async (params: { period_start?: string; period_end?: string; send: boolean }): Promise<GenerateInvoicesResult> => {
      if (isDemo) {
        const end = params.period_end ?? demoDate(0).slice(0, 8) + "01";
        const startDate = new Date(`${end}T00:00:00Z`);
        startDate.setUTCMonth(startDate.getUTCMonth() - 1);
        const start = params.period_start ?? startDate.toISOString().slice(0, 10);
        const now = new Date().toISOString();
        const invoice: Invoice = {
          id: `demo-invoice-${Date.now()}`,
          end_user_id: "demo-user-4",
          end_user_external_id: "usr_papertrail",
          end_user_name: "Papertrail",
          end_user_email: "billing@papertrail.example",
          stripe_invoice_id: null,
          period_start: start,
          period_end: end,
          total_requests: 2_884,
          total_tokens: 48_664_000,
          subtotal_usd: 352.81,
          markup_usd: 239.91,
          total_usd: 592.72,
          currency: "USD",
          total: 592.72,
          payment_provider: params.send ? "stripe" : null,
          payment_url: params.send ? "https://invoice.stripe.com/i/demo_papertrail" : null,
          fee_charged_usd: null,
          voided_at: null,
          status: params.send ? "sent" : "draft",
          sent_at: params.send ? now : null,
          paid_at: null,
          created_at: now,
        };
        return { period: { start, end }, generated: 1, skipped: 0, errors: 0, invoices: [invoice] };
      }
      const res = await fetch(`/api/projects/${projectId}/end-user-billing/invoices`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      });
      const body = await res.json().catch(() => ({ error: "Failed to generate invoices" }));
      if (!res.ok || body.error) throw new Error(body.error || "Failed to generate invoices");
      return body;
    },
    onSuccess: (data) => {
      if (isDemo) {
        setDemoInvoices((current) => [...data.invoices, ...current]);
      } else {
        queryClient.invalidateQueries({ queryKey: ["invoices", projectId] });
      }
      const extras = [
        data.skipped > 0 ? `${data.skipped} skipped` : "",
        data.errors > 0 ? `${data.errors} failed` : "",
      ].filter(Boolean).join(", ");
      const message = `${data.generated} ${data.generated === 1 ? "invoice" : "invoices"} for ${data.period.start} to ${data.period.end}${extras ? ` (${extras})` : ""}`;
      if (data.errors > 0) toast.error(message);
      else toast.success(message);
      setInvoiceDialogOpen(false);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  function handleGenerateInvoices() {
    if (invoiceRange === "custom") {
      if (!invoiceStart || !invoiceEnd) {
        toast.error("Pick a start date and an end date.");
        return;
      }
      if (invoiceEnd <= invoiceStart) {
        toast.error("The end date must be after the start date.");
        return;
      }
      generateInvoicesMutation.mutate({ period_start: invoiceStart, period_end: invoiceEnd, send: invoiceSend });
      return;
    }
    generateInvoicesMutation.mutate({ send: invoiceSend });
  }

  const invoiceActionMutation = useMutation({
    mutationFn: async ({ invoice, action }: { invoice: Invoice; action: InvoiceAction }): Promise<{ ok?: boolean; status?: InvoiceStatus; payment_url?: string; message?: string }> => {
      if (isDemo) {
        const now = new Date().toISOString();
        const status: InvoiceStatus = action === "send" ? "sent" : action === "void" ? "void" : action === "mark_paid" ? "paid" : invoice.status;
        setDemoInvoices((current) => current.map((row) => row.id === invoice.id ? {
          ...row,
          status,
          sent_at: action === "send" ? now : row.sent_at,
          paid_at: action === "mark_paid" ? now : row.paid_at,
          voided_at: action === "void" ? now : row.voided_at,
          payment_provider: action === "send" ? (row.currency === "NGN" ? "paystack" : "stripe") : row.payment_provider,
          payment_url: action === "send" ? `https://pay.example/demo/${row.id}` : row.payment_url,
        } : row));
        return { ok: true, status, message: action === "check" ? "Not paid yet" : undefined };
      }
      const res = await fetch(`/api/projects/${projectId}/end-user-billing/invoices/${invoice.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.error) throw new Error(body.error || "Invoice action failed");
      return body;
    },
    onSuccess: (result, { action }) => {
      if (!isDemo) queryClient.invalidateQueries({ queryKey: ["invoices", projectId] });
      const fallback = action === "send" ? "Invoice sent"
        : action === "void" ? "Invoice voided"
        : action === "mark_paid" ? "Invoice marked paid"
        : result.status === "paid" ? "Paid" : "Not paid yet";
      toast.success(result.message || fallback);
      setVoidTarget(null);
    },
    onError: (err: Error) => {
      if (!isDemo) queryClient.invalidateQueries({ queryKey: ["invoices", projectId] });
      toast.error(err.message);
    },
  });

  async function copyPaymentLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Payment link copied");
    } catch {
      toast.error("Couldn't copy the link");
    }
  }

  // ─── Customer helpers ───

  const users = usersData?.users || [];
  const pagination = usersData?.pagination;
  const euIsLoading = projectLoading || usersLoading;
  const monetizationChartData = euStats?.daily_breakdown ?? [];
  const revenueChartData = (stats?.daily_breakdown ?? []).map((entry) => {
    const margin = entry.revenue - entry.cost;
    return {
      ...entry,
      margin,
      margin_rate: entry.revenue > 0 ? (margin / entry.revenue) * 100 : 0,
    };
  });
  const ngnRevenue = stats?.revenue_by_currency?.NGN ?? null;
  const hasRevenueChartData = revenueChartData.some((entry) => entry.revenue > 0 || entry.cost > 0);
  // Chart cards share the overview's card component; it labels the x-axis
  // from a pre-formatted `date`.
  const activityCardData = monetizationChartData.map((entry) => ({ ...entry, date: formatChartDate(entry.date) }));
  const revenueCardData = revenueChartData.map((entry) => ({ ...entry, date: formatChartDate(entry.date) }));

  const handleEuSearch = () => { setEuSearch(euSearchInput); setEuPage(1); };

  const rpIsSaving = rpCreateMutation.isPending || rpUpdateMutation.isPending;

  // ─── Tab labels ───

  const tabs: { key: Tab; label: string }[] = [
    { key: "configuration", label: "Overview" },
    { key: "end_users", label: "Customers" },
    { key: "rate_plans", label: "Plans" },
    { key: "revenue", label: "Invoices" },
  ];

  // Identity (project + billing config) resolves from cache on warm sessions.
  // The static shell below renders on the first paint regardless — only the
  // data regions wait.
  const identityLoading = projectLoading || configLoading;

  if (identityLoading) {
    return (
      <main className="mx-auto w-full max-w-[1180px] px-0 pb-6 pt-0 sm:px-6 sm:pt-4 lg:px-8 lg:pt-6">
        <header className="mb-6 flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-base font-medium">Revenue</h1>
            <p className="mt-0.5 max-w-[60ch] text-xs text-muted-foreground">
              Meter AI usage, set pricing, and bill your customers.
            </p>
          </div>
          <div className="flex min-h-8 items-center gap-2">
            {tab === "configuration" && (
              <span className={cn(
                "rounded-[4px] border px-2 py-1 font-mono text-[9px] font-medium uppercase tracking-[0.08em]",
                enabled
                  ? "border-emerald-500/20 bg-emerald-500/[0.07] text-emerald-500"
                  : "border-border/40 bg-secondary/60 text-muted-foreground"
              )}>
                {enabled ? "Active" : "Not enabled"}
              </span>
            )}
          </div>
        </header>

        {/* Tabs */}
        <nav className="mb-7 flex items-center gap-6 overflow-x-auto border-b border-border/30" aria-label="Revenue sections">
          {tabs.map((t) => (
            <button
              type="button"
              key={t.key}
              onClick={() => setTab(t.key)}
              aria-current={tab === t.key ? "page" : undefined}
              className={cn(
                "relative h-10 shrink-0 text-sm font-medium transition-colors after:absolute after:inset-x-0 after:bottom-0 after:h-px after:transition-colors",
                tab === t.key
                  ? "text-foreground after:bg-foreground"
                  : "text-muted-foreground after:bg-transparent hover:text-foreground"
              )}
            >
              {t.label}
            </button>
          ))}
        </nav>

        <div className="space-y-8">
          <Skeleton className="h-[276px] rounded-xl" />
          <section aria-label="Loading payment providers">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="mt-2 h-3 w-72 max-w-full" />
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: PAYMENT_PROVIDERS.length }).map((_, index) => (
                <Skeleton key={index} className="h-[154px] rounded-xl" />
              ))}
            </div>
          </section>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-[1180px] px-0 pb-6 pt-0 sm:px-6 sm:pt-4 lg:px-8 lg:pt-6">
      <header className="mb-6 flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-base font-medium">Revenue</h1>
          <p className="mt-0.5 max-w-[60ch] text-xs text-muted-foreground">
            Meter AI usage, set pricing, and bill your customers.
          </p>
        </div>
        <div className="flex min-h-8 items-center gap-2">
          {tab === "rate_plans" && (
            <Button size="sm" className="h-7 text-xs" onClick={openRpCreate}>Create plan</Button>
          )}
          {tab === "configuration" && (
            <span className={cn(
              "rounded-[4px] border px-2 py-1 font-mono text-[9px] font-medium uppercase tracking-[0.08em]",
              enabled
                ? "border-emerald-500/20 bg-emerald-500/[0.07] text-emerald-500"
                : "border-border/40 bg-secondary/60 text-muted-foreground"
            )}>
              {enabled ? "Active" : "Not enabled"}
            </span>
          )}
        </div>
      </header>

      {/* Tabs */}
      <nav className="mb-7 flex items-center gap-6 overflow-x-auto border-b border-border/30" aria-label="Revenue sections">
        {tabs.map((t) => (
          <button
            type="button"
            key={t.key}
            onClick={() => setTab(t.key)}
            aria-current={tab === t.key ? "page" : undefined}
            className={cn(
              "relative h-10 shrink-0 text-sm font-medium transition-colors after:absolute after:inset-x-0 after:bottom-0 after:h-px after:transition-colors",
              tab === t.key
                ? "text-foreground after:bg-foreground"
                : "text-muted-foreground after:bg-transparent hover:text-foreground"
            )}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {/* ═══════════════════════ Configuration Tab ═══════════════════════ */}
      {tab === "configuration" && (
        <div className="space-y-8">
          <section aria-labelledby="monetization-activity-heading">
            <header className="mb-4 flex items-end justify-between gap-4">
              <div>
                <h2 id="monetization-activity-heading" className="text-sm font-medium tracking-[-0.015em]">Revenue activity</h2>
                <p className="mt-1 text-[10px] text-muted-foreground">A 30-day view of billable usage and customer activity.</p>
              </div>
              <span className="text-xs text-muted-foreground">
                Last 30 days
              </span>
            </header>

            <div className="grid gap-4 lg:grid-cols-2">
              {([
                { title: "AI requests", detail: "Metered requests", key: "requests", color: "#f59e0b", value: euStats ? fmtNum(euStats.total_requests) : "0", format: fmtNum, axis: compactNum },
                { title: "Tokens", detail: "Metered AI usage", key: "tokens", color: "#3b82f6", value: euStats ? formatTokens(euStats.total_tokens) : "0", format: formatTokens, axis: formatTokens },
                { title: "Active customers", detail: "Unique customers", key: "active_customers", color: "#22c55e", value: euStats ? fmtNum(euStats.active_end_users) : "0", format: fmtNum, axis: compactNum },
                { title: "Customer revenue", detail: "Gross usage revenue", key: "revenue", color: "#10b981", value: euStats ? formatCurrency(euStats.customer_revenue_usd) : "$0.00", format: formatCurrency, axis: formatCurrency },
              ] as const).map((card) => (
                <MetricCard
                  key={card.key}
                  config={revenueCardConfig(card)}
                  data={activityCardData}
                  loading={euStatsLoading}
                  hasData={activityCardData.some((point) => Number(point[card.key] ?? 0) > 0)}
                  reduceMotion={reduceMotion}
                />
              ))}
            </div>
          </section>

          <section className="overflow-hidden rounded-lg border border-border/40 bg-muted/30" aria-labelledby="usage-billing-heading">
            <header className="flex items-start justify-between gap-5 border-b border-border/40 px-5 py-5 sm:px-6">
              <div>
                <h2 id="usage-billing-heading" className="text-sm font-medium tracking-[-0.015em]">Usage billing</h2>
                <p className="mt-1 max-w-[52ch] text-[11px] leading-4 text-muted-foreground">
                  Apply pricing to every metered AI request in this project.
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <Label htmlFor="billing-enabled" className="text-[10px] text-muted-foreground">
                  {enabled ? "Enabled" : "Disabled"}
                </Label>
                <Switch
                  id="billing-enabled"
                  checked={enabled}
                  onCheckedChange={(value) => { setEnabled(value); setConfigDirty(true); }}
                />
              </div>
            </header>

            <div className="grid gap-5 px-5 py-5 sm:grid-cols-2 sm:px-6 sm:py-6 lg:grid-cols-3">
              <div className="space-y-2">
                <div>
                  <Label htmlFor="markup-pct" className="text-[11px] font-medium">Default markup</Label>
                  <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">Added to the underlying AI provider cost.</p>
                </div>
                <div className="relative">
                  <Input
                    id="markup-pct"
                    type="number"
                    min={0}
                    max={500}
                    step={1}
                    value={markupPct}
                    onChange={(event) => { setMarkupPct(event.target.value); setConfigDirty(true); }}
                    placeholder="20"
                    className="h-9 bg-background/55 pr-9 font-mono text-xs shadow-none"
                  />
                  <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center font-mono text-[10px] text-muted-foreground">%</span>
                </div>
              </div>

              <div className="space-y-2">
                <div>
                  <Label className="text-[11px] font-medium">Billing cycle</Label>
                  <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">How often customer usage closes.</p>
                </div>
                <Select value={billingCycle} onValueChange={(value: "daily" | "weekly" | "monthly") => { setBillingCycle(value); setConfigDirty(true); }}>
                  <SelectTrigger className="h-9 bg-background/55 text-xs shadow-none"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="daily" className="text-xs">Daily</SelectItem>
                    <SelectItem value="weekly" className="text-xs">Weekly</SelectItem>
                    <SelectItem value="monthly" className="text-xs">Monthly</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <div>
                  <Label className="text-[11px] font-medium">Default plan</Label>
                  <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">Applied when a customer has no plan assigned.</p>
                </div>
                <Select value={ratePlan} onValueChange={(value) => { setRatePlan(value); setConfigDirty(true); }}>
                  <SelectTrigger className="h-9 bg-background/55 text-xs shadow-none"><SelectValue placeholder="Select a plan" /></SelectTrigger>
                  <SelectContent>
                    {ratePlansList.length === 0 && (
                      <SelectItem value="none" disabled className="text-xs">No plans configured</SelectItem>
                    )}
                    {ratePlansList.map((plan) => (
                      <SelectItem key={plan.id} value={plan.id} className="text-xs">{plan.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <footer className="flex min-h-14 items-center justify-between gap-4 border-t border-border/40 px-5 py-3 sm:px-6">
              <p className={cn("text-[10px]", configDirty ? "text-amber-500" : "text-muted-foreground")}>
                {configDirty ? "Unsaved changes" : "Configuration is up to date"}
              </p>
              <Button
                size="sm"
                className="h-8 px-3 text-xs"
                disabled={!configDirty || saveMutation.isPending}
                onClick={handleSaveConfig}
              >
                {saveMutation.isPending ? "Saving…" : "Save changes"}
              </Button>
            </footer>
          </section>

          <section aria-labelledby="payment-providers-heading">
            <header className="mb-4 flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h2 id="payment-providers-heading" className="text-sm font-medium tracking-[-0.015em]">Payment providers</h2>
                <p className="mt-1 max-w-[60ch] text-[11px] leading-4 text-muted-foreground">
                  Connect the payment rails your business uses to collect revenue and receive payouts.
                </p>
                <p className="mt-1 max-w-[60ch] text-[10px] leading-4 text-muted-foreground">
                  Naira invoices go through Paystack or Flutterwave when connected; others through Stripe.
                </p>
              </div>
              <p className="font-mono text-[9px] text-muted-foreground">{PAYMENT_PROVIDERS.length} providers</p>
            </header>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {PAYMENT_PROVIDERS.map((provider) => {
                const isStripe = provider.id === "stripe";
                const stripeIsActive = isStripe && stripeConnect?.connected && stripeConnect.status === "active" && stripeConnect.charges_enabled;
                const stripeNeedsAttention = isStripe && stripeConnect?.connected && !stripeIsActive;
                const localProvider = provider.id === "stripe" ? null : provider.id;
                const localConnected = !!localProvider && !!paymentAccount?.connected && paymentAccount.provider === localProvider;
                const otherLocalConnected = !!localProvider && !!paymentAccount?.connected && paymentAccount.provider !== localProvider;
                const providerLoading = isStripe ? stripeLoading : paymentAccountLoading;

                return (
                  <article
                    key={provider.id}
                    className="flex min-h-[168px] flex-col rounded-lg border border-border/40 bg-muted/30 p-4 transition-colors hover:bg-muted/50"
                  >
                    <header className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-background/55 ring-1 ring-inset ring-black/[0.055] dark:ring-white/[0.06]">
                          <PaymentProviderMark provider={provider.id} />
                        </span>
                        <div className="min-w-0">
                          <h3 className="truncate text-xs font-medium">{provider.name}</h3>
                        </div>
                      </div>

                      {providerLoading ? (
                        <Skeleton className="h-5 w-14 rounded-md" />
                      ) : stripeIsActive || localConnected ? (
                        <span className="rounded-md bg-emerald-500/[0.08] px-1.5 py-1 font-mono text-[8px] uppercase tracking-[0.08em] text-emerald-500 ring-1 ring-inset ring-emerald-500/15">Connected</span>
                      ) : stripeNeedsAttention ? (
                        <span className="rounded-md bg-amber-500/[0.08] px-1.5 py-1 font-mono text-[8px] uppercase tracking-[0.08em] text-amber-500 ring-1 ring-inset ring-amber-500/15">Action required</span>
                      ) : null}
                    </header>

                    <p className="mt-4 text-[10px] leading-4 text-muted-foreground">{provider.description}</p>

                    <div className="mt-auto pt-4">
                      {providerLoading ? (
                        <Skeleton className="h-8 w-full rounded-md" />
                      ) : localConnected ? (
                        <div className="flex items-center gap-2">
                          <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md bg-emerald-500/[0.06] px-2.5 text-[10px] text-emerald-500 ring-1 ring-inset ring-emerald-500/15">
                            <CheckCircle2 className="size-3.5 shrink-0" />
                            <span className="truncate">
                              Connected · {paymentAccount?.mode === "test" ? "Test" : "Live"} · {paymentAccount?.currency || "NGN"}
                            </span>
                          </div>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-8 shrink-0 px-2.5 text-xs"
                            onClick={() => setDisconnectOpen(true)}
                          >
                            Disconnect
                          </Button>
                        </div>
                      ) : stripeIsActive ? (
                        <div className="flex h-8 items-center gap-2 rounded-md bg-emerald-500/[0.06] px-2.5 text-[10px] text-emerald-500 ring-1 ring-inset ring-emerald-500/15">
                          <CheckCircle2 className="size-3.5 shrink-0" />
                          <span className="truncate">Ready to collect payments</span>
                        </div>
                      ) : isStripe ? (
                        <Button
                          size="sm"
                          variant={stripeNeedsAttention ? "outline" : "default"}
                          className="h-8 w-full gap-1.5 text-xs"
                          onClick={() => stripeConnectMutation.mutate()}
                          disabled={stripeConnectMutation.isPending}
                        >
                          {stripeConnectMutation.isPending
                            ? "Opening Stripe…"
                            : stripeNeedsAttention ? "Complete setup" : "Connect"}
                        </Button>
                      ) : localProvider ? (
                        <Button
                          size="sm"
                          className="h-8 w-full text-xs"
                          disabled={otherLocalConnected}
                          title={otherLocalConnected ? "Disconnect the other provider first" : undefined}
                          onClick={() => { setConnectSecret(""); setConnectProvider(localProvider); }}
                        >
                          {otherLocalConnected ? "Only one at a time" : "Connect"}
                        </Button>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>

            <Dialog open={!!connectProvider} onOpenChange={(open) => { if (!open) { setConnectProvider(null); setConnectSecret(""); } }}>
              <DialogContent className="sm:max-w-[420px]">
                <DialogHeader>
                  <DialogTitle className="text-base font-medium">
                    Connect {connectProvider === "flutterwave" ? "Flutterwave" : "Paystack"}
                  </DialogTitle>
                  <DialogDescription className="text-[11px]">
                    Invoices for this project are paid into your {connectProvider === "flutterwave" ? "Flutterwave" : "Paystack"} account.
                  </DialogDescription>
                </DialogHeader>
                <form
                  className="space-y-1.5 py-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (connectProvider && connectSecret.trim()) {
                      connectPaymentMutation.mutate({ provider: connectProvider, secret: connectSecret.trim() });
                    }
                  }}
                >
                  <Label htmlFor="payment-secret-key" className="text-[10px]">Secret key</Label>
                  <Input
                    id="payment-secret-key"
                    type="password"
                    autoComplete="off"
                    className="h-9 font-mono text-xs"
                    value={connectSecret}
                    onChange={(event) => setConnectSecret(event.target.value)}
                  />
                  <p className="text-[10px] leading-4 text-muted-foreground">
                    {connectProvider === "flutterwave"
                      ? "Settings → API Keys. The secret key (FLWSECK-…, or FLWSECK_TEST-… to try it)."
                      : "Settings → API Keys & Webhooks. The secret key (sk_live_…, or sk_test_… to try it)."}
                  </p>
                </form>
                <DialogFooter>
                  <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => { setConnectProvider(null); setConnectSecret(""); }}>Cancel</Button>
                  <Button
                    size="sm"
                    className="h-8 text-xs"
                    disabled={!connectSecret.trim() || connectPaymentMutation.isPending}
                    onClick={() => connectProvider && connectPaymentMutation.mutate({ provider: connectProvider, secret: connectSecret.trim() })}
                  >
                    {connectPaymentMutation.isPending ? <><Spinner className="h-3 w-3 mr-1.5 animate-spin" />Connecting...</> : "Connect"}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            <AlertDialog open={disconnectOpen} onOpenChange={setDisconnectOpen}>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle className="text-base">
                    Disconnect {paymentAccount?.provider === "flutterwave" ? "Flutterwave" : "Paystack"}?
                  </AlertDialogTitle>
                  <AlertDialogDescription className="text-xs">
                    New naira invoices won&apos;t get a payment link until you connect a provider again.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel className="h-7 text-xs">Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    className="h-7 text-xs bg-red-500 hover:bg-red-600"
                    disabled={disconnectPaymentMutation.isPending}
                    onClick={(event) => { event.preventDefault(); disconnectPaymentMutation.mutate(); }}
                  >
                    {disconnectPaymentMutation.isPending ? <><Spinner className="h-3 w-3 mr-1.5 animate-spin" />Disconnecting...</> : "Disconnect"}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </section>
        </div>
      )}

      {/* ═══════════════════════ Customers Tab ═══════════════════════ */}
      {tab === "end_users" && (
        <div className="space-y-6">
          <section aria-labelledby="customer-overview-heading">
            <header className="mb-4 flex items-end justify-between gap-4">
              <div>
                <h2 id="customer-overview-heading" className="text-sm font-medium tracking-[-0.015em]">Customer overview</h2>
                <p className="mt-1 text-[10px] text-muted-foreground">Daily customer activity, usage, and revenue.</p>
              </div>
              <span className="text-xs text-muted-foreground">
                Last 30 days
              </span>
            </header>

            <div className="grid gap-4 lg:grid-cols-2">
              {([
                { title: "Total customers", detail: "All identified customers", key: "total_customers", color: "#3b82f6", value: euStats ? fmtNum(euStats.total_end_users) : "0", format: fmtNum, axis: compactNum },
                { title: "Active customers", detail: "Unique customers in this period", key: "active_customers", color: "#22c55e", value: euStats ? fmtNum(euStats.active_end_users) : "0", format: fmtNum, axis: compactNum },
                { title: "Tokens", detail: "Metered AI usage", key: "tokens", color: "#8b5cf6", value: euStats ? formatTokens(euStats.total_tokens) : "0", format: formatTokens, axis: formatTokens },
                { title: "Revenue", detail: "Gross customer revenue", key: "revenue", color: "#10b981", value: euStats ? formatCurrency(euStats.customer_revenue_usd) : "$0.00", format: formatCurrency, axis: formatCurrency },
              ] as const).map((card) => (
                <MetricCard
                  key={card.key}
                  config={revenueCardConfig(card)}
                  data={activityCardData}
                  loading={euStatsLoading}
                  hasData={activityCardData.some((point) => Number(point[card.key] ?? 0) > 0)}
                  reduceMotion={reduceMotion}
                />
              ))}
            </div>
          </section>

          <section className="overflow-hidden rounded-lg border border-border/40 bg-muted/30" aria-labelledby="customer-directory-heading">
            <header className="flex flex-col gap-4 border-b border-border/40 px-4 py-4 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <h2 id="customer-directory-heading" className="text-sm font-medium tracking-[-0.015em]">Customer directory</h2>
                <p className="mt-1 text-[10px] text-muted-foreground">Usage, pricing, and access for every identified customer.</p>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <form
                  className="flex h-8 min-w-0 items-center rounded-md border border-border/40 bg-background/55 pl-2.5 focus-within:border-foreground/20 sm:w-56"
                  onSubmit={(event) => { event.preventDefault(); handleEuSearch(); }}
                >
                  <input
                    value={euSearchInput}
                    onChange={(event) => setEuSearchInput(event.target.value)}
                    placeholder="Search customers"
                    className="min-w-0 flex-1 bg-transparent text-[10px] outline-none placeholder:text-muted-foreground/65"
                    aria-label="Search customers"
                  />
                  <button type="submit" className="flex size-8 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:text-foreground" aria-label="Submit customer search">
                    <Search className="size-3.5" />
                  </button>
                </form>

                {ratePlansList.length > 0 && (
                  <Select value={euRatePlanFilter} onValueChange={(value) => { setEuRatePlanFilter(value); setEuPage(1); }}>
                    <SelectTrigger className="h-8 w-full bg-background/55 text-[10px] shadow-none sm:w-32"><SelectValue placeholder="All plans" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all" className="text-xs">All plans</SelectItem>
                      {ratePlansList.map((plan) => (
                        <SelectItem key={plan.id} value={plan.id} className="text-xs">{plan.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}

                <Select value={euStatusFilter} onValueChange={(value) => { setEuStatusFilter(value); setEuPage(1); }}>
                  <SelectTrigger className="h-8 w-full bg-background/55 text-[10px] shadow-none sm:w-28"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all" className="text-xs">All status</SelectItem>
                    <SelectItem value="active" className="text-xs">Active</SelectItem>
                    <SelectItem value="blocked" className="text-xs">Blocked</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </header>

            <div className="overflow-x-auto">
              <Table>
              <TableHeader className="bg-background/20">
                <TableRow className="border-border/40 hover:bg-transparent">
                  <TableHead className="h-8 w-[140px] text-[10px] font-medium uppercase tracking-wider text-muted-foreground">External ID</TableHead>
                  <TableHead className="h-8 w-[130px] text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Name</TableHead>
                  <TableHead className="h-8 w-[90px] text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Plan</TableHead>
                  <TableHead className="h-8 w-[80px] text-right text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Requests</TableHead>
                  <TableHead className="h-8 w-[80px] text-right text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Tokens</TableHead>
                  <TableHead className="h-8 w-[70px] text-right text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Cost</TableHead>
                  <TableHead className="h-8 w-[80px] text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Last seen</TableHead>
                  <TableHead className="h-8 w-[70px] text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Status</TableHead>
                  <TableHead className="h-9 w-[36px]"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {euIsLoading ? (
                  Array.from({ length: 8 }).map((_, i) => (
                    <TableRow key={i} className="border-border/40">
                      <TableCell><Skeleton className="h-3 w-24" /></TableCell>
                      <TableCell><Skeleton className="h-3 w-20" /></TableCell>
                      <TableCell><Skeleton className="h-5 w-14 rounded-md" /></TableCell>
                      <TableCell><Skeleton className="ml-auto h-3 w-8" /></TableCell>
                      <TableCell><Skeleton className="ml-auto h-3 w-10" /></TableCell>
                      <TableCell><Skeleton className="ml-auto h-3 w-10" /></TableCell>
                      <TableCell><Skeleton className="h-3 w-12" /></TableCell>
                      <TableCell><Skeleton className="h-5 w-12 rounded-md" /></TableCell>
                      <TableCell><Skeleton className="size-6 rounded-md" /></TableCell>
                    </TableRow>
                  ))
                ) : users.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={9} className="h-56 p-6 text-center">
                      <div className="mx-auto max-w-sm">
                        <p className="text-xs font-medium">{euSearch || euRatePlanFilter !== "all" || euStatusFilter !== "all" ? "No matching customers" : "No customers yet"}</p>
                        <p className="mt-2 text-[10px] leading-5 text-muted-foreground">
                          {euSearch || euRatePlanFilter !== "all" || euStatusFilter !== "all"
                            ? "Try changing your search or filters."
                            : <>Pass a stable customer identifier in the <code className="rounded bg-background/60 px-1 py-0.5 font-mono text-[9px] text-foreground">user</code> field of an AI request. Cencori will begin metering automatically.</>}
                        </p>
                      </div>
                    </TableCell>
                  </TableRow>
                ) : (
                  users.map((user) => (
                    <Fragment key={user.id}>
                      <TableRow className="cursor-pointer hover:bg-muted/50" onClick={() => setExpandedRow(expandedRow === user.id ? null : user.id)}>
                        <TableCell className="text-xs font-mono truncate max-w-[140px]">{user.external_id}</TableCell>
                        <TableCell className="text-xs truncate max-w-[130px]">
                          {user.display_name || <span className="text-muted-foreground">--</span>}
                        </TableCell>
                        <TableCell>
                          {user.rate_plan_name ? (
                            <Badge variant="secondary" className="h-5 text-[10px] font-medium bg-blue-500/10 text-blue-500">{user.rate_plan_name}</Badge>
                          ) : (
                            <span className="text-[11px] text-muted-foreground">None</span>
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-right tabular-nums">{fmtNum(user.requests_30d)}</TableCell>
                        <TableCell className="text-xs text-right tabular-nums">{formatTokens(user.tokens_30d)}</TableCell>
                        <TableCell className="text-xs text-right tabular-nums">{formatCurrency(user.cost_30d)}</TableCell>
                        <TableCell className="text-[11px] text-muted-foreground">{formatRelativeTime(user.last_seen_at)}</TableCell>
                        <TableCell>
                          <Badge variant="secondary" className={`h-5 text-[10px] font-medium ${user.status === "active" ? "bg-emerald-500/10 text-emerald-500" : "bg-red-500/10 text-red-500"}`}>
                            {user.status}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                              <Button variant="ghost" size="icon" className="h-7 w-7"><MoreHorizontal className="h-3.5 w-3.5" /></Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              {user.status === "active" ? (
                                <DropdownMenuItem className="text-xs text-red-500" onClick={(e) => { e.stopPropagation(); toggleStatusMutation.mutate({ userId: user.id, newStatus: "blocked" }); }}>
                                  <ShieldBan className="h-3.5 w-3.5 mr-2" /> Block user
                                </DropdownMenuItem>
                              ) : (
                                <DropdownMenuItem className="text-xs text-emerald-500" onClick={(e) => { e.stopPropagation(); toggleStatusMutation.mutate({ userId: user.id, newStatus: "active" }); }}>
                                  <ShieldCheck className="h-3.5 w-3.5 mr-2" /> Unblock user
                                </DropdownMenuItem>
                              )}
                              {ratePlansList.length > 0 && (
                                <>
                                  <DropdownMenuItem className="text-xs" onClick={(e) => { e.stopPropagation(); assignPlanMutation.mutate({ userId: user.id, ratePlanId: null }); }}>
                                    Remove plan
                                  </DropdownMenuItem>
                                  {ratePlansList.map((plan) => (
                                    <DropdownMenuItem key={plan.id} className="text-xs" onClick={(e) => { e.stopPropagation(); assignPlanMutation.mutate({ userId: user.id, ratePlanId: plan.id }); }}>
                                      Assign: {plan.name}
                                    </DropdownMenuItem>
                                  ))}
                                </>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </TableCell>
                      </TableRow>

                      {expandedRow === user.id && (
                        <TableRow key={`${user.id}-detail`}>
                          <TableCell colSpan={9} className="bg-muted/20 p-0">
                            <div className="px-5 py-4 space-y-4">
                              <div className="flex items-center gap-2">
                                <span className="text-[11px] font-medium">Quick actions:</span>
                                {user.status === "active" ? (
                                  <Button variant="outline" className="h-7 text-xs text-red-500 border-red-500/20"
                                    onClick={() => toggleStatusMutation.mutate({ userId: user.id, newStatus: "blocked" })}>
                                    <ShieldBan className="h-3 w-3 mr-1" /> Block
                                  </Button>
                                ) : (
                                  <Button variant="outline" className="h-7 text-xs text-emerald-500 border-emerald-500/20"
                                    onClick={() => toggleStatusMutation.mutate({ userId: user.id, newStatus: "active" })}>
                                    <ShieldCheck className="h-3 w-3 mr-1" /> Unblock
                                  </Button>
                                )}
                                {ratePlansList.length > 0 && (
                                  <Select value={user.rate_plan_id || "none"}
                                    onValueChange={(v) => assignPlanMutation.mutate({ userId: user.id, ratePlanId: v === "none" ? null : v })}>
                                    <SelectTrigger className="w-[130px] h-7 text-xs"><SelectValue placeholder="Assign plan" /></SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value="none" className="text-xs">No plan</SelectItem>
                                      {ratePlansList.map((plan) => (
                                        <SelectItem key={plan.id} value={plan.id} className="text-xs">{plan.name}</SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                )}
                              </div>
                              <div>
                                <span className="text-[11px] text-muted-foreground">Daily usage (last 7 days)</span>
                                {dailyUsage ? (
                                  <div className="mt-1.5 rounded-lg border border-border/40 overflow-hidden">
                                    <Table>
                                      <TableHeader>
                                        <TableRow>
                                          <TableHead className="text-[10px] h-7">Date</TableHead>
                                          <TableHead className="text-[10px] h-7 text-right">Requests</TableHead>
                                          <TableHead className="text-[10px] h-7 text-right">Tokens</TableHead>
                                          <TableHead className="text-[10px] h-7 text-right">Cost</TableHead>
                                        </TableRow>
                                      </TableHeader>
                                      <TableBody>
                                        {dailyUsage.map((day) => (
                                          <TableRow key={day.date}>
                                            <TableCell className="text-[11px] font-mono py-1.5">{day.date}</TableCell>
                                            <TableCell className="text-[11px] text-right tabular-nums py-1.5">{fmtNum(day.requests)}</TableCell>
                                            <TableCell className="text-[11px] text-right tabular-nums py-1.5">{formatTokens(day.tokens)}</TableCell>
                                            <TableCell className="text-[11px] text-right tabular-nums py-1.5">{formatCurrency(day.cost)}</TableCell>
                                          </TableRow>
                                        ))}
                                      </TableBody>
                                    </Table>
                                  </div>
                                ) : (
                                  <div className="mt-1.5 h-16 bg-secondary animate-pulse rounded-lg" />
                                )}
                              </div>
                              {user.metadata && Object.keys(user.metadata).length > 0 && (
                                <div>
                                  <span className="text-[11px] text-muted-foreground">Metadata</span>
                                  <pre className="mt-1.5 text-[11px] font-mono bg-background border border-border/40 rounded-lg p-3 overflow-x-auto max-h-[200px]">
                                    {JSON.stringify(user.metadata, null, 2)}
                                  </pre>
                                </div>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  ))
                )}
              </TableBody>
            </Table>
          </div>

            <footer className="flex min-h-12 items-center justify-between gap-3 border-t border-border/40 px-4 py-2">
              {euIsLoading ? (
                <Skeleton className="h-3 w-20" />
              ) : (
                <p className="text-[10px] tabular-nums text-muted-foreground">
                  {pagination ? `${fmtNum(pagination.total)} ${pagination.total === 1 ? "customer" : "customers"}` : "0 customers"}
                </p>
              )}

              {pagination && pagination.total_pages > 1 && (
                <div className="flex items-center gap-1">
                  <Button variant="ghost" size="icon" className="size-7" disabled={euPage <= 1} onClick={() => setEuPage(euPage - 1)} aria-label="Previous customers">
                    <ChevronLeft className="size-3.5" />
                  </Button>
                  <span className="min-w-16 text-center text-[9px] tabular-nums text-muted-foreground">{euPage} / {pagination.total_pages}</span>
                  <Button variant="ghost" size="icon" className="size-7" disabled={euPage >= pagination.total_pages} onClick={() => setEuPage(euPage + 1)} aria-label="Next customers">
                    <ChevronRight className="size-3.5" />
                  </Button>
                </div>
              )}
            </footer>
          </section>
        </div>
      )}

      {/* ═══════════════════════ Pricing Tab ═══════════════════════ */}
      {tab === "rate_plans" && (
        <>
          <section aria-label="Plans">
          {Array.isArray(ratePlans) && ratePlans.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-border/40 bg-muted/30 px-6 py-16 text-center">
              <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-md bg-secondary">
                <Layers className="h-5 w-5 text-muted-foreground" />
              </div>
              <p className="mb-1 text-sm font-medium">No plans yet</p>
              <p className="max-w-[44ch] text-xs text-muted-foreground">
                A plan sets what a customer can use, what they pay, and what happens at their limits.
              </p>
            </div>
          ) : (
            <div className="bg-card border border-border/40 rounded-md overflow-hidden">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent border-b border-border/40">
                      <TableHead className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider h-8 px-3">Name</TableHead>
                      <TableHead className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider h-8">Pricing</TableHead>
                      <TableHead className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider h-8">Tokens</TableHead>
                      <TableHead className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider h-8">Requests</TableHead>
                      <TableHead className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider h-8">Spend</TableHead>
                      <TableHead className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider h-8">Models</TableHead>
                      <TableHead className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider h-8 text-right">Customers</TableHead>
                      <TableHead className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider h-8 w-[70px]">Limit</TableHead>
                      <TableHead className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider h-8 w-[40px] pr-3"><span className="sr-only">Delete</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(Array.isArray(ratePlans) ? ratePlans : []).map((plan) => (
                      <TableRow
                        key={plan.id}
                        className="group cursor-pointer hover:bg-muted/50 border-b border-border/40 last:border-b-0 transition-colors"
                        onClick={() => openRpEdit(plan)}
                      >
                        <TableCell className="py-2 px-3 text-xs whitespace-nowrap">
                          {plan.name}
                          {plan.is_default && <span className="ml-2 text-muted-foreground">default</span>}
                        </TableCell>
                        <TableCell className="py-2 font-mono text-xs text-muted-foreground">
                          {plan.pricing_model === "tiered" ? "Tiered"
                            : plan.pricing_model === "volume" ? "Volume"
                            : plan.markup_percentage == null ? `Default (${config?.customer_markup_percentage ?? 0}%)`
                            : `${plan.markup_percentage}%`}
                        </TableCell>
                        <TableCell className="py-2 font-mono text-xs text-muted-foreground">{plan.daily_token_limit ? `${formatRatePlanNum(plan.daily_token_limit)}/day` : plan.monthly_token_limit ? `${formatRatePlanNum(plan.monthly_token_limit)}/mo` : "—"}</TableCell>
                        <TableCell className="py-2 font-mono text-xs text-muted-foreground">{plan.daily_request_limit ? `${formatRatePlanNum(plan.daily_request_limit)}/day` : plan.monthly_request_limit ? `${formatRatePlanNum(plan.monthly_request_limit)}/mo` : "—"}</TableCell>
                        <TableCell className="py-2 font-mono text-xs text-muted-foreground">{plan.daily_cost_limit_usd ? `${formatUSD(plan.daily_cost_limit_usd, plan.currency)}/day` : plan.monthly_cost_limit_usd ? `${formatUSD(plan.monthly_cost_limit_usd, plan.currency)}/mo` : "—"}</TableCell>
                        <TableCell className="py-2 font-mono text-xs text-muted-foreground" title={plan.allowed_models?.join(", ") || undefined}>{plan.allowed_models?.length ? plan.allowed_models.length : "All"}</TableCell>
                        <TableCell className="py-2 font-mono text-xs text-muted-foreground text-right">{(plan.end_user_count ?? 0).toLocaleString()}</TableCell>
                        <TableCell className="py-2">
                          <span className={cn("inline-flex items-center justify-center px-2 py-0.5 rounded text-xs font-mono font-medium", OVERAGE_COLORS[plan.overage_action] || "bg-secondary text-secondary-foreground")}>
                            {OVERAGE_LABELS[plan.overage_action] || plan.overage_action}
                          </span>
                        </TableCell>
                        <TableCell className="py-2 pr-3">
                          <button
                            type="button"
                            onClick={(event) => { event.stopPropagation(); setRpDeleteTarget(plan); }}
                            aria-label={`Delete ${plan.name}`}
                            className="flex size-6 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:text-red-500 focus-visible:opacity-100 group-hover:opacity-100"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          )}
          </section>

          {/* Create / Edit Dialog */}
          <Dialog open={rpDialogOpen} onOpenChange={(open) => { if (!open) closeRpDialog(); else setRpDialogOpen(true); }}>
            <DialogContent className="max-h-[88vh] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden border-black/[0.08] p-0 dark:border-white/[0.08] sm:max-w-[720px]">
              <DialogHeader className="border-b border-border/35 px-6 py-5 pr-12">
                <DialogTitle className="text-base font-medium tracking-[-0.02em]">{rpEditingPlan ? "Edit plan" : "Create plan"}</DialogTitle>
                <DialogDescription className="mt-1 text-[11px]">
                  {rpEditingPlan ? "Update how this plan meters usage, charges customers, and handles limits." : "Set customer access, usage limits, and pricing in one plan."}
                </DialogDescription>
              </DialogHeader>

              <div className="min-h-0 overflow-y-auto">
                <section className="space-y-4 border-b border-border/35 px-6 py-5">
                  <header>
                    <h3 className="text-xs font-medium">Plan details</h3>
                    <p className="mt-1 text-[10px] leading-4 text-muted-foreground">Name the plan and choose its billing currency.</p>
                  </header>
                  <div className="rounded-lg bg-muted/30 p-4 ring-1 ring-inset ring-border/30">
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="plan-name" className="text-[10px]">Name</Label>
                        <Input id="plan-name" placeholder="Starter" className="h-9 text-xs" value={rpForm.name} onChange={(e) => handleRpNameChange(e.target.value)} />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="plan-slug" className="text-[10px]">Slug</Label>
                        <Input id="plan-slug" placeholder="starter" className="h-9 font-mono text-xs" value={rpForm.slug} onChange={(e) => { setRpNameManual(true); setRpForm(prev => ({ ...prev, slug: e.target.value })); }} />
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-[10px]">Currency</Label>
                        <Select value={rpForm.currency} onValueChange={(v) => setRpForm(prev => ({ ...prev, currency: v as PlanCurrency }))}>
                          <SelectTrigger className="h-9 text-xs"><SelectValue placeholder="Select currency" /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="USD" className="text-xs">USD ($)</SelectItem>
                            <SelectItem value="NGN" className="text-xs">NGN (₦)</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div className="mt-4 flex items-center justify-between border-t border-border/30 pt-4">
                      <div>
                        <Label className="text-[10px]">Default plan</Label>
                        <p className="mt-0.5 text-[9px] text-muted-foreground">Assign this plan to newly identified customers.</p>
                      </div>
                      <Switch checked={rpForm.is_default} onCheckedChange={(checked) => setRpForm(prev => ({ ...prev, is_default: checked }))} />
                    </div>
                  </div>
                </section>

                <section className="space-y-4 border-b border-border/35 px-6 py-5">
                  <header>
                    <h3 className="text-xs font-medium">Usage limits</h3>
                    <p className="mt-1 text-[10px] leading-4 text-muted-foreground">Leave a field empty when that limit should not apply.</p>
                  </header>
                  <div className="space-y-4 rounded-lg bg-muted/30 p-4 ring-1 ring-inset ring-border/30">
                    <fieldset>
                      <legend className="mb-2 text-[10px] font-medium">Tokens</legend>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5"><Label htmlFor="daily-tokens" className="text-[9px] text-muted-foreground">Per day</Label><Input id="daily-tokens" type="number" placeholder="100000" className="h-9 text-xs" value={rpForm.daily_token_limit} onChange={(e) => setRpForm(prev => ({ ...prev, daily_token_limit: e.target.value }))} /></div>
                        <div className="space-y-1.5"><Label htmlFor="monthly-tokens" className="text-[9px] text-muted-foreground">Per month</Label><Input id="monthly-tokens" type="number" placeholder="1000000" className="h-9 text-xs" value={rpForm.monthly_token_limit} onChange={(e) => setRpForm(prev => ({ ...prev, monthly_token_limit: e.target.value }))} /></div>
                      </div>
                    </fieldset>
                    <fieldset className="border-t border-border/30 pt-4">
                      <legend className="mb-2 text-[10px] font-medium">Requests</legend>
                      <div className="grid gap-3 sm:grid-cols-3">
                        <div className="space-y-1.5"><Label htmlFor="daily-requests" className="text-[9px] text-muted-foreground">Per day</Label><Input id="daily-requests" type="number" placeholder="1000" className="h-9 text-xs" value={rpForm.daily_request_limit} onChange={(e) => setRpForm(prev => ({ ...prev, daily_request_limit: e.target.value }))} /></div>
                        <div className="space-y-1.5"><Label htmlFor="monthly-requests" className="text-[9px] text-muted-foreground">Per month</Label><Input id="monthly-requests" type="number" placeholder="10000" className="h-9 text-xs" value={rpForm.monthly_request_limit} onChange={(e) => setRpForm(prev => ({ ...prev, monthly_request_limit: e.target.value }))} /></div>
                        <div className="space-y-1.5"><Label htmlFor="rpm" className="text-[9px] text-muted-foreground">Per minute</Label><Input id="rpm" type="number" placeholder="60" className="h-9 text-xs" value={rpForm.requests_per_minute} onChange={(e) => setRpForm(prev => ({ ...prev, requests_per_minute: e.target.value }))} /></div>
                      </div>
                    </fieldset>
                    <fieldset className="border-t border-border/30 pt-4">
                      <legend className="mb-2 text-[10px] font-medium">Spend limit · {currencySymbol(rpForm.currency)}</legend>
                      <p className="-mt-1 mb-2 text-[9px] text-muted-foreground">What the customer is charged, in the plan&apos;s currency.</p>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5"><Label htmlFor="daily-cost" className="text-[9px] text-muted-foreground">Per day</Label><Input id="daily-cost" type="number" step="0.01" placeholder="5.00" className="h-9 text-xs" value={rpForm.daily_cost_limit_usd} onChange={(e) => setRpForm(prev => ({ ...prev, daily_cost_limit_usd: e.target.value }))} /></div>
                        <div className="space-y-1.5"><Label htmlFor="monthly-cost" className="text-[9px] text-muted-foreground">Per month</Label><Input id="monthly-cost" type="number" step="0.01" placeholder="50.00" className="h-9 text-xs" value={rpForm.monthly_cost_limit_usd} onChange={(e) => setRpForm(prev => ({ ...prev, monthly_cost_limit_usd: e.target.value }))} /></div>
                      </div>
                    </fieldset>
                  </div>
                </section>

                <section className="space-y-4 border-b border-border/35 px-6 py-5">
                  <header>
                    <h3 className="text-xs font-medium">Customer pricing</h3>
                    <p className="mt-1 text-[10px] leading-4 text-muted-foreground">Set how usage turns into customer revenue.</p>
                  </header>
                  <div className="space-y-4 rounded-lg bg-muted/30 p-4 ring-1 ring-inset ring-border/30">
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="space-y-1.5">
                        <Label className="text-[9px] text-muted-foreground">Pricing</Label>
                        <Select
                          value={rpForm.pricing_model}
                          onValueChange={(v) => setRpForm(prev => ({
                            ...prev,
                            pricing_model: v as PricingModel,
                            pricing_tiers: v !== "flat" && prev.pricing_tiers.length === 0 ? DEFAULT_TIER_ROWS : prev.pricing_tiers,
                          }))}
                        >
                          <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="flat" className="text-xs">Flat (markup on cost)</SelectItem>
                            <SelectItem value="tiered" className="text-xs">Tiered</SelectItem>
                            <SelectItem value="volume" className="text-xs">Volume</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      {rpForm.pricing_model === "flat" && (
                        <div className="space-y-1.5"><Label htmlFor="rp-markup-pct" className="text-[9px] text-muted-foreground">Markup on cost (%)</Label><Input id="rp-markup-pct" type="number" min={0} step="0.1" placeholder={`Project default (${config?.customer_markup_percentage ?? 0}%)`} className="h-9 text-xs" value={rpForm.markup_percentage} onChange={(e) => setRpForm(prev => ({ ...prev, markup_percentage: e.target.value }))} /></div>
                      )}
                      <div className="space-y-1.5"><Label htmlFor="flat-rate" className="text-[9px] text-muted-foreground">Flat fee per request · {currencySymbol(rpForm.currency)}</Label><Input id="flat-rate" type="number" step="0.001" placeholder="0.002" className="h-9 text-xs" value={rpForm.flat_rate_per_request} onChange={(e) => setRpForm(prev => ({ ...prev, flat_rate_per_request: e.target.value }))} /></div>
                    </div>

                    {rpForm.pricing_model !== "flat" && (
                      <div className="border-t border-border/30 pt-4">
                        <p className="mb-2 text-[9px] leading-4 text-muted-foreground">
                          {rpForm.pricing_model === "tiered"
                            ? "Each tier's tokens are charged at that tier's price. Counts are month-to-date tokens."
                            : "All of the month's tokens are charged at the price of the tier the total falls in."}
                          {" "}Replaces markup for model tokens; the flat fee per request still applies.
                        </p>
                        <div className="space-y-2">
                          {rpForm.pricing_tiers.map((row, index) => {
                            const isLast = index === rpForm.pricing_tiers.length - 1;
                            const updateRow = (patch: Partial<TierFormRow>) => setRpForm(prev => ({
                              ...prev,
                              pricing_tiers: prev.pricing_tiers.map((r, i) => i === index ? { ...r, ...patch } : r),
                            }));
                            return (
                              <div key={index} className="grid grid-cols-[1fr_1fr_28px] items-end gap-2">
                                <div className="space-y-1">
                                  {index === 0 && <Label className="text-[9px] text-muted-foreground">Up to (tokens)</Label>}
                                  {isLast ? (
                                    <div className="flex h-9 items-center px-1 text-xs text-muted-foreground">and above</div>
                                  ) : (
                                    <Input type="number" min={1} step={1} placeholder="1000000" aria-label={`Tier ${index + 1} up to`} className="h-9 text-xs" value={row.up_to} onChange={(e) => updateRow({ up_to: e.target.value })} />
                                  )}
                                </div>
                                <div className="space-y-1">
                                  {index === 0 && <Label className="text-[9px] text-muted-foreground">Price per 1M tokens · {currencySymbol(rpForm.currency)}</Label>}
                                  <Input type="number" min={0} step="0.01" placeholder="2.00" aria-label={`Tier ${index + 1} price per 1M tokens`} className="h-9 text-xs" value={row.price_per_million} onChange={(e) => updateRow({ price_per_million: e.target.value })} />
                                </div>
                                <button
                                  type="button"
                                  aria-label={`Remove tier ${index + 1}`}
                                  disabled={rpForm.pricing_tiers.length <= 1}
                                  onClick={() => setRpForm(prev => ({ ...prev, pricing_tiers: prev.pricing_tiers.filter((_, i) => i !== index) }))}
                                  className="flex size-7 items-center justify-center rounded text-muted-foreground hover:text-red-500 disabled:opacity-30 disabled:hover:text-muted-foreground"
                                >
                                  <Trash2 className="size-3.5" />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="mt-3 h-7 text-xs"
                          onClick={() => setRpForm(prev => {
                            const rows = [...prev.pricing_tiers];
                            // The new row goes before the open-ended last row.
                            rows.splice(Math.max(rows.length - 1, 0), 0, { up_to: "", price_per_million: "" });
                            return { ...prev, pricing_tiers: rows };
                          })}
                        >
                          Add tier
                        </Button>
                      </div>
                    )}

                    <p className="border-t border-border/30 pt-3 text-[9px] text-muted-foreground">
                      Cencori&apos;s fee: 1% of each paid invoice, from January 1, 2027.
                    </p>
                  </div>
                </section>

                <section className="space-y-4 px-6 py-5">
                  <header>
                    <h3 className="text-xs font-medium">Access and limits</h3>
                    <p className="mt-1 text-[10px] leading-4 text-muted-foreground">Control model access and the response to exceeded limits.</p>
                  </header>
                  <div className="grid gap-4 rounded-lg bg-muted/30 p-4 ring-1 ring-inset ring-border/30 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="allowed-models" className="text-[10px]">Allowed models</Label>
                      <Input id="allowed-models" placeholder="gpt-4o, claude-sonnet-4" className="h-9 font-mono text-xs" value={rpForm.allowed_models} onChange={(e) => setRpForm(prev => ({ ...prev, allowed_models: e.target.value }))} />
                      <p className="text-[9px] text-muted-foreground">Comma-separated. Empty allows every model.</p>
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-[10px]">When a limit is reached</Label>
                      <Select value={rpForm.overage_action} onValueChange={(v) => setRpForm(prev => ({ ...prev, overage_action: v as RatePlanForm["overage_action"] }))}>
                        <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="block" className="text-xs">Block further requests</SelectItem>
                          <SelectItem value="alert_only" className="text-xs">Continue and send an alert</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </section>
              </div>

              <DialogFooter className="border-t border-border/35 bg-background px-6 py-4">
                <Button variant="outline" size="sm" className="h-8 text-xs" onClick={closeRpDialog}>Cancel</Button>
                <Button size="sm" className="h-8 text-xs" onClick={handleRpSubmit} disabled={rpIsSaving || !rpForm.name.trim() || !rpForm.slug.trim()}>
                  {rpIsSaving ? (
                    <><Spinner className="h-3 w-3 mr-1.5 animate-spin" />{rpEditingPlan ? "Saving..." : "Creating..."}</>
                  ) : (
                    rpEditingPlan ? "Save changes" : "Create plan"
                  )}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          {/* Delete Confirmation */}
          <AlertDialog open={!!rpDeleteTarget} onOpenChange={(open) => { if (!open) setRpDeleteTarget(null); }}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle className="text-base">Delete plan</AlertDialogTitle>
                <AlertDialogDescription className="text-xs">
                  Are you sure you want to delete <span className="font-medium text-foreground">{rpDeleteTarget?.name}</span>?
                  {(rpDeleteTarget?.end_user_count ?? 0) > 0 && (
                    <span className="block mt-1 text-amber-500">
                      This plan has {rpDeleteTarget?.end_user_count} customer{(rpDeleteTarget?.end_user_count ?? 0) !== 1 ? "s" : ""} assigned.
                    </span>
                  )}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel className="h-7 text-xs">Cancel</AlertDialogCancel>
                <AlertDialogAction className="h-7 text-xs bg-red-500 hover:bg-red-600"
                  onClick={() => rpDeleteTarget && rpDeleteMutation.mutate(rpDeleteTarget.id)} disabled={rpDeleteMutation.isPending}>
                  {rpDeleteMutation.isPending ? <><Spinner className="h-3 w-3 mr-1.5 animate-spin" />Deleting...</> : "Delete plan"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      )}

      {/* ═══════════════════════ Revenue Tab ═══════════════════════ */}
      {tab === "revenue" && (
        <section className="space-y-5" aria-labelledby="revenue-overview-heading">
          <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 id="revenue-overview-heading" className="text-sm font-medium tracking-[-0.015em]">Revenue overview</h2>
              <p className="mt-1 max-w-[54ch] text-[10px] leading-4 text-muted-foreground">
                What customers were charged, what the usage cost you, margin, and invoices.
              </p>
            </div>
            {enabled && (
              <div className="flex items-center gap-2">
                <Select value={statsEnv} onValueChange={(v: StatsEnvironment) => setStatsEnv(v)}>
                  <SelectTrigger className="h-8 w-[112px] bg-background text-[11px]" aria-label="Environment">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="production" className="text-xs">Production</SelectItem>
                    <SelectItem value="test" className="text-xs">Test</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={period} onValueChange={(v: "7d" | "30d" | "90d") => setPeriod(v)}>
                  <SelectTrigger className="h-8 w-[108px] bg-background text-[11px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="7d" className="text-xs">7 days</SelectItem>
                    <SelectItem value="30d" className="text-xs">30 days</SelectItem>
                    <SelectItem value="90d" className="text-xs">90 days</SelectItem>
                  </SelectContent>
                </Select>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" className="h-8 gap-1.5 px-3 text-[11px]">
                      <Download className="h-3.5 w-3.5" />
                      Export
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-36">
                    {isDemo ? (
                      <>
                        <DropdownMenuItem onSelect={() => stats && downloadRevenueExport("csv", stats, period)}>Export CSV</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => stats && downloadRevenueExport("json", stats, period)}>Export JSON</DropdownMenuItem>
                      </>
                    ) : (
                      <>
                        <DropdownMenuItem asChild>
                          <a href={`/api/projects/${projectId}/end-user-billing/export?format=csv&period=${period}`} download>
                            Export CSV
                          </a>
                        </DropdownMenuItem>
                        <DropdownMenuItem asChild>
                          <a href={`/api/projects/${projectId}/end-user-billing/export?format=json&period=${period}`} download>
                            Export JSON
                          </a>
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
          </header>

          {!enabled ? (
            <div className="flex min-h-[240px] flex-col items-center justify-center rounded-lg border border-border/40 bg-muted/30 px-6 text-center">
              <p className="text-sm font-medium tracking-[-0.015em]">Revenue tracking is off</p>
              <p className="mt-2 max-w-[46ch] text-[11px] leading-5 text-muted-foreground">
                Enable usage billing to calculate customer revenue, provider cost, margin, and invoices.
              </p>
              <Button size="sm" className="mt-5 h-8 px-3 text-[11px]" onClick={() => setTab("configuration")}>
                Configure billing
              </Button>
            </div>
          ) : (
            <>
              <div className="grid gap-4 lg:grid-cols-2">
                {([
                  { title: "Charged to customers", detail: ngnRevenue != null ? `incl. ${fmtMoney(ngnRevenue, "NGN")} in naira` : "In USD", key: "revenue", color: "#10b981", value: fmt(stats?.customer_revenue_usd ?? 0), format: fmt, axis: fmt },
                  { title: "Your cost", detail: "What the usage cost you on Cencori", key: "cost", color: "#f97316", value: fmt(stats?.provider_cost_usd ?? 0), format: fmt, axis: fmt },
                  { title: "Margin", detail: "Revenue after provider cost", key: "margin", color: "#8b5cf6", value: fmt(stats?.margin_usd ?? 0), format: fmt, axis: fmt },
                  { title: "Margin rate", detail: "Share of revenue", key: "margin_rate", color: "#06b6d4", value: fmtPct(stats?.margin_percentage ?? 0), format: fmtPct, axis: fmtPct },
                ] as const).map((card) => (
                  <MetricCard
                    key={card.key}
                    config={revenueCardConfig(card)}
                    data={revenueCardData}
                    loading={statsLoading}
                    hasData={hasRevenueChartData}
                    reduceMotion={reduceMotion}
                  />
                ))}
                <MetricCard
                  className="lg:col-span-2"
                  config={{
                    title: "Charged and cost",
                    detail: fmt(stats?.margin_usd ?? 0),
                    series: [
                      { key: "revenue", label: "Charged to customers", color: "#10b981", value: fmt(stats?.customer_revenue_usd ?? 0) },
                      { key: "cost", label: "Your cost", color: "#f97316", value: fmt(stats?.provider_cost_usd ?? 0) },
                    ],
                    formatValue: fmt,
                    formatAxis: fmt,
                  }}
                  data={revenueCardData}
                  loading={statsLoading}
                  hasData={hasRevenueChartData}
                  reduceMotion={reduceMotion}
                />
              </div>

              <section className="overflow-hidden rounded-lg border border-border/40 bg-muted/30" aria-labelledby="top-customers-heading">
                <header className="border-b border-border/40 px-5 py-4 sm:px-6">
                  <h3 id="top-customers-heading" className="text-sm font-medium tracking-[-0.015em]">Top customers</h3>
                  <p className="mt-1 text-[10px] text-muted-foreground">Customers contributing the most revenue in this period.</p>
                </header>
                {statsLoading ? (
                  <div className="space-y-2 px-5 py-5 sm:px-6">
                    {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-9 w-full" />)}
                  </div>
                ) : !stats?.top_users?.length ? (
                  <div className="flex min-h-[132px] items-center justify-center px-5 text-center">
                    <p className="text-[11px] text-muted-foreground">No customer activity for this period.</p>
                  </div>
                ) : (
                  <div className="overflow-auto">
                    <table className="w-full min-w-[680px] text-[11px]">
                      <thead>
                        <tr className="border-b border-border/40">
                          <th className="px-5 h-8 py-0 text-left text-[10px] font-medium uppercase tracking-wider text-muted-foreground sm:px-6">Customer ID</th>
                          <th className="h-8 py-0 text-right text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Requests</th>
                          <th className="h-8 py-0 text-right text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Tokens</th>
                          <th className="h-8 py-0 text-right text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Your cost</th>
                          <th className="h-8 py-0 text-right text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Charged</th>
                          <th className="h-8 py-0 pr-5 text-right text-[10px] font-medium uppercase tracking-wider text-muted-foreground sm:pr-6">Margin</th>
                        </tr>
                      </thead>
                      <tbody>
                        {stats.top_users.map((u) => (
                          <tr key={u.end_user_id} className="border-b border-border/40 last:border-0">
                            <td className="px-5 py-3 font-mono text-[10px] sm:px-6">{u.end_user_id}</td>
                            <td className="py-3 text-right tabular-nums">{fmtNum(u.requests)}</td>
                            <td className="py-3 text-right tabular-nums">{fmtNum(u.tokens)}</td>
                            <td className="py-3 text-right font-mono tabular-nums">{fmt(u.provider_cost_usd)}</td>
                            <td className="py-3 text-right font-mono tabular-nums">{fmt(u.customer_revenue_usd)}</td>
                            <td className="py-3 pr-5 text-right font-mono font-medium tabular-nums sm:pr-6">{fmt(u.customer_revenue_usd - u.provider_cost_usd)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="overflow-hidden rounded-lg border border-border/40 bg-muted/30" aria-labelledby="invoices-heading">
                <header className="flex items-center justify-between gap-5 border-b border-border/40 px-5 py-4 sm:px-6">
                  <div>
                    <h3 id="invoices-heading" className="text-sm font-medium tracking-[-0.015em]">Invoices</h3>
                    <p className="mt-1 text-[10px] text-muted-foreground">Generate and manage customer invoices.</p>
                  </div>
                  <Button size="sm" className="h-8 px-3 text-[11px]" onClick={() => setInvoiceDialogOpen(true)}>
                    Generate invoices
                  </Button>
                </header>
                {invoicesLoading ? (
                  <div className="space-y-2 px-5 py-5 sm:px-6">
                    {[1, 2, 3].map(i => <Skeleton key={i} className="h-9 w-full" />)}
                  </div>
                ) : !invoicesData?.invoices?.length ? (
                  <div className="flex min-h-[132px] items-center justify-center px-5 text-center">
                    <p className="max-w-[48ch] text-[11px] leading-5 text-muted-foreground">No invoices yet. Generate invoices after customers have billable usage.</p>
                  </div>
                ) : (
                  <div className="overflow-auto">
                    <table className="w-full min-w-[800px] text-[11px]">
                      <thead>
                        <tr className="border-b border-border/40">
                          <th className="px-5 h-8 py-0 text-left text-[10px] font-medium uppercase tracking-wider text-muted-foreground sm:px-6">Customer</th>
                          <th className="h-8 py-0 text-left text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Period</th>
                          <th className="h-8 py-0 text-right text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Requests</th>
                          <th className="h-8 py-0 text-right text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Total</th>
                          <th className="h-8 py-0 text-center text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Status</th>
                          <th className="h-8 py-0 text-right text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Created</th>
                          <th className="h-8 w-[44px] py-0 pr-5 sm:pr-6"><span className="sr-only">Actions</span></th>
                        </tr>
                      </thead>
                      <tbody>
                        {invoicesData.invoices.map((inv) => (
                          <tr key={inv.id} className="border-b border-border/40 last:border-0">
                            <td className="px-5 py-3 sm:px-6">
                              <p className="font-medium">{inv.end_user_name || inv.end_user_external_id || "—"}</p>
                              {inv.end_user_email && <p className="mt-0.5 text-[10px] text-muted-foreground">{inv.end_user_email}</p>}
                            </td>
                            <td className="py-3 text-muted-foreground">{inv.period_start} — {inv.period_end}</td>
                            <td className="py-3 text-right tabular-nums">{fmtNum(inv.total_requests)}</td>
                            <td className="py-3 text-right">
                              <p className="font-mono font-medium tabular-nums">{fmtMoney(inv.total ?? inv.total_usd, inv.currency)}</p>
                              {inv.payment_provider && (
                                <p className="mt-0.5 text-[9px] capitalize text-muted-foreground">{inv.payment_provider}</p>
                              )}
                            </td>
                            <td className="py-3 text-center">
                              <Badge variant="outline" className={cn("text-[10px]",
                                inv.status === "paid" && "bg-green-500/10 text-green-500 border-green-500/20",
                                inv.status === "sent" && "bg-blue-500/10 text-blue-500 border-blue-500/20",
                                inv.status === "draft" && "bg-zinc-500/10 text-zinc-500 border-zinc-500/20",
                                inv.status === "overdue" && "bg-red-500/10 text-red-500 border-red-500/20",
                                inv.status === "void" && "bg-zinc-500/10 text-zinc-400 border-zinc-500/20",
                                inv.status === "uncollectible" && "bg-amber-500/10 text-amber-500 border-amber-500/20",
                              )}>
                                {inv.status}
                              </Badge>
                            </td>
                            <td className="py-3 text-right text-muted-foreground">
                              {new Date(inv.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                            </td>
                            <td className="py-3 pr-5 text-right sm:pr-6">
                              {(() => {
                                const canSend = inv.status === "draft";
                                const canCheck = (inv.status === "sent" || inv.status === "overdue")
                                  && (inv.payment_provider === "paystack" || inv.payment_provider === "flutterwave");
                                const canMarkPaid = inv.status === "draft" || inv.status === "sent" || inv.status === "overdue";
                                const canVoid = inv.status !== "paid" && inv.status !== "void";
                                if (!canSend && !inv.payment_url && !canCheck && !canMarkPaid && !canVoid) return null;
                                const busy = invoiceActionMutation.isPending && invoiceActionMutation.variables?.invoice.id === inv.id;
                                return (
                                  <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                      <Button variant="ghost" size="icon" className="h-7 w-7" disabled={busy} aria-label="Invoice actions">
                                        {busy ? <Spinner className="h-3.5 w-3.5 animate-spin" /> : <MoreHorizontal className="h-3.5 w-3.5" />}
                                      </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="w-40">
                                      {canSend && (
                                        <DropdownMenuItem className="text-xs" onSelect={() => invoiceActionMutation.mutate({ invoice: inv, action: "send" })}>Send</DropdownMenuItem>
                                      )}
                                      {inv.payment_url && (
                                        <DropdownMenuItem className="text-xs" onSelect={() => inv.payment_url && copyPaymentLink(inv.payment_url)}>Copy payment link</DropdownMenuItem>
                                      )}
                                      {canCheck && (
                                        <DropdownMenuItem className="text-xs" onSelect={() => invoiceActionMutation.mutate({ invoice: inv, action: "check" })}>Check payment</DropdownMenuItem>
                                      )}
                                      {canMarkPaid && (
                                        <DropdownMenuItem className="text-xs" onSelect={() => invoiceActionMutation.mutate({ invoice: inv, action: "mark_paid" })}>Mark paid</DropdownMenuItem>
                                      )}
                                      {canVoid && (
                                        <DropdownMenuItem className="text-xs text-red-500" onSelect={() => setVoidTarget(inv)}>Void</DropdownMenuItem>
                                      )}
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                );
                              })()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <Dialog open={invoiceDialogOpen} onOpenChange={setInvoiceDialogOpen}>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Generate invoices</DialogTitle>
                    <DialogDescription>
                      One invoice per customer with usage in the period. Usage that is already invoiced is never billed again.
                    </DialogDescription>
                  </DialogHeader>
                  <div className="space-y-4 py-2">
                    <div className="space-y-1.5">
                      <Label className="text-xs">Period</Label>
                      <Select value={invoiceRange} onValueChange={(v: "last" | "custom") => setInvoiceRange(v)}>
                        <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="last" className="text-xs">Last complete period</SelectItem>
                          <SelectItem value="custom" className="text-xs">Custom range</SelectItem>
                        </SelectContent>
                      </Select>
                      {invoiceRange === "last" && (
                        <p className="text-[10px] text-muted-foreground">
                          {billingCycle === "daily" ? "Yesterday" : billingCycle === "weekly" ? "Last week (Monday to Monday)" : "Last month"}, from your {billingCycle} billing cycle.
                        </p>
                      )}
                    </div>
                    {invoiceRange === "custom" && (
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label htmlFor="invoice-start" className="text-[10px]">Start date</Label>
                          <Input id="invoice-start" type="date" className="h-9 text-xs" value={invoiceStart} onChange={(e) => setInvoiceStart(e.target.value)} />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="invoice-end" className="text-[10px]">Up to (not including)</Label>
                          <Input id="invoice-end" type="date" className="h-9 text-xs" value={invoiceEnd} onChange={(e) => setInvoiceEnd(e.target.value)} />
                        </div>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <Label htmlFor="invoice-send" className="text-sm">Send for payment</Label>
                        <p className="text-xs text-muted-foreground">Emails each customer a payment link through your connected Stripe, Paystack or Flutterwave.</p>
                      </div>
                      <Switch id="invoice-send" checked={invoiceSend} onCheckedChange={setInvoiceSend} />
                    </div>
                  </div>
                  <DialogFooter>
                    <Button variant="outline" size="sm" onClick={() => setInvoiceDialogOpen(false)}>Cancel</Button>
                    <Button size="sm" onClick={handleGenerateInvoices} disabled={generateInvoicesMutation.isPending}>
                      {generateInvoicesMutation.isPending ? (
                        <><Spinner className="h-3 w-3 animate-spin mr-1.5" /> Generating...</>
                      ) : (
                        "Generate"
                      )}
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>

              <AlertDialog open={!!voidTarget} onOpenChange={(open) => { if (!open) setVoidTarget(null); }}>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle className="text-base">Void invoice</AlertDialogTitle>
                    <AlertDialogDescription className="text-xs">
                      Void this invoice? Its usage goes back to be billed on the next invoice.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel className="h-7 text-xs">Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      className="h-7 text-xs bg-red-500 hover:bg-red-600"
                      disabled={invoiceActionMutation.isPending}
                      onClick={(event) => { event.preventDefault(); if (voidTarget) invoiceActionMutation.mutate({ invoice: voidTarget, action: "void" }); }}
                    >
                      {invoiceActionMutation.isPending ? <><Spinner className="h-3 w-3 mr-1.5 animate-spin" />Voiding...</> : "Void invoice"}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </>
          )}
        </section>
      )}
    </main>
  );
}

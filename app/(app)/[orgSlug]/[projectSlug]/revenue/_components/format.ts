import { type MetricCardConfig } from "@/components/dashboard/project-overview/ProjectOverviewDashboard";
import { type BillingStats } from "./types";

export function downloadRevenueExport(format: "csv" | "json", stats: BillingStats, period: string) {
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

export function fmt(n: number): string {
  return (n ?? 0).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
}

export function fmtNum(n: number | undefined | null): string {
  return (n ?? 0).toLocaleString("en-US");
}

export function fmtPct(n: number): string {
  return `${(n ?? 0).toFixed(1)}%`;
}

export function formatTokens(n: number | undefined | null): string {
  const v = n ?? 0;
  if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(1)}B`;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(v);
}

export function formatCurrency(n: number | undefined | null): string {
  return `$${(n ?? 0).toFixed(2)}`;
}

export function formatRelativeTime(date: string | null): string {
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

export function formatChartDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function formatRatePlanNum(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n % 1_000 === 0 ? 0 : 1)}K`;
  return n.toLocaleString();
}

/** Money in USD ($, en-US) or NGN (₦, en-NG). */
export function fmtMoney(n: number | string | null | undefined, currency: string = "USD"): string {
  const value = typeof n === "string" ? parseFloat(n) : (n ?? 0);
  const isNgn = currency === "NGN";
  return new Intl.NumberFormat(isNgn ? "en-NG" : "en-US", {
    style: "currency",
    currency: isNgn ? "NGN" : "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(value) ? value : 0);
}

export function formatUSD(n: number | null | undefined, currency: string = "USD"): string {
  if (n == null) return "—";
  return fmtMoney(n, currency);
}

export function currencySymbol(currency: string): string {
  return currency === "NGN" ? "₦" : "$";
}

export function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export const compactNum = (n: number) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);

/** One-series card config in the overview's chart-card format. */
export function revenueCardConfig(card: {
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

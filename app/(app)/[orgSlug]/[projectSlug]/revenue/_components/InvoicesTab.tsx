"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import { Download, MoreHorizontal } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { MetricCard } from "@/components/dashboard/project-overview/ProjectOverviewDashboard";
import { type StatsEnvironment } from "./types";
import { downloadRevenueExport, fmtMoney, fmt, fmtPct, revenueCardConfig, fmtNum } from "./format";
import type { RevenuePageState } from "./useRevenuePage";

export function InvoicesTab({ page }: { page: RevenuePageState }) {
  const {
    enabled,
    statsEnv,
    setStatsEnv,
    period,
    setPeriod,
    isDemo,
    stats,
    projectId,
    setTab,
    ngnRevenue,
    revenueCardData,
    statsLoading,
    hasRevenueChartData,
    reduceMotion,
    setInvoiceDialogOpen,
    invoicesLoading,
    invoicesData,
    invoiceActionMutation,
    copyPaymentLink,
    setVoidTarget,
    invoiceDialogOpen,
    invoiceRange,
    setInvoiceRange,
    billingCycle,
    invoiceStart,
    setInvoiceStart,
    invoiceEnd,
    setInvoiceEnd,
    invoiceSend,
    setInvoiceSend,
    handleGenerateInvoices,
    generateInvoicesMutation,
    voidTarget,
  } = page;

  return (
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
  );
}

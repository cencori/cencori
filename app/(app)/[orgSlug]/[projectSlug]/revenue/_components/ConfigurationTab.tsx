"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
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
import { CheckCircle2 } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { MetricCard } from "@/components/dashboard/project-overview/ProjectOverviewDashboard";
import { fmtNum, compactNum, formatTokens, formatCurrency, revenueCardConfig } from "./format";
import { PAYMENT_PROVIDERS, PaymentProviderMark } from "./PaymentProviderMark";
import type { RevenuePageState } from "./useRevenuePage";

export function ConfigurationTab({ page }: { page: RevenuePageState }) {
  const {
    euStats,
    activityCardData,
    euStatsLoading,
    reduceMotion,
    enabled,
    setEnabled,
    setConfigDirty,
    markupPct,
    setMarkupPct,
    billingCycle,
    setBillingCycle,
    ratePlan,
    setRatePlan,
    ratePlansList,
    configDirty,
    saveMutation,
    handleSaveConfig,
    stripeConnect,
    paymentAccount,
    stripeLoading,
    paymentAccountLoading,
    setDisconnectOpen,
    stripeConnectMutation,
    setConnectSecret,
    setConnectProvider,
    connectProvider,
    connectSecret,
    connectPaymentMutation,
    disconnectOpen,
    disconnectPaymentMutation,
  } = page;

  return (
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
  );
}

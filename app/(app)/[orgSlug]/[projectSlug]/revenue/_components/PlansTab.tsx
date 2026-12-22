"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Table, TableHeader, TableRow, TableHead, TableBody, TableCell } from "@/components/ui/table";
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
import { Layers, Trash2 } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { formatRatePlanNum, formatUSD, currencySymbol } from "./format";
import { OVERAGE_COLORS, OVERAGE_LABELS, DEFAULT_TIER_ROWS } from "./plan-form";
import { type PlanCurrency, type PricingModel, type TierFormRow, type RatePlanForm } from "./types";
import type { RevenuePageState } from "./useRevenuePage";

export function PlansTab({ page }: { page: RevenuePageState }) {
  const {
    ratePlans,
    blockedAgents,
    openRpEdit,
    config,
    setRpDeleteTarget,
    rpDialogOpen,
    closeRpDialog,
    setRpDialogOpen,
    rpEditingPlan,
    rpForm,
    handleRpNameChange,
    setRpNameManual,
    setRpForm,
    handleRpSubmit,
    rpIsSaving,
    rpDeleteTarget,
    rpDeleteMutation,
  } = page;

  return (
    <>
      <section aria-label="Plans">
      {blockedAgents.length > 0 && (
        <div className="mb-4 rounded-lg border border-red-500/30 bg-red-500/5 px-5 py-3">
          <p className="text-sm font-medium">
            {blockedAgents.length === 1 ? "New customers can't chat with one of your agents" : `New customers can't chat with ${blockedAgents.length} of your agents`}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Your default plan, {blockedAgents[0].plan}, doesn&apos;t allow the models they run on. Add these to its allowed models, or clear the list to allow every model.
          </p>
          <ul className="mt-2 space-y-0.5 text-xs">
            {blockedAgents.map((agent) => (
              <li key={agent.id}>{agent.name} <span className="font-mono text-muted-foreground">{agent.model}</span></li>
            ))}
          </ul>
        </div>
      )}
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
                  <p className="text-[9px] text-muted-foreground">Comma-separated model IDs. Empty allows every model. Include the ones your agents use.</p>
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
  );
}

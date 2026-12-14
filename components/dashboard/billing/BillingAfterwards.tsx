"use client";

import React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { getPostpaidState, setPostpaid, type PostpaidState } from "@/app/(app)/[orgSlug]/~/billing/actions";
import { DEMO_POSTPAID } from "@/lib/billing/demo-data";

function money(amount: number): string {
    return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const SUGGESTED_CAP = 100;

function dateLabel(iso: string): string {
    return new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function statusFor(state: PostpaidState): { label: string; tone: string; bar: string } {
    if (!state.enabled && state.autoOnAt) return { label: `On from ${dateLabel(state.autoOnAt).replace(/, \d{4}$/, "")}`, tone: "border-sky-500/30 bg-sky-500/10 text-sky-600 dark:text-sky-400", bar: "bg-foreground/60" };
    if (!state.enabled) return { label: "Off", tone: "border-border/50 bg-muted/40 text-muted-foreground", bar: "bg-foreground/60" };
    if (state.paused) return { label: "Paused", tone: "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400", bar: "bg-red-500" };
    if (state.outstandingUsd > 0) return { label: "Payment due", tone: "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400", bar: "bg-amber-500" };
    return { label: "On", tone: "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400", bar: "bg-emerald-500" };
}

/**
 * Billing afterwards: usage beyond included usage and credits goes on a bill,
 * charged to the default card on the renewal day (or early at 80% of the
 * credit limit). On by default on Pro with a saved card, from the platform
 * price start; turning it off is remembered (database/brimble/8900_postpaid_default.sql).
 */
export function BillingAfterwards({ orgSlug, demo = false }: { orgSlug: string; demo?: boolean }) {
    const queryClient = useQueryClient();
    const key = ["postpaid", orgSlug, demo];
    const { data: state } = useQuery({
        queryKey: key,
        queryFn: () => (demo ? DEMO_POSTPAID : getPostpaidState(orgSlug)),
        staleTime: 30 * 1000,
    });
    const [dialog, setDialog] = React.useState<"on" | "off" | "keep_off" | null>(null);
    const [withCap, setWithCap] = React.useState(true);
    const [capDraft, setCapDraft] = React.useState(String(SUGGESTED_CAP));
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);

    if (!state) return null;

    const owed = state.unbilledUsd + state.outstandingUsd;
    const percent = state.creditLimitUsd > 0 ? (owed / state.creditLimitUsd) * 100 : 0;
    const status = statusFor(state);

    function open(kind: "on" | "off" | "keep_off") {
        setError(null);
        setWithCap(state!.spendingCapUsd === null);
        setCapDraft(String(SUGGESTED_CAP));
        setDialog(kind);
    }

    async function confirm() {
        const enabling = dialog === "on";
        const cap = enabling && withCap ? Number(capDraft) : null;
        if (enabling && withCap && (!Number.isFinite(cap) || (cap ?? 0) <= 0)) {
            setError("Enter a cap above $0, or untick it.");
            return;
        }
        setSaving(true);
        setError(null);
        if (demo) {
            queryClient.setQueryData(key, { ...state!, enabled: enabling, optedOut: !enabling, autoOnAt: null, spendingCapUsd: cap ?? state!.spendingCapUsd });
            setSaving(false);
            setDialog(null);
            return;
        }
        const result = await setPostpaid(orgSlug, enabling, cap);
        setSaving(false);
        if ("error" in result) {
            setError(result.error);
            return;
        }
        setDialog(null);
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: key }),
            queryClient.invalidateQueries({ queryKey: ["orgSpendingCap", orgSlug] }),
            queryClient.invalidateQueries({ queryKey: ["periodSpend", orgSlug] }),
        ]);
    }

    return (
        <section className="grid gap-6 border-t border-border/30 py-9 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-12">
            <div>
                <h2 className="text-sm font-medium">Billing afterwards</h2>
                <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
                    Keep working when credits run out. Usage is billed to your card on your renewal date.
                </p>
            </div>

            <div className="min-w-0 overflow-hidden rounded-lg border border-border/40 bg-muted/20">
                <div className="flex items-center justify-between gap-4 border-b border-border/30 bg-muted/50 px-4 py-3">
                    <div className="flex items-center gap-2">
                        <p className="text-sm font-medium">Credit limit</p>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <button type="button" aria-label="About the credit limit" className="text-muted-foreground transition-colors hover:text-foreground">
                                    <AlertCircle className="size-3.5" />
                                </button>
                            </TooltipTrigger>
                            <TooltipContent className="max-w-[17rem] text-[11px] leading-4">
                                How much usage can wait for the bill. $50 to start, $250 after your first paid bill, $1,000 after three months paid on time. At 80% we bill early.
                            </TooltipContent>
                        </Tooltip>
                        <span className={cn("rounded border px-1.5 py-px text-[10px]", status.tone)}>{status.label}</span>
                    </div>
                    {state.canEdit && state.eligible && (
                        state.enabled ? (
                            <Button variant="outline" onClick={() => open("off")} className="h-7 shrink-0 rounded-md px-3 text-[11px] font-medium shadow-none">
                                Turn off
                            </Button>
                        ) : state.autoOnAt ? (
                            <div className="flex shrink-0 items-center gap-2">
                                <Button variant="outline" onClick={() => open("keep_off")} className="h-7 rounded-md px-3 text-[11px] font-medium shadow-none">
                                    Keep it off
                                </Button>
                                <Button onClick={() => open("on")} className="h-7 rounded-md px-3 text-[11px] font-medium shadow-none">
                                    Turn on now
                                </Button>
                            </div>
                        ) : (
                            <Button onClick={() => open("on")} className="h-7 shrink-0 rounded-md px-3 text-[11px] font-medium shadow-none">
                                Turn on
                            </Button>
                        )
                    )}
                </div>

                <div className="px-4 py-4">
                    {state.enabled ? (
                        <div>
                            <div className="flex items-end justify-between gap-4">
                                <div className="font-mono tabular-nums">
                                    <span className="text-2xl">{money(owed)}</span>
                                    <span className="text-sm text-muted-foreground"> / {money(state.creditLimitUsd)}</span>
                                </div>
                                <span className="text-xs tabular-nums text-muted-foreground">{Math.min(999, Math.round(percent))}%</span>
                            </div>
                            <div className="relative mt-3 h-2 rounded-full bg-muted">
                                <div className={cn("h-full rounded-full transition-[width]", status.bar)} style={{ width: `${Math.min(100, percent)}%` }} />
                                <span aria-hidden="true" className="absolute -top-0.5 h-3 w-px bg-foreground/30" style={{ left: "80%" }} />
                            </div>
                            <p className="mt-3 text-[11px] leading-5 text-muted-foreground">
                                {state.paused
                                    ? "A bill has been unpaid for 7 days, so usage beyond your credits is paused. Pay it with another card to resume."
                                    : state.outstandingUsd > 0
                                        ? `${money(state.outstandingUsd)} couldn't be charged yet. We retry automatically; adding a card charges it straight away.`
                                        : `${money(state.unbilledUsd)} unbilled. Included usage goes first, then credits, then this. Bills under $5 roll into the next period.`}
                            </p>
                        </div>
                    ) : (
                        <p className="text-[11px] leading-5 text-muted-foreground">
                            {state.reason === "plan_required"
                                ? "Part of Pro. On other plans, paid usage comes from prepaid credits."
                                : state.reason === "card_required"
                                    ? state.optedOut
                                        ? "Save a card above to turn it on. Until then, paid usage comes from prepaid credits."
                                        : "Save a card above and it turns on by itself. Until then, paid usage comes from prepaid credits."
                                    : state.autoOnAt
                                        ? `Turns on by itself on ${dateLabel(state.autoOnAt)}, so paid usage keeps going when your credits run out and is billed to your card. Keep it off if you'd rather stop at zero.`
                                        : state.canEdit
                                        ? "Off. Paid usage stops when your credits run out. Turn it on to keep going and pay afterwards, with a card fee added by our payment processor."
                                        : "Off. Only owners and admins can turn it on."}
                        </p>
                    )}
                </div>
            </div>

            <Dialog open={dialog !== null} onOpenChange={(o) => { if (!saving && !o) setDialog(null); }}>
                <DialogContent className="gap-0 overflow-hidden rounded-lg border-border/60 bg-background p-0 sm:max-w-[26rem]">
                    <DialogHeader className="border-b border-border/60 px-5 py-4 pr-12">
                        <DialogTitle className="text-sm font-medium tracking-normal">
                            {dialog === "on" ? "Turn on billing afterwards" : dialog === "keep_off" ? "Keep billing afterwards off" : "Turn off billing afterwards"}
                        </DialogTitle>
                    </DialogHeader>
                    <div className="space-y-4 px-5 py-5">
                        {dialog === "on" ? (
                            <>
                                <ul className="space-y-1.5 text-[11px] leading-5 text-muted-foreground">
                                    <li>Usage beyond included usage and credits is billed to your default card on your renewal date.</li>
                                    <li>Credit limit {money(state.creditLimitUsd)}; at 80% we bill early.</li>
                                    <li>Our payment processor adds its card fee to each bill. Naira cards are charged at ₦1,500/$.</li>
                                </ul>
                                {state.spendingCapUsd === null ? (
                                    <div className="space-y-2 rounded-md bg-muted/40 px-3 py-3">
                                        <label className="flex cursor-pointer items-center gap-2 text-[11px] font-medium">
                                            <input type="checkbox" checked={withCap} onChange={(e) => setWithCap(e.target.checked)} className="size-3 accent-foreground" />
                                            Also set a monthly spending cap
                                        </label>
                                        {withCap && (
                                            <div>
                                                <Label htmlFor="postpaid-cap" className="sr-only">Monthly cap (USD)</Label>
                                                <div className="relative">
                                                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">$</span>
                                                    <Input
                                                        id="postpaid-cap"
                                                        type="number"
                                                        inputMode="decimal"
                                                        min="1"
                                                        value={capDraft}
                                                        onChange={(e) => setCapDraft(e.target.value)}
                                                        className="h-9 rounded-md border-border/60 bg-background pl-6 font-mono text-xs shadow-none"
                                                    />
                                                </div>
                                                <p className="mt-1.5 text-[11px] text-muted-foreground">Paid usage pauses at the cap. You can change it any time.</p>
                                            </div>
                                        )}
                                    </div>
                                ) : (
                                    <p className="rounded-md bg-muted/40 px-3 py-2.5 text-[11px] leading-5 text-muted-foreground">
                                        Your {money(state.spendingCapUsd)} spending cap still applies.
                                    </p>
                                )}
                            </>
                        ) : (
                            <p className="text-[11px] leading-5 text-muted-foreground">
                                Paid usage will stop when your credits run out. It stays off until you turn it on again.
                                {state.unbilledUsd > 0 ? ` The ${money(state.unbilledUsd)} unbilled so far is billed to your card within the hour.` : ""}
                            </p>
                        )}
                        {error && <p role="alert" className="text-[11px] text-red-500">{error}</p>}
                    </div>
                    <div className="flex items-center justify-end gap-2 border-t border-border/60 bg-muted/20 px-5 py-4">
                        <Button type="button" variant="outline" disabled={saving} onClick={() => setDialog(null)} className="h-8 rounded-md px-3 text-xs font-medium shadow-none">
                            Cancel
                        </Button>
                        <Button
                            type="button"
                            disabled={saving}
                            onClick={() => void confirm()}
                            className={cn("h-8 rounded-md px-3 text-xs font-medium shadow-none", dialog === "off" && "bg-red-600 text-white hover:bg-red-600/90")}
                        >
                            {saving ? "Saving…" : dialog === "on" ? "Turn on" : dialog === "keep_off" ? "Keep it off" : "Turn off"}
                        </Button>
                    </div>
                </DialogContent>
            </Dialog>
        </section>
    );
}

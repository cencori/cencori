"use client";

import React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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

/** The one line under the saved cards: what happens to usage beyond the credits. */
export function postpaidLine(state: PostpaidState, card = "this card"): { text: string; action: "on" | "off" | "keep_off" | null; tone?: string } | null {
    if (state.paused) return { text: "A bill has been unpaid for 7 days, so usage beyond your credits is paused. Add another card to pay it and resume.", action: null, tone: "text-red-500" };
    if (state.outstandingUsd > 0) return { text: `${money(state.outstandingUsd)} couldn't be charged yet. We retry automatically; adding a card charges it straight away.`, action: state.eligible && state.enabled ? "off" : null, tone: "text-amber-600 dark:text-amber-400" };
    if (!state.eligible) return null;
    if (state.enabled) return { text: `Usage beyond your credits is charged to ${card} on your renewal date.`, action: "off" };
    if (state.autoOnAt) return { text: `From ${dateLabel(state.autoOnAt).replace(/, \d{4}$/, "")}, usage beyond your credits is charged to ${card} on your renewal date.`, action: "keep_off" };
    return { text: "Paid usage stops when your credits run out.", action: "on" };
}

/**
 * Billing afterwards: usage beyond included usage and credits goes on a bill,
 * charged to the default card on the renewal day (or early at 80% of the
 * credit limit). On by default on Pro with a saved card, from the platform
 * price start; turning it off is remembered (database/brimble/8900_postpaid_default.sql).
 * Shown as one line under the saved cards, with the switch beside it.
 */
export function BillingAfterwardsLine({ orgSlug, card, demo = false }: { orgSlug: string; card?: string; demo?: boolean }) {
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

    const line = state ? postpaidLine(state, card) : null;
    if (!state || !line) return null;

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
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border/30 px-4 py-3 text-[11px] leading-5 sm:px-5">
            <p className={line.tone ?? "text-muted-foreground"}>{line.text}</p>
            {state.canEdit && line.action && (
                <button type="button" onClick={() => open(line.action!)} className="font-medium text-foreground underline-offset-2 hover:underline">
                    {line.action === "on" ? "Turn on" : line.action === "keep_off" ? "Keep it off" : "Turn off"}
                </button>
            )}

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
        </div>
    );
}

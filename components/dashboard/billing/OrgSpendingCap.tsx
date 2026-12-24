"use client";

import React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { SpendingCapSkeleton } from "@/components/dashboard/billing/BillingSkeleton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AlertCircle } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { getSpendingCap, updateSpendingCap } from "@/app/(app)/[orgSlug]/~/billing/actions";
import { demoSpendingCap } from "@/lib/billing/demo-data";

function money(amount: number): string {
    return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const PRESETS = [50, 100, 250, 500];

type Status = { label: string; tone: string; bar: string };

function statusFor(cap: number | null, percent: number): Status {
    if (cap === null) return { label: "No cap", tone: "border-border/50 bg-muted/40 text-muted-foreground", bar: "bg-foreground/60" };
    if (percent >= 100) return { label: "Paused", tone: "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400", bar: "bg-red-500" };
    if (percent >= 80) return { label: "Near cap", tone: "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400", bar: "bg-amber-500" };
    return { label: "On track", tone: "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400", bar: "bg-emerald-500" };
}

/** The organization's monthly spending cap: what it pays beyond included usage, across every project. */
export function OrgSpendingCap({ orgSlug, demo = false }: { orgSlug: string; demo?: boolean }) {
    const queryClient = useQueryClient();
    const key = ["orgSpendingCap", orgSlug, demo];
    const { data: state, isLoading } = useQuery({
        queryKey: key,
        queryFn: () => (demo ? demoSpendingCap() : getSpendingCap(orgSlug)),
        staleTime: 30 * 1000,
    });
    const [editing, setEditing] = React.useState(false);
    const [draft, setDraft] = React.useState("");
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);

    if (isLoading) return <SpendingCapSkeleton />;
    // Say so rather than leave the section empty (also before database/brimble/8500 has run).
    if (!state) {
        return (
            <div className="rounded-lg border border-border/40 bg-muted/20 px-4 py-3 text-xs text-muted-foreground">
                Couldn&apos;t load the organization cap. Refresh to try again.
            </div>
        );
    }

    const cap = state.capUsd;
    const spend = state.spendUsd;
    const percent = cap ? (spend / cap) * 100 : 0;
    const status = statusFor(cap, percent);

    function startEditing() {
        setDraft(cap !== null ? String(cap) : "");
        setError(null);
        setEditing(true);
    }

    async function save(next: number | null) {
        setSaving(true);
        setError(null);
        if (demo) {
            // Demo: change the sample data in the browser only.
            queryClient.setQueryData(key, { ...state!, capUsd: next });
            setSaving(false);
            setEditing(false);
            return;
        }
        const result = await updateSpendingCap(orgSlug, next);
        setSaving(false);
        if ("error" in result) {
            setError(result.error);
            return;
        }
        setEditing(false);
        await queryClient.invalidateQueries({ queryKey: key });
    }

    function onSubmit(event: React.FormEvent) {
        event.preventDefault();
        const value = Number(draft);
        if (!draft.trim() || !Number.isFinite(value) || value <= 0) {
            setError("Enter a cap above $0.");
            return;
        }
        void save(value);
    }

    return (
        <div className="min-w-0 overflow-hidden rounded-lg border border-border/40 bg-muted/20">
            <div className="flex items-center justify-between gap-4 border-b border-border/30 bg-muted/50 px-4 py-3">
                <div className="flex items-center gap-2">
                    <p className="text-sm font-medium">Organization cap</p>
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <button type="button" aria-label="About the organization cap" className="text-muted-foreground transition-colors hover:text-foreground">
                                <AlertCircle className="size-3.5" />
                            </button>
                        </TooltipTrigger>
                        <TooltipContent className="max-w-[16rem] text-[11px] leading-4">
                            Monthly limit on paid usage across every project.
                        </TooltipContent>
                    </Tooltip>
                    <span className={cn("rounded border px-1.5 py-px text-[10px]", status.tone)}>{status.label}</span>
                </div>
                {state.canEdit && (
                    <Button
                        onClick={startEditing}
                        className="h-7 shrink-0 rounded-md px-3 text-[11px] font-medium shadow-none"
                    >
                        {cap === null ? "Set cap" : "Edit"}
                    </Button>
                )}
            </div>

            <div className="px-4 py-4">
            {cap !== null ? (
                <div>
                    <div className="flex items-end justify-between gap-4">
                        <div className="font-mono tabular-nums">
                            <span className="text-2xl">{money(spend)}</span>
                            <span className="text-sm text-muted-foreground"> / {money(cap)}</span>
                        </div>
                        <span className="text-xs tabular-nums text-muted-foreground">{Math.min(999, Math.round(percent))}%</span>
                    </div>

                    <div className="relative mt-3 h-2 rounded-full bg-muted">
                        <div className={cn("h-full rounded-full transition-[width]", status.bar)} style={{ width: `${Math.min(100, percent)}%` }} />
                        {[50, 80].map((mark) => (
                            <span
                                key={mark}
                                aria-hidden="true"
                                className="absolute -top-0.5 h-3 w-px bg-foreground/30"
                                style={{ left: `${mark}%` }}
                            />
                        ))}
                    </div>
                    <div className="relative mt-1.5 h-3 text-[10px] text-muted-foreground">
                        {[50, 80].map((mark) => (
                            <span key={mark} className="absolute -translate-x-1/2" style={{ left: `${mark}%` }}>{mark}%</span>
                        ))}
                    </div>

                    <p className="mt-3 text-[11px] leading-5 text-muted-foreground">
                        {percent >= 100
                            ? "Paid calls are paused until you raise the cap or the billing period ends. Calls on your own provider keys keep working."
                            : `${money(Math.max(0, cap - spend))} left this billing period. Owners and admins are emailed at 50%, 80% and 100%; paid calls pause at the cap.`}
                    </p>
                </div>
            ) : (
                <p className="text-[11px] leading-5 text-muted-foreground">
                    {state.canEdit
                        ? "No cap set. Set one to pause paid usage at a monthly amount you choose."
                        : "No cap set. Only owners and admins can set one."}
                </p>
            )}
            </div>

            <Dialog open={editing} onOpenChange={(open) => { if (!saving) setEditing(open); }}>
                <DialogContent className="gap-0 overflow-hidden rounded-lg border-border/60 bg-background p-0 sm:max-w-[26rem]">
                    <DialogHeader className="border-b border-border/60 px-5 py-4 pr-12">
                        <DialogTitle className="text-sm font-medium tracking-normal">
                            {cap === null ? "Set an organization cap" : "Edit organization cap"}
                        </DialogTitle>
                    </DialogHeader>

                    <form onSubmit={onSubmit}>
                        <div className="space-y-4 px-5 py-5">
                            <div className="space-y-1.5">
                                <Label htmlFor="org-cap-amount" className="text-[11px] font-medium text-foreground/80">
                                    Monthly cap (USD)
                                </Label>
                                <div className="relative">
                                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">$</span>
                                    <Input
                                        id="org-cap-amount"
                                        autoFocus
                                        type="number"
                                        inputMode="decimal"
                                        min="1"
                                        step="1"
                                        value={draft}
                                        onChange={(event) => setDraft(event.target.value)}
                                        placeholder="100"
                                        className="h-9 rounded-md border-border/60 bg-muted/20 pl-6 font-mono text-xs shadow-none focus-visible:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring/10"
                                    />
                                </div>
                            </div>

                            <div className="flex flex-wrap gap-1.5">
                                {PRESETS.map((amount) => (
                                    <button
                                        key={amount}
                                        type="button"
                                        onClick={() => setDraft(String(amount))}
                                        className={cn(
                                            "rounded-md border px-2.5 py-1 font-mono text-[11px] transition-colors",
                                            Number(draft) === amount
                                                ? "border-foreground/40 bg-foreground/5 text-foreground"
                                                : "border-border/60 text-muted-foreground hover:text-foreground",
                                        )}
                                    >
                                        ${amount}
                                    </button>
                                ))}
                            </div>

                            <p className="rounded-md bg-muted/40 px-3 py-2.5 text-[11px] leading-5 text-muted-foreground">
                                You've spent <span className="font-mono text-foreground">{money(spend)}</span> beyond included usage this billing period.
                                {Number(draft) > 0 && Number(draft) <= spend
                                    ? " A cap at or below that pauses paid calls straight away."
                                    : " Owners and admins are emailed at 50%, 80% and 100%."}
                            </p>

                            {error && <p role="alert" className="text-[11px] text-red-500">{error}</p>}
                        </div>

                        <div className="flex items-center gap-2 border-t border-border/60 bg-muted/20 px-5 py-4">
                            {cap !== null && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    disabled={saving}
                                    onClick={() => void save(null)}
                                    className="h-8 rounded-md px-3 text-xs font-medium text-red-600 shadow-none hover:text-red-600 dark:text-red-400"
                                >
                                    Remove cap
                                </Button>
                            )}
                            <div className="ml-auto flex gap-2">
                                <Button type="button" variant="outline" disabled={saving} onClick={() => setEditing(false)} className="h-8 rounded-md px-3 text-xs font-medium shadow-none">
                                    Cancel
                                </Button>
                                <Button type="submit" disabled={saving} className="h-8 rounded-md px-3 text-xs font-medium shadow-none">
                                    {saving ? "Saving…" : cap === null ? "Set cap" : "Save"}
                                </Button>
                            </div>
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </div>
    );
}

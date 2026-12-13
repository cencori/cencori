"use client";

import React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { getSpendingCap, updateSpendingCap } from "@/app/(app)/[orgSlug]/~/billing/actions";
import { demoSpendingCap } from "@/lib/billing/demo-data";

function money(amount: number): string {
    return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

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

    if (isLoading || !state) return null;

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
        <div className="rounded-lg border border-border/40 bg-muted/20 p-5">
            <div className="flex items-start justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <p className="text-sm font-medium">Organization cap</p>
                        <span className={cn("rounded border px-1.5 py-px text-[10px]", status.tone)}>{status.label}</span>
                    </div>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                        Monthly limit on paid usage across every project.
                    </p>
                </div>
                {state.canEdit && !editing && (
                    <Button
                        variant={cap === null ? "default" : "outline"}
                        onClick={startEditing}
                        className="h-7 shrink-0 rounded-md px-3 text-[11px] font-medium shadow-none"
                    >
                        {cap === null ? "Set cap" : "Edit"}
                    </Button>
                )}
            </div>

            {cap !== null && (
                <div className="mt-5">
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
                            ? "Paid calls are paused until you raise the cap or the month ends. Calls on your own provider keys keep working."
                            : `${money(Math.max(0, cap - spend))} left this month. Owners and admins are emailed at 50%, 80% and 100%; paid calls pause at the cap.`}
                    </p>
                </div>
            )}

            {editing && (
                <form onSubmit={onSubmit} className="mt-5 flex flex-wrap items-center gap-2 border-t border-border/30 pt-4">
                    <div className="relative">
                        <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">$</span>
                        <Input
                            autoFocus
                            type="number"
                            inputMode="decimal"
                            min="1"
                            step="1"
                            value={draft}
                            onChange={(event) => setDraft(event.target.value)}
                            placeholder="100"
                            aria-label="Monthly spending cap in US dollars"
                            className="h-7 w-32 pl-5 text-xs"
                        />
                    </div>
                    <Button type="submit" disabled={saving} className="h-7 rounded-md px-3 text-[11px] font-medium shadow-none">
                        {saving ? "Saving…" : "Save"}
                    </Button>
                    <Button type="button" variant="ghost" disabled={saving} onClick={() => setEditing(false)} className="h-7 rounded-md px-3 text-[11px] font-medium text-muted-foreground shadow-none">
                        Cancel
                    </Button>
                    {cap !== null && (
                        <Button type="button" variant="ghost" disabled={saving} onClick={() => void save(null)} className="ml-auto h-7 rounded-md px-3 text-[11px] font-medium text-red-600 shadow-none hover:text-red-600 dark:text-red-400">
                            Remove cap
                        </Button>
                    )}
                </form>
            )}

            {!state.canEdit && cap === null && (
                <p className="mt-3 text-[11px] text-muted-foreground">Only owners and admins can set a cap.</p>
            )}
            {error && <p role="alert" className="mt-2 text-[11px] text-red-500">{error}</p>}
        </div>
    );
}

"use client";

import React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getSpendingCap, updateSpendingCap } from "@/app/(app)/[orgSlug]/~/billing/actions";
import { demoSpendingCap } from "@/lib/billing/demo-data";

function money(amount: number): string {
    return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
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
    const [draft, setDraft] = React.useState("");
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);

    React.useEffect(() => {
        setDraft(state?.capUsd != null ? String(state.capUsd) : "");
    }, [state?.capUsd]);

    if (isLoading || !state) return null;

    const cap = state.capUsd;
    const spend = state.spendUsd;
    const percent = cap ? Math.min(100, (spend / cap) * 100) : 0;
    const reached = cap !== null && spend >= cap;

    async function save(next: number | null) {
        setSaving(true);
        setError(null);
        if (demo) {
            // Demo: change the sample data in the browser only.
            queryClient.setQueryData(key, { ...state!, capUsd: next });
            setSaving(false);
            return;
        }
        const result = await updateSpendingCap(orgSlug, next);
        setSaving(false);
        if ("error" in result) {
            setError(result.error);
            return;
        }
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
        <div className="overflow-hidden rounded-lg border border-border/40 bg-muted/20">
            <div className="flex items-center justify-between gap-4 border-b border-border/30 bg-muted/50 px-4 py-3">
                <p className="text-sm font-medium">Organization cap</p>
                <span className="text-[11px] text-muted-foreground">Alerts at 50%, 80% and 100%</span>
            </div>
            <div className="space-y-4 p-4">
                <div>
                    <div className="flex items-baseline justify-between gap-4 text-xs">
                        <span className="text-muted-foreground">Spent this month, beyond included usage</span>
                        <span className="font-mono tabular-nums">
                            {money(spend)}{cap !== null ? <span className="text-muted-foreground"> of {money(cap)}</span> : null}
                        </span>
                    </div>
                    {cap !== null && (
                        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
                            <div
                                className={reached ? "h-full bg-red-500" : percent >= 80 ? "h-full bg-amber-500" : "h-full bg-foreground/70"}
                                style={{ width: `${percent}%` }}
                            />
                        </div>
                    )}
                    <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
                        {reached
                            ? "The cap is reached: paid calls are paused until you raise it or the month ends. Calls on your own provider keys keep working."
                            : cap !== null
                                ? "Paid calls pause when the cap is reached. Calls on your own provider keys keep working."
                                : "No cap set. Set one to stop paid usage at a monthly amount, across every project."}
                    </p>
                </div>

                {state.canEdit ? (
                    <form onSubmit={onSubmit} className="flex flex-wrap items-center gap-2">
                        <div className="relative">
                            <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">$</span>
                            <Input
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
                            {cap === null ? "Set cap" : "Save"}
                        </Button>
                        {cap !== null && (
                            <Button type="button" variant="ghost" disabled={saving} onClick={() => void save(null)} className="h-7 rounded-md px-3 text-[11px] font-medium text-muted-foreground shadow-none">
                                Remove cap
                            </Button>
                        )}
                    </form>
                ) : (
                    <p className="text-[11px] text-muted-foreground">Only owners and admins can change the cap.</p>
                )}
                {error && <p role="alert" className="text-[11px] text-red-500">{error}</p>}
            </div>
        </div>
    );
}

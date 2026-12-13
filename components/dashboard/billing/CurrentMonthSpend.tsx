"use client";

import { useQuery } from "@tanstack/react-query";
import { getCurrentMonthSpend } from "@/app/(app)/[orgSlug]/~/billing/actions";
import { demoMonthSpend } from "@/lib/billing/demo-data";

function money(amount: number): string {
    return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function monthName(period: string, style: "long" | "short" = "long"): string {
    const [year, month] = period.split("-").map(Number);
    return new Date(Date.UTC(year, month - 1, 15)).toLocaleString("en-US", { month: style, timeZone: "UTC" });
}

/**
 * The month's running total: what usage has cost so far, by service, and where
 * the month lands at the current pace. Refreshes every minute while open.
 */
export function CurrentMonthSpend({ orgSlug, demo = false }: { orgSlug: string; demo?: boolean }) {
    const { data: spend } = useQuery({
        queryKey: ["currentMonthSpend", orgSlug, demo],
        queryFn: () => (demo ? demoMonthSpend() : getCurrentMonthSpend(orgSlug)),
        staleTime: 30 * 1000,
        refetchInterval: 60 * 1000,
    });

    if (!spend) return null;

    const month = monthName(spend.period);
    const lastDay = `${monthName(spend.period, "short")} ${spend.daysInMonth}`;
    const max = Math.max(...spend.services.map((s) => s.amountUsd), 0);

    return (
        <section className="grid gap-6 border-t border-border/30 py-9 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-12">
            <div>
                <h2 className="text-sm font-medium">This month</h2>
                <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
                    What usage has cost so far in {month}, updated as you use Cencori.
                </p>
            </div>

            <div className="overflow-hidden rounded-lg border border-border/40 bg-muted/20">
                <div className="grid gap-4 border-b border-border/30 bg-muted/50 px-5 py-5 sm:grid-cols-2">
                    <div>
                        <div className="text-[11px] text-muted-foreground">Usage so far</div>
                        <div className="mt-1 font-mono text-2xl tabular-nums">{money(spend.billableUsd)}</div>
                        {spend.includedUsd > 0 && (
                            <div className="mt-1 text-[11px] text-muted-foreground">
                                {money(spend.totalUsd)} used, {money(spend.includedUsd)} covered by included usage
                            </div>
                        )}
                    </div>
                    <div>
                        <div className="text-[11px] text-muted-foreground">Estimated by {lastDay}</div>
                        <div className="mt-1 font-mono text-2xl tabular-nums text-muted-foreground">
                            {spend.projectedBillableUsd === null ? "—" : money(spend.projectedBillableUsd)}
                        </div>
                        <div className="mt-1 text-[11px] text-muted-foreground">
                            {spend.projectedBillableUsd === null ? "Shown after the month's first day." : "At this month's pace so far."}
                        </div>
                    </div>
                </div>

                {spend.services.length > 0 ? (
                    <table className="w-full text-left text-xs">
                        <thead>
                            <tr className="border-b border-border/30 text-muted-foreground">
                                <th className="px-5 py-2.5 font-normal">Service</th>
                                <th className="hidden px-5 py-2.5 font-normal sm:table-cell" />
                                <th className="px-5 py-2.5 text-right font-normal">Charges</th>
                                <th className="px-5 py-2.5 text-right font-normal">Cost</th>
                            </tr>
                        </thead>
                        <tbody>
                            {spend.services.map((s) => (
                                <tr key={s.service} className="border-b border-border/30 last:border-b-0">
                                    <td className="px-5 py-3">{s.label}</td>
                                    <td className="hidden w-1/3 px-5 py-3 sm:table-cell">
                                        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                                            <div className="h-full bg-foreground/60" style={{ width: `${max ? (s.amountUsd / max) * 100 : 0}%` }} />
                                        </div>
                                    </td>
                                    <td className="px-5 py-3 text-right tabular-nums text-muted-foreground">{s.charges.toLocaleString("en-US")}</td>
                                    <td className="px-5 py-3 text-right font-mono tabular-nums">{money(s.amountUsd)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                ) : (
                    <p className="px-5 py-8 text-center text-xs text-muted-foreground">No paid usage yet this month.</p>
                )}

                <p className="border-t border-border/30 px-5 py-3 text-[11px] leading-5 text-muted-foreground">
                    Paid from your credits as you go{spend.includedAllowanceUsd > 0 ? `, after your ${money(spend.includedAllowanceUsd)} of included usage` : ""}. Calls on your own provider keys cost nothing here. Months run on Lagos time (WAT).
                </p>
            </div>
        </section>
    );
}

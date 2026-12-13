"use client";

import React from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Download } from "lucide-react";
import { cn } from "@/lib/utils";
import { getCurrentPeriodSpend } from "@/app/(app)/[orgSlug]/~/billing/actions";
import { demoPeriodSpend } from "@/lib/billing/demo-data";
import type { CategoryLine, MeterLine, PeriodSpend, SourceLine } from "@/lib/billing/period-spend-view";

function money(amount: number): string {
    return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function quantity(n: number, unit: string): string {
    const value = n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 2)}M`
        : n >= 10_000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`
            : n.toLocaleString("en-US", { maximumFractionDigits: 2 });
    return `${value} ${unit}`;
}

function shortDate(iso: string): string {
    // Periods end at midnight Lagos time; the last day is the one before.
    const lastDay = new Date(new Date(iso).getTime() - 1);
    return lastDay.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "Africa/Lagos" });
}

function dueDate(iso: string): string {
    return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "Africa/Lagos" });
}

type View = "service" | "endpoint" | "project" | "key";

/**
 * The billing period's usage: total spent so far and where it's heading, each
 * category with its meters and their models or apps, or the same usage by API
 * endpoint, project or API key. Refreshes every minute while open.
 */
export function UsageBreakdown({ orgSlug, orgId, demo = false }: { orgSlug: string; orgId: string; demo?: boolean }) {
    const { data: spend } = useQuery({
        queryKey: ["periodSpend", orgSlug, demo],
        queryFn: () => (demo ? demoPeriodSpend() : getCurrentPeriodSpend(orgSlug)),
        staleTime: 30 * 1000,
        refetchInterval: 60 * 1000,
    });
    const [view, setView] = React.useState<View>("service");
    const [hideZero, setHideZero] = React.useState(false);
    const [open, setOpen] = React.useState<Set<string>>(new Set());
    const [csvNote, setCsvNote] = React.useState<string | null>(null);

    // The largest category starts open.
    const firstCategory = spend?.categories[0]?.category;
    React.useEffect(() => {
        if (firstCategory) setOpen((prev) => (prev.size ? prev : new Set([firstCategory])));
    }, [firstCategory]);

    if (!spend) return null;

    const toggle = (key: string) => setOpen((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key); else next.add(key);
        return next;
    });

    return (
        <section className="grid gap-6 border-t border-border/30 py-9 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-12">
            <div>
                <h2 className="text-sm font-medium">Usage breakdown</h2>
                <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
                    What you&apos;ve used this billing period, {shortDate(spend.period.starts)} to {shortDate(spend.period.ends)}, updated as you go.
                </p>
            </div>

            <div className="min-w-0 overflow-hidden rounded-lg border border-border/40 bg-muted/20">
                <Totals spend={spend} />

                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/30 px-4 py-2.5">
                    <div className="flex rounded-md border border-border/50 p-0.5 text-[11px]">
                        {([["service", "By service"], ["endpoint", "By API"], ["project", "By project"], ["key", "By API key"]] as const).map(([value, label]) => (
                            <button
                                key={value}
                                type="button"
                                onClick={() => setView(value)}
                                className={cn(
                                    "rounded px-2.5 py-1 transition-colors",
                                    view === value ? "bg-foreground/10 text-foreground" : "text-muted-foreground hover:text-foreground",
                                )}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                    <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
                        <input type="checkbox" checked={hideZero} onChange={(e) => setHideZero(e.target.checked)} className="size-3 accent-foreground" />
                        Hide $0 lines
                    </label>
                </div>

                {view === "service" ? (
                    <CategoryList categories={spend.categories} hideZero={hideZero} open={open} toggle={toggle} />
                ) : (
                    <SourceList
                        lines={view === "endpoint" ? spend.byEndpoint : view === "project" ? spend.byProject : spend.byApiKey}
                        hideZero={hideZero}
                        mono={view === "endpoint"}
                    />
                )}

                <div className="flex items-center justify-between gap-4 border-t border-border/30 px-4 py-3 text-xs">
                    <span>{spend.planUsd > 0 ? "Pro plan" : "No plan"}</span>
                    <span className="font-mono tabular-nums">{spend.planUsd > 0 ? `${money(spend.planUsd)}/mo` : "—"}</span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/30 px-4 py-3">
                    <p className="text-[11px] leading-5 text-muted-foreground">
                        {spend.postpaid.enabled
                            ? "Included usage first, then your credits, then your card."
                            : `Paid from your credits as you go${spend.includedAllowanceUsd > 0 ? `, after your ${money(spend.includedAllowanceUsd)} of included usage` : ""}.`}{" "}
                        Calls on your own provider keys cost nothing.
                    </p>
                    {demo ? (
                        <button type="button" onClick={() => setCsvNote("Demo: the CSV comes from real usage.")} className="flex items-center gap-1.5 text-[11px] font-medium text-foreground hover:underline">
                            <Download className="size-3" /> Download CSV
                        </button>
                    ) : (
                        <a href={`/api/billing/usage-report?orgId=${encodeURIComponent(orgId)}`} className="flex items-center gap-1.5 text-[11px] font-medium text-foreground hover:underline">
                            <Download className="size-3" /> Download CSV
                        </a>
                    )}
                </div>
                {csvNote && <p className="border-t border-border/30 px-4 py-2 text-[11px] text-muted-foreground">{csvNote}</p>}
            </div>
        </section>
    );
}

function Totals({ spend }: { spend: PeriodSpend }) {
    const due = spend.postpaid.enabled && spend.period.anchored;
    return (
        <div className="grid gap-4 border-b border-border/30 bg-muted/50 px-4 py-4 sm:grid-cols-2">
            <div>
                <div className="text-[11px] text-muted-foreground">Total spent so far</div>
                <div className="mt-1 font-mono text-2xl tabular-nums">{money(spend.spentUsd)}</div>
                {spend.includedUsd > 0 && (
                    <div className="mt-1 text-[11px] text-muted-foreground">
                        {money(spend.totalUsd)} used, {money(spend.includedUsd)} covered by included usage
                    </div>
                )}
            </div>
            <div className="sm:text-right">
                <div className="text-[11px] text-muted-foreground">Estimated by {shortDate(spend.period.ends)}</div>
                <div className="mt-1 font-mono text-2xl tabular-nums text-muted-foreground">
                    {spend.projectedSpentUsd === null ? "—" : money(spend.projectedSpentUsd)}
                </div>
                <div className="mt-1 text-[11px] text-muted-foreground">
                    {due
                        ? `Billed to your card on ${dueDate(spend.period.ends)}`
                        : spend.projectedSpentUsd === null ? "Shown after the period's first day." : "At this period's pace so far."}
                </div>
            </div>
        </div>
    );
}

function CategoryList({ categories, hideZero, open, toggle }: { categories: CategoryLine[]; hideZero: boolean; open: Set<string>; toggle: (key: string) => void }) {
    const shown = categories.filter((c) => !hideZero || c.amountUsd > 0);
    if (!shown.length) return <p className="px-4 py-8 text-center text-xs text-muted-foreground">No usage yet this period.</p>;
    return (
        <ul className="divide-y divide-border/30">
            {shown.map((category) => {
                const isOpen = open.has(category.category);
                const meters = category.meters.filter((m) => !hideZero || m.amountUsd > 0);
                return (
                    <li key={category.category}>
                        <button
                            type="button"
                            onClick={() => toggle(category.category)}
                            aria-expanded={isOpen}
                            className="flex w-full items-center justify-between gap-4 px-4 py-3 text-left hover:bg-muted/30"
                        >
                            <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{category.label}</span>
                            <span className="flex items-center gap-2">
                                <span className="font-mono text-xs tabular-nums">{money(category.amountUsd)}</span>
                                <ChevronDown className={cn("size-3.5 text-muted-foreground transition-transform", isOpen && "rotate-180")} />
                            </span>
                        </button>
                        {isOpen && (
                            <ul className="pb-2">
                                {meters.map((meter) => (
                                    <MeterRow key={meter.meter} meter={meter} hideZero={hideZero} open={open} toggle={toggle} />
                                ))}
                            </ul>
                        )}
                    </li>
                );
            })}
        </ul>
    );
}

function MeterRow({ meter, hideZero, open, toggle }: { meter: MeterLine; hideZero: boolean; open: Set<string>; toggle: (key: string) => void }) {
    const details = meter.details.filter((d) => !hideZero || d.amountUsd > 0);
    const key = `meter:${meter.meter}`;
    const expandable = details.length > 1 || (details.length === 1 && details[0].detail !== meter.label);
    const isOpen = open.has(key);
    return (
        <li>
            <button
                type="button"
                disabled={!expandable}
                onClick={() => toggle(key)}
                aria-expanded={expandable ? isOpen : undefined}
                className={cn("flex w-full items-center justify-between gap-4 py-2 pl-7 pr-4 text-left text-xs", expandable && "hover:bg-muted/30")}
            >
                <span className="flex items-center gap-1.5">
                    {meter.label}
                    {expandable && <ChevronDown className={cn("size-3 text-muted-foreground transition-transform", isOpen && "rotate-180")} />}
                </span>
                <span className="flex items-baseline gap-4">
                    <span className="text-[11px] tabular-nums text-muted-foreground">{quantity(meter.quantity, meter.unit)}</span>
                    <span className="w-20 text-right font-mono tabular-nums">{money(meter.amountUsd)}</span>
                </span>
            </button>
            {expandable && isOpen && (
                <ul>
                    {details.map((d) => (
                        <li key={d.detail} className="flex items-center justify-between gap-4 py-1.5 pl-11 pr-4 text-[11px] text-muted-foreground">
                            <span className="truncate">{d.detail}</span>
                            <span className="flex items-baseline gap-4">
                                <span className="tabular-nums">{quantity(d.quantity, meter.unit)}</span>
                                <span className="w-20 text-right font-mono tabular-nums text-foreground/80">{money(d.amountUsd)}</span>
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </li>
    );
}

function SourceList({ lines, hideZero, mono }: { lines: SourceLine[]; hideZero: boolean; mono: boolean }) {
    const shown = lines.filter((l) => !hideZero || l.amountUsd > 0);
    if (!shown.length) return <p className="px-4 py-8 text-center text-xs text-muted-foreground">No usage yet this period.</p>;
    return (
        <ul className="divide-y divide-border/30">
            {shown.map((line) => (
                <li key={line.id || line.label} className="flex items-center justify-between gap-4 px-4 py-3 text-xs">
                    <span className={cn("truncate", mono && "font-mono text-[11px]")}>{line.label}</span>
                    <span className="flex items-baseline gap-4">
                        <span className="text-[11px] tabular-nums text-muted-foreground">{line.events.toLocaleString("en-US")} calls</span>
                        <span className="w-20 text-right font-mono tabular-nums">{money(line.amountUsd)}</span>
                    </span>
                </li>
            ))}
        </ul>
    );
}

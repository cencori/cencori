"use client";

import React from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { UsageBreakdownSkeleton } from "@/components/dashboard/billing/BillingSkeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getCurrentPeriodSpend } from "@/app/(app)/[orgSlug]/~/billing/actions";
import { demoPeriodSpend } from "@/lib/billing/demo-data";
import { freeUsage, type CategoryLine, type FreeLine, type MeterLine, type PeriodSpend, type SourceLine } from "@/lib/billing/period-spend-view";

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

const VIEWS: ReadonlyArray<readonly [View, string]> = [["service", "By service"], ["endpoint", "By API"], ["project", "By project"], ["key", "By API key"]];

/**
 * The billing period's usage: total spent so far and where it's heading, each
 * category with its meters and their models or apps, or the same usage by API
 * endpoint, project or API key. Refreshes every minute while open.
 */
export function UsageBreakdown({ orgSlug, orgId, demo = false }: { orgSlug: string; orgId: string; demo?: boolean }) {
    const { data: spend, isLoading } = useQuery({
        queryKey: ["periodSpend", orgSlug, demo],
        queryFn: () => (demo ? demoPeriodSpend() : getCurrentPeriodSpend(orgSlug)),
        staleTime: 30 * 1000,
        refetchInterval: 60 * 1000,
    });
    const [view, setView] = React.useState<View>("service");
    const [open, setOpen] = React.useState<Set<string>>(new Set());
    const [csvNote, setCsvNote] = React.useState<string | null>(null);

    // The largest category starts open.
    const firstCategory = spend?.categories[0]?.category;
    React.useEffect(() => {
        if (firstCategory) setOpen((prev) => (prev.size ? prev : new Set([firstCategory])));
    }, [firstCategory]);

    if (isLoading) return <UsageBreakdownSkeleton />;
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

            <div className="min-w-0 space-y-3">
                <div className="overflow-hidden rounded-lg border border-border/40 bg-muted/20">
                    <Totals spend={spend} />

                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/30 px-4 py-2.5">
                        <Select value={view} onValueChange={(value) => setView(value as View)}>
                            <SelectTrigger aria-label="Group usage by" className="h-7 w-36 rounded-md border-border/50 text-[11px] shadow-none">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {VIEWS.map(([value, label]) => (
                                    <SelectItem key={value} value={value} className="text-xs">{label}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>

                    {view === "service" ? (
                        <CategoryList categories={spend.categories} open={open} toggle={toggle} />
                    ) : (
                        <SourceList
                            lines={view === "endpoint" ? spend.byEndpoint : view === "project" ? spend.byProject : spend.byApiKey}
                            mono={view === "endpoint"}
                        />
                    )}

                    <FreeUsage lines={freeUsage(spend.categories)} open={open.has("free")} toggle={() => toggle("free")} />

                    <div className="flex items-center justify-between gap-4 border-t border-border/30 px-4 py-3 text-xs">
                        <span>{spend.planUsd > 0 ? "Pro plan" : "No plan"}</span>
                        <span className="font-mono tabular-nums">{spend.planUsd > 0 ? `${money(spend.planUsd)}/mo` : "—"}</span>
                    </div>
                </div>

                <div className="flex items-center justify-end gap-3">
                    {csvNote && <p className="text-[11px] text-muted-foreground">{csvNote}</p>}
                    {demo ? (
                        <Button onClick={() => setCsvNote("Demo: the CSV comes from real usage.")} className="h-8 rounded-md px-3 text-xs font-medium shadow-none">
                            Download CSV
                        </Button>
                    ) : (
                        <Button asChild className="h-8 rounded-md px-3 text-xs font-medium shadow-none">
                            <a href={`/api/billing/usage-report?orgId=${encodeURIComponent(orgId)}`}>
                                Download CSV
                            </a>
                        </Button>
                    )}
                </div>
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

function CategoryList({ categories, open, toggle }: { categories: CategoryLine[]; open: Set<string>; toggle: (key: string) => void }) {
    const shown = categories.filter((c) => c.amountUsd > 0);
    if (!shown.length) return <p className="px-4 py-8 text-center text-xs text-muted-foreground">No paid usage yet this period.</p>;
    return (
        <ul className="divide-y divide-border/30">
            {shown.map((category) => {
                const isOpen = open.has(category.category);
                const meters = category.meters.filter((m) => m.amountUsd > 0);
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
                                    <MeterRow key={meter.meter} meter={meter} open={open} toggle={toggle} />
                                ))}
                            </ul>
                        )}
                    </li>
                );
            })}
        </ul>
    );
}

function MeterRow({ meter, open, toggle }: { meter: MeterLine; open: Set<string>; toggle: (key: string) => void }) {
    const details = meter.details.filter((d) => d.amountUsd > 0);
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

function SourceList({ lines, mono }: { lines: SourceLine[]; mono: boolean }) {
    const shown = lines.filter((l) => l.amountUsd > 0);
    if (!shown.length) return <p className="px-4 py-8 text-center text-xs text-muted-foreground">No paid usage yet this period.</p>;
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

function FreeUsage({ lines, open, toggle }: { lines: FreeLine[]; open: boolean; toggle: () => void }) {
    if (!lines.length) return null;
    return (
        <div className="border-t border-border/30">
            <button
                type="button"
                onClick={toggle}
                aria-expanded={open}
                className="flex w-full items-center justify-between gap-4 px-4 py-3 text-left hover:bg-muted/30"
            >
                <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Free usage</span>
                <span className="flex items-center gap-2">
                    <span className="font-mono text-xs tabular-nums text-muted-foreground">$0.00</span>
                    <ChevronDown className={cn("size-3.5 text-muted-foreground transition-transform", open && "rotate-180")} />
                </span>
            </button>
            {open && (
                <ul className="pb-2">
                    {lines.map((line, i) => (
                        <li key={`${line.label}:${line.detail ?? ""}:${i}`} className="flex items-center justify-between gap-4 py-1.5 pl-7 pr-4 text-[11px] text-muted-foreground">
                            <span className="truncate">
                                {line.label}
                                {line.detail && <span className="text-muted-foreground/70"> · {line.detail}</span>}
                            </span>
                            <span className="tabular-nums">{quantity(line.quantity, line.unit)}</span>
                        </li>
                    ))}
                </ul>
            )}
            {open && (
                <p className="px-4 pb-3 text-[11px] leading-5 text-muted-foreground/80">
                    Calls on your own provider keys, free models, and agent runs themselves (their model calls are charged above).
                </p>
            )}
        </div>
    );
}

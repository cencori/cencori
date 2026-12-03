"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { StatusBadge, type Run, type Tenant } from "@/components/agents/studio";
import { SettingsModal } from "@/components/agents/settings-layout";
import { cn } from "@/lib/utils";

type RunRow = Run & { started_at?: string | null; completed_at?: string | null };

/** "02 Jan 26 17:41:47", the Logs table's timestamp, for the exact time on hover. */
function exactTime(iso: string): string {
    const date = new Date(iso);
    const day = date.getDate().toString().padStart(2, "0");
    const month = date.toLocaleString("en-US", { month: "short" });
    const year = date.getFullYear().toString().slice(-2);
    const time = date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
    return `${day} ${month} ${year} ${time}`;
}

/** "just now", "5m ago", "3h ago", "2d ago", then the date. */
function ago(iso: string): string {
    const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (seconds < 60) return "just now";
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
    if (seconds < 7 * 86_400) return `${Math.floor(seconds / 86_400)}d ago`;
    return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function duration(run: RunRow): string | null {
    if (!run.started_at || !run.completed_at) return null;
    const ms = new Date(run.completed_at).getTime() - new Date(run.started_at).getTime();
    if (!(ms >= 0)) return null;
    return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
}

const DOT: Record<string, string> = {
    completed: "bg-emerald-500",
    failed: "bg-red-500",
    expired: "bg-red-500",
    running: "bg-sky-500 animate-pulse",
    queued: "bg-muted-foreground/60",
    requires_action: "bg-amber-500",
    cancelled: "bg-muted-foreground/60",
};

/** An agent's runs as a list; a run opens in a modal as the conversation it was. */
export function RunsTable({ runs, tenants }: { runs: RunRow[]; tenants: Tenant[] }) {
    const [openIndex, setOpenIndex] = useState<number | null>(null);
    const tenantName = (id: string | null) => tenants.find((tenant) => tenant.id === id)?.name ?? "Test run";

    if (runs.length === 0) {
        return <p className="rounded-lg bg-border/30 px-5 py-12 text-center text-xs text-muted-foreground">No runs yet. Customer activity appears here.</p>;
    }

    const open = openIndex !== null ? runs[openIndex] ?? null : null;
    const took = open ? duration(open) : null;

    return (
        <>
            <ul className="divide-y divide-background/60 overflow-hidden rounded-lg bg-border/30">
                {runs.map((run, index) => {
                    // A failed run with no prompt on record still says why it failed.
                    const summary = run.prompt ?? run.error ?? "No prompt was kept";
                    return (
                        <li key={run.id}>
                            <button type="button" onClick={() => setOpenIndex(index)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-border/30">
                                <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", DOT[run.status] ?? "bg-muted-foreground/60")} aria-label={run.status.replaceAll("_", " ")} />
                                <span className={cn("min-w-0 flex-1 truncate text-sm", run.prompt ? "text-foreground" : "text-muted-foreground")}>{summary}</span>
                                <span className="hidden max-w-[200px] shrink-0 truncate text-xs text-muted-foreground sm:block">{tenantName(run.tenant_id)}</span>
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        <span className="w-16 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{ago(run.created_at)}</span>
                                    </TooltipTrigger>
                                    <TooltipContent side="left" className="font-mono text-[11px]">{exactTime(run.created_at)}</TooltipContent>
                                </Tooltip>
                            </button>
                        </li>
                    );
                })}
            </ul>

            {open && (
                <SettingsModal
                    open
                    onOpenChange={(next) => { if (!next) setOpenIndex(null); }}
                    wide
                    title={tenantName(open.tenant_id)}
                    description={(
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <StatusBadge status={open.status} />
                            <span className="font-mono">{exactTime(open.created_at)}</span>
                            {took && <span>· took {took}</span>}
                            {open.model && <span className="font-mono">· {open.model}</span>}
                        </span>
                    )}
                    footer={(
                        <>
                            <span className="mr-auto text-[11px] tabular-nums text-muted-foreground">{openIndex! + 1} of {runs.length}</span>
                            <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Newer run" disabled={openIndex === 0} onClick={() => setOpenIndex(openIndex! - 1)}>
                                <ChevronLeft className="h-3.5 w-3.5" />
                            </Button>
                            <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Older run" disabled={openIndex === runs.length - 1} onClick={() => setOpenIndex(openIndex! + 1)}>
                                <ChevronRight className="h-3.5 w-3.5" />
                            </Button>
                        </>
                    )}
                >
                    <div className="max-h-[55vh] space-y-3 overflow-y-auto">
                        <Bubble who="Customer" text={open.prompt} empty="No prompt was kept for this run." side="right" />
                        <Bubble who="Agent" text={open.reply} empty={open.status === "completed" ? "No reply was kept for this run." : "This run didn't produce a reply."} side="left" />
                        {open.error && (
                            <p className="whitespace-pre-wrap break-words rounded-md bg-red-500/10 px-3 py-2 text-xs leading-5 text-red-600 dark:text-red-400">{open.error}</p>
                        )}
                    </div>
                </SettingsModal>
            )}
        </>
    );
}

/** One side of the run: the customer's message on the right, the agent's reply on the left. */
function Bubble({ who, text, empty, side }: { who: string; text?: string | null; empty: string; side: "left" | "right" }) {
    return (
        <div className={cn("flex flex-col gap-1", side === "right" ? "items-end" : "items-start")}>
            <span className="px-1 text-[10px] uppercase tracking-wide text-muted-foreground">{who}</span>
            {text ? (
                <p className={cn("max-w-[85%] whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-sm leading-6", side === "right" ? "bg-foreground text-background" : "bg-border/40 text-foreground")}>{text}</p>
            ) : (
                <p className="px-1 text-xs text-muted-foreground">{empty}</p>
            )}
        </div>
    );
}

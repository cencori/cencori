"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusBadge, type Run, type Tenant } from "@/components/agents/studio";
import { SettingsModal } from "@/components/agents/settings-layout";
import { useAgentWorkspace } from "@/components/agents/AgentWorkspace";
import { cn } from "@/lib/utils";

type RunRow = Run & { started_at?: string | null; completed_at?: string | null };

/** "02 Jan 26 17:41:47", the Logs table's timestamp. */
export function exactTime(iso: string): string {
    const date = new Date(iso);
    const day = date.getDate().toString().padStart(2, "0");
    const month = date.toLocaleString("en-US", { month: "short" });
    const year = date.getFullYear().toString().slice(-2);
    const time = date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
    return `${day} ${month} ${year} ${time}`;
}

function duration(run: RunRow): string | null {
    if (!run.started_at || !run.completed_at) return null;
    const ms = new Date(run.completed_at).getTime() - new Date(run.started_at).getTime();
    if (!(ms >= 0)) return null;
    return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
}

/** Time, customer, status, prompt: the Logs table's columns. */
const COLUMNS = "grid grid-cols-[150px_200px_110px_minmax(0,1fr)] items-center gap-4";

/** An agent's runs under the Logs table's labels; a run opens in a modal as the conversation it was. */
export function RunsTable({ runs, tenants }: { runs: RunRow[]; tenants: Tenant[] }) {
    const { agent } = useAgentWorkspace();
    const [openIndex, setOpenIndex] = useState<number | null>(null);
    const tenantName = (id: string | null) => tenants.find((tenant) => tenant.id === id)?.name ?? "Test run";

    if (runs.length === 0) {
        return <p className="rounded-lg bg-border/30 px-5 py-12 text-center text-xs text-muted-foreground">No runs yet. Customer activity appears here.</p>;
    }

    const open = openIndex !== null ? runs[openIndex] ?? null : null;
    const took = open ? duration(open) : null;

    return (
        <>
            <div className="overflow-x-auto rounded-lg bg-border/30">
                <div className="min-w-[640px]">
                    <div className={cn(COLUMNS, "border-b border-background/60 px-4 py-2 text-[10px] font-medium uppercase tracking-wider text-muted-foreground")}>
                        <span>Time</span>
                        <span>Customer</span>
                        <span>Status</span>
                        <span>Prompt</span>
                    </div>
                    <ul className="divide-y divide-background/60">
                        {runs.map((run, index) => {
                            // A failed run with no prompt on record still says why it failed.
                            const summary = run.prompt ?? run.error ?? "No prompt was kept";
                            return (
                                <li key={run.id}>
                                    <button type="button" onClick={() => setOpenIndex(index)} className={cn(COLUMNS, "w-full px-4 py-2.5 text-left transition-colors hover:bg-border/30")}>
                                        <span className="whitespace-nowrap font-mono text-xs text-muted-foreground">{exactTime(run.created_at)}</span>
                                        <span className="truncate text-xs">{tenantName(run.tenant_id)}</span>
                                        <span><StatusBadge status={run.status} /></span>
                                        <span className={cn("truncate text-xs", run.prompt ? "text-foreground" : "text-muted-foreground")}>{summary}</span>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                </div>
            </div>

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
                        <Bubble who={agent.name} text={open.reply} empty={open.status === "completed" ? "No reply was kept for this run." : "This run didn't produce a reply."} side="left" />
                        {open.error && (
                            <p className="whitespace-pre-wrap break-words rounded-md bg-red-500/10 px-3 py-2 text-xs leading-5 text-red-600 dark:text-red-400">{open.error}</p>
                        )}
                    </div>
                </SettingsModal>
            )}
        </>
    );
}

/** One side of the run: the customer's message in a bubble on the right, the agent's reply as plain text on the left. */
export function Bubble({ who, text, empty, side }: { who: string; text?: string | null; empty: string; side: "left" | "right" }) {
    return (
        <div className={cn("flex flex-col gap-1", side === "right" ? "items-end" : "items-start")}>
            <span className="px-1 text-[10px] uppercase tracking-wide text-muted-foreground">{who}</span>
            {text ? (
                <p className={cn("max-w-[85%] whitespace-pre-wrap break-words text-sm", side === "right" ? "rounded-xl bg-foreground px-3 py-1 leading-6 text-background" : "px-1 leading-6 text-foreground")}>{text}</p>
            ) : (
                <p className="px-1 text-xs text-muted-foreground">{empty}</p>
            )}
        </div>
    );
}

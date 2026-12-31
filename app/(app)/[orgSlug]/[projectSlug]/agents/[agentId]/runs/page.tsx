"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useAgentWorkspace } from "@/components/agents/AgentWorkspace";
import { useAgentConversations, useAgentRuns } from "@/components/agents/useAgentStats";
import { RunsTable } from "@/components/agents/RunsTable";
import { ConversationsTable, ExportConversations } from "@/components/agents/ConversationsTable";
import { Segmented } from "@/components/agents/settings-layout";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const PAGE_SIZE = 20;
const STATUSES = ["completed", "failed", "running", "queued", "requires_action", "cancelled", "expired"];

type View = "conversations" | "runs";

/** This agent's conversations, or every run on its own, newest first, a page at a time. */
export default function AgentRunsPage() {
    const [view, setView] = useState<View>("conversations");
    return (
        <div>
            <header className="mb-6">
                <h1 className="text-base font-medium">Runs</h1>
                <p className="mt-0.5 text-xs text-muted-foreground">
                    {view === "conversations" ? "Every conversation with this agent. Open one to read or export it." : "Every message this agent answered and every API run, one by one."}
                </p>
            </header>
            {view === "conversations" ? <Conversations onView={setView} /> : <Runs onView={setView} />}
        </div>
    );
}

function ViewSwitch({ view, onView }: { view: View; onView: (view: View) => void }) {
    return <Segmented value={view} onChange={onView} options={[{ value: "conversations", label: "Conversations" }, { value: "runs", label: "All runs" }]} />;
}

function Conversations({ onView }: { onView: (view: View) => void }) {
    const { agent, data, projectId } = useAgentWorkspace();
    const [offset, setOffset] = useState(0);
    const { data: page, isLoading, error } = useAgentConversations(projectId, agent.id, { limit: PAGE_SIZE, offset });
    const conversations = page?.conversations ?? [];
    return (
        <>
            <div className="mb-4 flex items-center justify-between gap-3">
                <ViewSwitch view="conversations" onView={onView} />
                <ExportConversations label="Export all" disabled={conversations.length === 0} />
            </div>
            {isLoading ? <Loading /> : error ? <Problem error={error} fallback="Could not load conversations." /> : (
                <ConversationsTable conversations={conversations} tenants={data.tenants} />
            )}
            <Pager offset={offset} count={conversations.length} more={page?.has_more ?? false} onOffset={setOffset} />
        </>
    );
}

function Runs({ onView }: { onView: (view: View) => void }) {
    const { agent, data, projectId } = useAgentWorkspace();
    const [status, setStatus] = useState("all");
    const [offset, setOffset] = useState(0);
    const { data: page, isLoading, error } = useAgentRuns(projectId, agent.id, { limit: PAGE_SIZE, offset, status });
    const runs = page?.runs ?? [];
    return (
        <>
            <div className="mb-4 flex items-center justify-between gap-3">
                <ViewSwitch view="runs" onView={onView} />
                <Select value={status} onValueChange={(value) => { setStatus(value); setOffset(0); }}>
                    <SelectTrigger aria-label="Status" className="h-8 w-[170px] border-0 bg-border/30 text-xs shadow-none hover:bg-border/40 focus:ring-0 data-[state=open]:bg-border/50"><SelectValue /></SelectTrigger>
                    <SelectContent>
                        <SelectItem value="all" className="text-xs">All statuses</SelectItem>
                        {STATUSES.map((item) => <SelectItem key={item} value={item} className="text-xs capitalize">{item.replaceAll("_", " ")}</SelectItem>)}
                    </SelectContent>
                </Select>
            </div>
            {isLoading ? <Loading /> : error ? <Problem error={error} fallback="Could not load runs." /> : <RunsTable runs={runs} tenants={data.tenants} />}
            <Pager offset={offset} count={runs.length} more={runs.length === PAGE_SIZE} onOffset={setOffset} />
        </>
    );
}

function Loading() {
    return <div className="space-y-px overflow-hidden rounded-lg">{Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="h-10 w-full rounded-none" />)}</div>;
}

function Problem({ error, fallback }: { error: unknown; fallback: string }) {
    return <p className="rounded-lg bg-border/30 px-5 py-12 text-center text-xs text-muted-foreground">{error instanceof Error ? error.message : fallback}</p>;
}

function Pager({ offset, count, more, onOffset }: { offset: number; count: number; more: boolean; onOffset: (offset: number) => void }) {
    if (offset === 0 && !more) return null;
    return (
        <div className="mt-3 flex items-center justify-end gap-2 text-[11px] text-muted-foreground">
            {count > 0 && <span className="tabular-nums">{offset + 1}–{offset + count}</span>}
            <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Previous page" disabled={offset === 0} onClick={() => onOffset(Math.max(0, offset - PAGE_SIZE))}>
                <ChevronLeft className="h-3.5 w-3.5" />
            </Button>
            <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Next page" disabled={!more} onClick={() => onOffset(offset + PAGE_SIZE)}>
                <ChevronRight className="h-3.5 w-3.5" />
            </Button>
        </div>
    );
}

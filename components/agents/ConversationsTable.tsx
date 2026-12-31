"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { StatusBadge, type Tenant } from "@/components/agents/studio";
import { SettingsModal } from "@/components/agents/settings-layout";
import { useAgentWorkspace } from "@/components/agents/AgentWorkspace";
import { Bubble, exactTime } from "@/components/agents/RunsTable";
import { downloadConversations, useAgentConversation, type AgentConversationRow } from "@/components/agents/useAgentStats";
import { SESSION_SOURCE_LABELS, type SessionSource } from "@/lib/sessions/observability";
import { cn } from "@/lib/utils";

/** Last active, conversation, customer, messages, what it opened with. */
const COLUMNS = "grid grid-cols-[150px_80px_180px_110px_minmax(0,1fr)] items-center gap-4";

const messageCount = (count: number) => `${count} ${count === 1 ? "message" : "messages"}`;

/** An agent's conversations, a row each; one opens in a modal with every message in it. */
export function ConversationsTable({ conversations, tenants }: { conversations: AgentConversationRow[]; tenants: Tenant[] }) {
    const { agent, projectId } = useAgentWorkspace();
    const [openId, setOpenId] = useState<string | null>(null);
    const thread = useAgentConversation(projectId, agent.id, openId);

    const customer = (conversation: AgentConversationRow) => conversation.preview
        ? "Preview"
        : tenants.find((tenant) => tenant.id === conversation.tenant_id)?.name ?? SESSION_SOURCE_LABELS[conversation.source as SessionSource] ?? "Customer";

    if (conversations.length === 0) {
        return <p className="rounded-lg bg-border/30 px-5 py-12 text-center text-xs text-muted-foreground">No conversations yet. Customer activity appears here.</p>;
    }

    // Kept by id, so a refresh that reorders the list doesn't swap the open conversation.
    const openIndex = conversations.findIndex((conversation) => conversation.id === openId);
    const open = conversations[openIndex] ?? null;
    const turns = thread.data?.turns ?? [];

    return (
        <>
            <div className="overflow-x-auto rounded-lg bg-border/30">
                <div className="min-w-[760px]">
                    <div className={cn(COLUMNS, "border-b border-background/60 px-4 py-2 text-[10px] font-medium uppercase tracking-wider text-muted-foreground")}>
                        <span>Last active</span>
                        <span>ID</span>
                        <span>Customer</span>
                        <span>Messages</span>
                        <span>Started with</span>
                    </div>
                    <ul className="divide-y divide-background/60">
                        {conversations.map((conversation) => (
                            <li key={conversation.id}>
                                <button type="button" onClick={() => setOpenId(conversation.id)} className={cn(COLUMNS, "w-full px-4 py-2.5 text-left transition-colors hover:bg-border/30")}>
                                    <span className="whitespace-nowrap font-mono text-xs text-muted-foreground">{exactTime(conversation.updated_at)}</span>
                                    <span className="font-mono text-xs text-muted-foreground">{conversation.id.slice(0, 8)}</span>
                                    <span className="truncate text-xs">{customer(conversation)}</span>
                                    <span className="flex items-center gap-2 text-xs tabular-nums">
                                        {conversation.turns}
                                        {conversation.failed > 0 && <StatusBadge status="failed" label={`${conversation.failed} failed`} />}
                                    </span>
                                    <span className={cn("truncate text-xs", conversation.first_message ? "text-foreground" : "text-muted-foreground")}>{conversation.first_message ?? "No text was kept"}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                </div>
            </div>

            {open && (
                <SettingsModal
                    open
                    onOpenChange={(next) => { if (!next) setOpenId(null); }}
                    wide
                    title={customer(open)}
                    description={(
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span>{messageCount(open.turns)}</span>
                            <span className="font-mono">· {exactTime(open.created_at)}</span>
                            <span className="select-all break-all font-mono">· {open.id}</span>
                        </span>
                    )}
                    footer={(
                        <>
                            <span className="mr-auto flex items-center gap-1 text-[11px] tabular-nums text-muted-foreground">
                                <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Newer conversation" disabled={openIndex === 0} onClick={() => setOpenId(conversations[openIndex - 1].id)}>
                                    <ChevronLeft className="h-3.5 w-3.5" />
                                </Button>
                                {openIndex + 1} of {conversations.length}
                                <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Older conversation" disabled={openIndex === conversations.length - 1} onClick={() => setOpenId(conversations[openIndex + 1].id)}>
                                    <ChevronRight className="h-3.5 w-3.5" />
                                </Button>
                            </span>
                            <ExportConversations label="Export" sessionId={open.id} />
                        </>
                    )}
                >
                    <div className="max-h-[55vh] space-y-4 overflow-y-auto">
                        {thread.isLoading ? (
                            <><Skeleton className="ml-auto h-8 w-1/2" /><Skeleton className="h-16 w-3/4" /></>
                        ) : thread.error ? (
                            <p className="py-8 text-center text-xs text-muted-foreground">{thread.error instanceof Error ? thread.error.message : "Could not load this conversation."}</p>
                        ) : turns.map((turn) => (
                            <div key={`${turn.turn}-${turn.at}`} className="space-y-3">
                                {turn.prompt && <Bubble who="Customer" text={turn.prompt} empty="" side="right" />}
                                {turn.reply && <Bubble who={agent.name} text={turn.reply} empty="" side="left" />}
                                {turn.error && <p className="whitespace-pre-wrap break-words rounded-md bg-red-500/10 px-3 py-2 text-xs leading-5 text-red-600 dark:text-red-400">{turn.error}</p>}
                                {!turn.prompt && !turn.reply && !turn.error && <p className="px-1 text-xs text-muted-foreground">{turn.status === "paused" ? "Waiting on an action." : "No text was kept for this message."}</p>}
                            </div>
                        ))}
                    </div>
                </SettingsModal>
            )}
        </>
    );
}

/** Save one conversation, or all of them: JSONL for training and evals, CSV to read. */
export function ExportConversations({ label, sessionId, disabled }: { label: string; sessionId?: string; disabled?: boolean }) {
    const { agent, projectId } = useAgentWorkspace();
    const [busy, setBusy] = useState(false);
    const save = async (format: "jsonl" | "csv") => {
        setBusy(true);
        try {
            await downloadConversations(projectId, agent.id, format, sessionId);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : "We could not export these conversations.");
        } finally {
            setBusy(false);
        }
    };
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button size="sm" className="h-7 gap-1.5 text-xs" disabled={disabled || busy}>
                    {busy ? <Spinner className="h-3.5 w-3.5" /> : <Download className="h-3.5 w-3.5" />}
                    {label}
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <DropdownMenuItem className="text-xs" onSelect={() => void save("jsonl")}>JSONL, for training and evals</DropdownMenuItem>
                <DropdownMenuItem className="text-xs" onSelect={() => void save("csv")}>CSV, for a spreadsheet</DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

"use client";

import { useQuery } from "@tanstack/react-query";

export interface AgentStats {
    days: number;
    totals: {
        runs: number;
        failed: number;
        successRate: number | null;
        avgDurationMs: number | null;
        costUsd: number;
        tokens: number;
        customers: number;
    };
    daily: { date: string; runs: number; completed: number; failed: number; costUsd: number; tokens: number; avgDurationMs: number }[];
    truncated: boolean;
}

export function useAgentStats(projectId: string, agentId: string, days: string) {
    return useQuery({
        queryKey: ["agentStats", projectId, agentId, days],
        queryFn: async (): Promise<AgentStats> => {
            const response = await fetch(`/api/projects/${projectId}/embedded-agents/${encodeURIComponent(agentId)}/stats?days=${days}`);
            if (!response.ok) {
                const body = await response.json().catch(() => null);
                throw new Error(body?.error || "We could not load this agent's activity.");
            }
            return response.json();
        },
        staleTime: 30_000,
        placeholderData: (previous) => previous,
    });
}

export interface AgentRun {
    id: string;
    agent_id: string;
    tenant_id: string | null;
    status: string;
    error: string | null;
    started_at: string | null;
    completed_at: string | null;
    created_at: string;
    /** An API run, or one conversation turn (widget, share link, Sessions API). */
    kind?: "api" | "conversation";
    /** What the customer asked, and what the agent answered. Null when the project doesn't keep prompts. */
    prompt?: string | null;
    reply?: string | null;
    model?: string | null;
}

/** A page of one agent's runs, newest first. */
export function useAgentRuns(projectId: string, agentId: string, options: { limit: number; offset?: number; status?: string }) {
    const { limit, offset = 0, status = "all" } = options;
    return useQuery({
        queryKey: ["agentRuns", projectId, agentId, limit, offset, status],
        queryFn: async (): Promise<{ runs: AgentRun[] }> => {
            const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
            if (status !== "all") params.set("status", status);
            const response = await fetch(`/api/projects/${projectId}/embedded-agents/${encodeURIComponent(agentId)}/runs?${params}`);
            if (!response.ok) {
                const body = await response.json().catch(() => null);
                throw new Error(body?.error || "We could not load this agent's runs.");
            }
            return response.json();
        },
        staleTime: 15_000,
        placeholderData: (previous) => previous,
    });
}

/** One conversation: every turn of a session. */
export interface AgentConversationRow {
    id: string;
    tenant_id: string | null;
    source: string;
    preview: boolean;
    turns: number;
    failed: number;
    first_message: string | null;
    created_at: string;
    updated_at: string;
}

export interface AgentConversationTurn {
    turn: number;
    at: string;
    status: string;
    prompt: string | null;
    reply: string | null;
    error: string | null;
    model: string | null;
}

async function readJson<T>(url: string, fallback: string): Promise<T> {
    const response = await fetch(url);
    if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || fallback);
    }
    return response.json();
}

const conversationsUrl = (projectId: string, agentId: string) => `/api/projects/${projectId}/embedded-agents/${encodeURIComponent(agentId)}/conversations`;

/** A page of one agent's conversations, latest first. */
export function useAgentConversations(projectId: string, agentId: string, options: { limit: number; offset?: number; enabled?: boolean }) {
    const { limit, offset = 0, enabled = true } = options;
    return useQuery({
        queryKey: ["agentConversations", projectId, agentId, limit, offset],
        queryFn: () => readJson<{ conversations: AgentConversationRow[]; has_more: boolean }>(
            `${conversationsUrl(projectId, agentId)}?limit=${limit}&offset=${offset}`, "We could not load this agent's conversations."),
        enabled,
        staleTime: 15_000,
        placeholderData: (previous) => previous,
    });
}

/** Every message of one conversation. */
export function useAgentConversation(projectId: string, agentId: string, sessionId: string | null) {
    return useQuery({
        queryKey: ["agentConversation", projectId, agentId, sessionId],
        queryFn: () => readJson<{ turns: AgentConversationTurn[] }>(`${conversationsUrl(projectId, agentId)}/${sessionId}`, "We could not load this conversation."),
        enabled: !!sessionId,
        staleTime: 15_000,
    });
}

/** Save one conversation, or all of them, as a file. Throws with the reason when there is nothing to save. */
export async function downloadConversations(projectId: string, agentId: string, format: "jsonl" | "csv", sessionId?: string): Promise<void> {
    const params = new URLSearchParams({ format, ...(sessionId ? { session_id: sessionId } : {}) });
    const response = await fetch(`${conversationsUrl(projectId, agentId)}/export?${params}`);
    if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || "We could not export these conversations.");
    }
    const blob = await response.blob();
    if (blob.size === 0) throw new Error("Nothing to export: no message here has an answer with its text kept.");
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = response.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/)?.[1] ?? `conversations.${format}`;
    link.click();
    URL.revokeObjectURL(url);
}

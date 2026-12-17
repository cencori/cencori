/**
 * Runs that wait. When the model calls a tool a person must approve, or one
 * of the caller's own tools (lib/embedded/run-client-tools.ts), the run stops
 * in requires_action instead of failing. Each call is an action
 * (action.required); the run's place (messages so far, the calls, totals) is
 * kept in embedded_run_pauses. When every call is answered (approved and run,
 * a result posted, rejected, or 24 hours pass) the run carries on from there
 * (resumeRunIfReady in lib/embedded/run-execution.ts).
 */
import { checkToolResult, reportFlaggedToolResult, wrapUntrusted, type ToolResultVerdict } from '@/lib/safety/tool-result-injection';

/** How long a run waits for its calls to be answered. Actions expire at the same time. */
export const RUN_PAUSE_TTL_MS = 24 * 3600 * 1000;

export interface PendingCall {
    action_id: string;
    /** The model's id for the call, which the tool message answers. */
    tool_call_id: string;
    tool: string;
    arguments: string;
    /** 'cencori': approving it runs it here. 'client': the caller runs it and posts the output. */
    runs_on: 'cencori' | 'client';
    /** One of the agent's own tools (webhook or system), run here once approved. */
    agent_tool?: boolean;
}

export interface RunTotals { prompt: number; completion: number; providerCost: number; charge: number }
export const ZERO_TOTALS: RunTotals = { prompt: 0, completion: 0, providerCost: 0, charge: 0 };

export type ExecutedToolCall = { tool: string; status: 'executed' | 'failed'; action_id: string };

export interface RunPauseState {
    v: 1;
    /** Everything the model has seen, up to and including the calls it is waiting on. */
    messages: unknown[];
    pending: PendingCall[];
    iteration: number;
    /** The next billing segment: each stretch of model calls is charged when it ends. */
    segment: number;
    executed_tool_calls: ExecutedToolCall[];
    citations: Array<{ chunk_id: string; source_id: string; score: number }>;
    totals: RunTotals;
}

export interface ActionAnswer {
    id: string;
    status: string;
    result: Record<string, unknown> | null;
    error: string | null;
}

/** An action is answered once nothing more will happen to it. Approved with a result: approved and nothing for Cencori to run (an agent tool, run on resume). */
export function actionAnswered(a: ActionAnswer | undefined): boolean {
    if (!a) return true;
    if (['executed', 'failed', 'rejected', 'expired'].includes(a.status)) return true;
    return a.status === 'approved' && a.result !== null;
}

export function addTotals(a: RunTotals, b: { totalPrompt: number; totalCompletion: number; totalProviderCost: number; totalCharge: number }): RunTotals {
    return {
        prompt: a.prompt + b.totalPrompt,
        completion: a.completion + b.totalCompletion,
        providerCost: a.providerCost + b.totalProviderCost,
        charge: a.charge + b.totalCharge,
    };
}

/**
 * What the model is told about a call it was waiting on. `runHere` means
 * approved and Cencori runs it now (one of the agent's own tools).
 */
export function answerFor(
    call: PendingCall,
    a: ActionAnswer | undefined,
    source?: { projectId: string; agentId?: string | null; runId: string },
): { content: string; status: 'executed' | 'failed'; runHere?: true; flagged?: ToolResultVerdict } {
    const status = a?.status ?? 'expired';
    if (status === 'executed') {
        const result = a?.result ?? {};
        // Tool results are outside text (web pages, emails, job ads, API replies): fence off what looks like injected instructions.
        const raw = call.runs_on === 'client' ? result.output : (result.output ?? result);
        const output = call.runs_on === 'client'
            ? (typeof raw === 'string' ? raw : JSON.stringify(raw ?? null)).slice(0, 100_000)
            : JSON.stringify(raw ?? null).slice(0, 8000);
        const verdict = checkToolResult(call.action_id, output);
        if (!verdict.flagged) return { content: output, status: 'executed' };
        if (source) reportFlaggedToolResult(verdict, output, { ...source, tool: call.tool, actionId: call.action_id, surface: 'run' });
        return { content: wrapUntrusted(output), status: 'executed', flagged: verdict };
    }
    if (status === 'approved' && call.agent_tool) return { content: '', status: 'executed', runHere: true };
    if (status === 'approved') return { content: `Tool '${call.tool}' was approved.`, status: 'executed' };
    if (status === 'rejected') {
        const reason = a?.error ? ` Reason: ${a.error.slice(0, 500)}` : '';
        return { content: `A person declined this call to '${call.tool}', so it was not run.${reason}`, status: 'failed' };
    }
    if (status === 'failed') return { content: `Tool '${call.tool}' failed: ${(a?.error ?? 'unknown error').slice(0, 500)}`, status: 'failed' };
    return { content: `No one answered this call to '${call.tool}' in time, so it was not run.`, status: 'failed' };
}

/** The calls as the caller sees them (webhook, run output while waiting). */
export function requiredActions(pending: PendingCall[]) {
    return pending.map((p) => {
        let args: unknown = p.arguments;
        try { args = JSON.parse(p.arguments || '{}'); } catch { /* sent as text */ }
        return { action_id: p.action_id, tool: p.tool, arguments: args, runs_on: p.runs_on };
    });
}

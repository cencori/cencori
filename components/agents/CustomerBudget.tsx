"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { modalSurface } from "@/components/agents/settings-layout";
import { postStudioAction, studioQueryKey } from "@/components/agents/studio";

/*
 * Each customer's spend budget for one agent (lib/embedded/budgets.ts). The
 * budget is checked before every run, conversation turn and tool step; when
 * it's reached the customer is paused, or only their new requests refused.
 */

export type CustomerBudget = {
    tenant_id: string;
    scope: "installation" | "tenant";
    paused: boolean;
    budget: { max_spend_usd: number; window: "rolling" | "calendar_month"; window_days?: number; action: "pause" | "alert" } | null;
    spent: number | null;
    since: string | null;
};

const budgetsKey = (projectId: string, agentId: string) => ["agentBudgets", projectId, agentId] as const;

export function useCustomerBudgets(projectId: string, agentId: string) {
    return useQuery<Map<string, CustomerBudget>>({
        queryKey: budgetsKey(projectId, agentId),
        staleTime: 30_000,
        queryFn: async () => {
            const response = await fetch(`/api/projects/${projectId}/embedded-agents/studio?part=budgets&agent_id=${encodeURIComponent(agentId)}`);
            if (!response.ok) throw new Error("Couldn't load budgets.");
            const body = (await response.json()) as { budgets: CustomerBudget[] };
            return new Map(body.budgets.map((item) => [item.tenant_id, item] as const));
        },
    });
}

const usd = (value: number) => `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function windowLabel(budget: NonNullable<CustomerBudget["budget"]>) {
    return budget.window === "calendar_month" ? "this month" : `last ${budget.window_days ?? 30} days`;
}

/** What the Budget column shows for one customer. */
export function BudgetSummary({ item, onEdit, canEdit }: { item: CustomerBudget | undefined; onEdit: () => void; canEdit: boolean }) {
    const budget = item?.budget ?? null;
    const reached = !!budget && item?.spent != null && item.spent >= budget.max_spend_usd;
    const label = !budget ? "No limit" : `${item?.spent == null ? "—" : usd(item.spent)} of ${usd(budget.max_spend_usd)}`;
    const content = (
        <span className="inline-flex flex-col items-end leading-tight">
            <span className={reached ? "text-amber-500" : budget ? "" : "text-muted-foreground"}>{label}</span>
            {budget && (
                <span className="text-[10px] text-muted-foreground">
                    {item?.paused ? "Paused" : reached && budget.action === "alert" ? "Refusing requests" : windowLabel(budget)}
                </span>
            )}
        </span>
    );
    if (!canEdit || !item) return <span className="text-xs">{content}</span>;
    return (
        <button type="button" onClick={onEdit} className="rounded px-1.5 py-0.5 text-xs transition-colors hover:bg-muted">
            {content}
        </button>
    );
}

type Form = { amount: string; window: "calendar_month" | "rolling"; days: string; action: "pause" | "alert" };

export type BudgetSavePayload = {
    tenant_id: string;
    budget: { max_spend_usd: number; window: "calendar_month" | "rolling"; window_days: number; action: "pause" | "alert" } | null;
    resume: boolean;
};

/**
 * Set, change or remove one customer's budget for this agent. Saves through
 * the agent studio unless `save` is given (the organization's Cost control
 * page saves through its own action); `save` throws with a message to show.
 */
export function CustomerBudgetDialog({
    projectId,
    agentId,
    customerName,
    item,
    open,
    onOpenChange,
    save: saveWith,
}: {
    projectId: string;
    agentId: string;
    customerName: string;
    item: CustomerBudget | null;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    save?: (payload: BudgetSavePayload) => Promise<void>;
}) {
    const queryClient = useQueryClient();
    const [form, setForm] = useState<Form>({ amount: "", window: "calendar_month", days: "30", action: "pause" });
    const [saving, setSaving] = useState<"save" | "remove" | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!open) return;
        const budget = item?.budget;
        setForm({
            amount: budget ? String(budget.max_spend_usd) : "",
            window: budget?.window ?? "calendar_month",
            days: String(budget?.window_days ?? 30),
            action: budget?.action ?? "pause",
        });
        setError(null);
    }, [open, item]);

    const paused = !!item?.paused;

    const save = async (remove: boolean) => {
        if (!item) return;
        setSaving(remove ? "remove" : "save");
        setError(null);
        try {
            const payload: BudgetSavePayload = {
                tenant_id: item.tenant_id,
                budget: remove ? null : {
                    max_spend_usd: Number(form.amount),
                    window: form.window,
                    window_days: Number(form.days),
                    action: form.action,
                },
                resume: paused,
            };
            if (saveWith) {
                await saveWith(payload);
            } else {
                await postStudioAction(projectId, "set_budget", { agent_id: agentId, ...payload });
                await queryClient.invalidateQueries({ queryKey: studioQueryKey(projectId) });
            }
            await queryClient.invalidateQueries({ queryKey: budgetsKey(projectId, agentId) });
            toast.success(remove ? "Budget removed" : "Budget saved", {
                description: paused ? `${customerName} can use the agent again.` : undefined,
            });
            onOpenChange(false);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "That didn't work. Try again.");
        } finally {
            setSaving(null);
        }
    };

    const amountOk = Number(form.amount) > 0;
    const fieldClass = "w-full rounded-md bg-border/30 px-3 py-2 text-sm outline-none transition-colors focus:bg-border/50 focus-visible:ring-0";
    const triggerClass = "h-9 w-full border-0 bg-border/30 text-sm shadow-none hover:bg-border/40 focus:ring-0 data-[state=open]:bg-border/50";

    return (
        <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }}>
            <DialogContent className={`${modalSurface} sm:max-w-[440px]`}>
                <DialogHeader>
                    <DialogTitle className="text-base font-medium">Budget for {customerName}</DialogTitle>
                    <DialogDescription className="text-xs leading-5">
                        The most this customer&apos;s use of the agent can cost you. It&apos;s checked before every run, message and tool call.
                    </DialogDescription>
                </DialogHeader>

                {paused && (
                    <p className="rounded-md border border-amber-500/25 px-3 py-2 text-xs text-amber-500">
                        This customer was paused when they reached their budget. Saving resumes them.
                    </p>
                )}

                <label className="block">
                    <span className="mb-1.5 block text-xs">Budget (USD)</span>
                    <input
                        inputMode="decimal"
                        placeholder="25.00"
                        value={form.amount}
                        onChange={(event) => setForm((current) => ({ ...current, amount: event.target.value.replace(/[^0-9.]/g, "") }))}
                        autoFocus
                        className={fieldClass}
                    />
                </label>

                <div className="grid grid-cols-2 gap-3">
                    <label className="block">
                        <span className="mb-1.5 block text-xs">Resets</span>
                        <Select value={form.window} onValueChange={(window) => setForm((current) => ({ ...current, window: window as Form["window"] }))}>
                            <SelectTrigger aria-label="Budget window" className={triggerClass}><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="calendar_month" className="text-sm">Every month</SelectItem>
                                <SelectItem value="rolling" className="text-sm">Over the last…</SelectItem>
                            </SelectContent>
                        </Select>
                    </label>
                    {form.window === "rolling" ? (
                        <label className="block">
                            <span className="mb-1.5 block text-xs">Days</span>
                            <input
                                inputMode="numeric"
                                value={form.days}
                                onChange={(event) => setForm((current) => ({ ...current, days: event.target.value.replace(/\D/g, "") }))}
                                className={fieldClass}
                            />
                        </label>
                    ) : (
                        <p className="self-end pb-2 text-[11px] text-muted-foreground">On the 1st, UTC.</p>
                    )}
                </div>

                <label className="block">
                    <span className="mb-1.5 block text-xs">When it&apos;s reached</span>
                    <Select value={form.action} onValueChange={(action) => setForm((current) => ({ ...current, action: action as Form["action"] }))}>
                        <SelectTrigger aria-label="When the budget is reached" className={triggerClass}><SelectValue /></SelectTrigger>
                        <SelectContent>
                            <SelectItem value="pause" className="text-sm">Pause the customer until you resume them</SelectItem>
                            <SelectItem value="alert" className="text-sm">Refuse requests until the budget resets</SelectItem>
                        </SelectContent>
                    </Select>
                </label>

                {error && <p role="alert" className="text-xs text-destructive">{error}</p>}

                <div className="flex items-center justify-between gap-3 pt-1">
                    {item?.budget ? (
                        <Button variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground" onClick={() => void save(true)} disabled={!!saving}>
                            {saving === "remove" && <Spinner className="mr-1.5 h-3 w-3 animate-spin" />}
                            Remove budget
                        </Button>
                    ) : <span />}
                    <div className="flex gap-3">
                        <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => onOpenChange(false)} disabled={!!saving}>Cancel</Button>
                        <Button size="sm" className="h-7 gap-1.5 text-xs" onClick={() => void save(false)} disabled={!amountOk || !!saving}>
                            {saving === "save" && <Spinner className="h-3 w-3 animate-spin" />}
                            {paused ? "Save and resume" : "Save budget"}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

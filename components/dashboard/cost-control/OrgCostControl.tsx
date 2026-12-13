"use client";

import React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { getMainSiteUrl } from "@/lib/main-site-url";
import { OrgSpendingCap } from "@/components/dashboard/billing/OrgSpendingCap";
import { CustomerBudgetDialog, type BudgetSavePayload } from "@/components/agents/CustomerBudget";
import {
    getCostControl,
    updateAgentCustomerBudget,
    updateProjectLimits,
    type AgentCustomerBudget,
    type ProjectCostControl,
    type RatePlanSummary,
} from "@/app/(app)/[orgSlug]/~/cost-control/actions";

/*
 * Every spend limit in the organization, level by level: the organization
 * cap, each project's budget and cap, and inside each project its users'
 * rate plans and its agents' customer budgets. Same levels as /cost-control
 * and docs/platform/cost-control. Owners and admins edit; members view.
 */

const money = (amount: number) => `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const maybeMoney = (amount: number | null) => (amount === null ? "Not set" : money(amount));
const compact = (value: number) => value.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 });

function Section({ title, description, children }: { title: string; description: React.ReactNode; children: React.ReactNode }) {
    return (
        <section className="grid gap-6 border-t border-border/30 py-9 first:border-t-0 first:pt-2 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-12">
            <div>
                <h2 className="text-sm font-medium">{title}</h2>
                <p className="mt-1.5 text-xs leading-5 text-muted-foreground">{description}</p>
            </div>
            <div className="min-w-0 space-y-4">{children}</div>
        </section>
    );
}

function projectStatus(project: ProjectCostControl) {
    if (project.spendCap !== null && project.enforceSpendCap && project.currentSpend >= project.spendCap) {
        return { label: "Stopped", tone: "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400" };
    }
    if (project.monthlyBudget !== null && project.currentSpend >= project.monthlyBudget) {
        return { label: "Over budget", tone: "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400" };
    }
    return null;
}

function attentionCount(project: ProjectCostControl) {
    return project.agentBudgets.filter((item) => item.paused || (item.budget && item.spent !== null && item.spent >= item.budget.max_spend_usd)).length;
}

export function OrgCostControl({ orgSlug }: { orgSlug: string }) {
    const queryClient = useQueryClient();
    const key = ["orgCostControl", orgSlug];
    const { data, isLoading } = useQuery({ queryKey: key, queryFn: () => getCostControl(orgSlug), staleTime: 30_000 });
    const [open, setOpen] = React.useState<Set<string>>(new Set());
    const [editingProject, setEditingProject] = React.useState<ProjectCostControl | null>(null);
    const [editingBudget, setEditingBudget] = React.useState<{ project: ProjectCostControl; item: AgentCustomerBudget } | null>(null);

    const refresh = () => queryClient.invalidateQueries({ queryKey: key });
    const toggle = (id: string) => setOpen((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });

    return (
        <main className="mx-auto w-full max-w-[1180px] px-0 pb-6 pt-0 sm:px-6 sm:pt-4 lg:px-8 lg:pt-6">
            <header className="mb-6">
                <h1 className="text-base font-medium">Cost control</h1>
                <p className="mt-0.5 max-w-[70ch] text-xs text-muted-foreground">
                    Every spending limit in this organization. Each one is checked on its own, and whichever is reached first stops the spend.{" "}
                    <a className="underline underline-offset-2 hover:text-foreground" href={getMainSiteUrl("/docs/platform/cost-control")} target="_blank" rel="noreferrer">
                        How limits work
                    </a>
                </p>
            </header>

            <Section title="Organization" description="One cap on what the organization pays for usage each billing period, across every project. Calls on your own provider keys keep working when it's reached.">
                <OrgSpendingCap orgSlug={orgSlug} />
            </Section>

            <Section
                title="Projects"
                description={<>Each project&apos;s monthly budget (alerts at 50, 80 and 100%) and spend cap. Open a project to see its customers&apos; limits.</>}
            >
                {isLoading || !data ? (
                    <Skeleton className="h-40 w-full rounded-lg" />
                ) : data.projects.length === 0 ? (
                    <p className="rounded-lg border border-border/40 bg-muted/20 px-4 py-10 text-center text-sm text-muted-foreground">Create a project to set spend limits.</p>
                ) : (
                    <div className="min-w-0 overflow-hidden rounded-lg border border-border/40 bg-muted/20">
                        <div className="overflow-x-auto">
                            <table className="w-full min-w-[760px] text-left text-xs">
                                <thead>
                                    <tr className="border-b border-border/30 bg-muted/50 text-muted-foreground">
                                        <th className="px-4 py-2.5 font-normal">Project</th>
                                        <th className="px-4 py-2.5 text-right font-normal">Spent this month</th>
                                        <th className="px-4 py-2.5 text-right font-normal">Budget</th>
                                        <th className="px-4 py-2.5 text-right font-normal">Spend cap</th>
                                        <th className="px-4 py-2.5 text-right font-normal">Customers</th>
                                        <th className="w-20 px-4 py-2.5" />
                                    </tr>
                                </thead>
                                <tbody>
                                    {data.projects.map((project) => {
                                        const expanded = open.has(project.id);
                                        const status = projectStatus(project);
                                        const attention = attentionCount(project);
                                        return (
                                            <React.Fragment key={project.id}>
                                                <tr className={cn("border-b border-border/30 hover:bg-muted/30", expanded && "bg-muted/30")}>
                                                    <td className="px-4 py-3">
                                                        <button type="button" onClick={() => toggle(project.id)} className="flex items-center gap-2 text-left" aria-expanded={expanded}>
                                                            <ChevronRight className={cn("size-3.5 text-muted-foreground transition-transform", expanded && "rotate-90")} />
                                                            <span>
                                                                <span className="font-medium">{project.name}</span>
                                                                {status && <span className={cn("ml-2 rounded border px-1.5 py-px text-[10px]", status.tone)}>{status.label}</span>}
                                                            </span>
                                                        </button>
                                                    </td>
                                                    <td className="px-4 py-3 text-right tabular-nums">{money(project.currentSpend)}</td>
                                                    <td className="px-4 py-3 text-right tabular-nums text-muted-foreground">{maybeMoney(project.monthlyBudget)}</td>
                                                    <td className="px-4 py-3 text-right">
                                                        <div className="tabular-nums text-muted-foreground">{maybeMoney(project.spendCap)}</div>
                                                        {project.spendCap !== null && (
                                                            <div className={cn("mt-0.5 text-[11px]", project.enforceSpendCap ? "text-red-600 dark:text-red-400" : "text-muted-foreground")}>
                                                                {project.enforceSpendCap ? "Hard stop" : "Alerts only"}
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td className="px-4 py-3 text-right text-muted-foreground">
                                                        {project.agentBudgets.length + project.ratePlans.length === 0 ? (
                                                            "No limits"
                                                        ) : (
                                                            <span>
                                                                {project.ratePlans.length > 0 && `${project.ratePlans.length} plan${project.ratePlans.length === 1 ? "" : "s"}`}
                                                                {project.ratePlans.length > 0 && project.agentBudgets.length > 0 && " · "}
                                                                {project.agentBudgets.length > 0 && `${project.agentBudgets.length} budget${project.agentBudgets.length === 1 ? "" : "s"}`}
                                                                {attention > 0 && <span className="ml-1.5 text-amber-600 dark:text-amber-400">({attention} need attention)</span>}
                                                            </span>
                                                        )}
                                                    </td>
                                                    <td className="px-4 py-3 text-right">
                                                        {data.canEdit && (
                                                            <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px]" onClick={() => setEditingProject(project)}>
                                                                Edit
                                                            </Button>
                                                        )}
                                                    </td>
                                                </tr>
                                                {expanded && (
                                                    <tr className="border-b border-border/30 last:border-b-0">
                                                        <td colSpan={6} className="bg-background/40 px-4 py-4 sm:pl-10">
                                                            <ProjectCustomers
                                                                orgSlug={orgSlug}
                                                                project={project}
                                                                canEdit={data.canEdit}
                                                                onEditBudget={(item) => setEditingBudget({ project, item })}
                                                            />
                                                        </td>
                                                    </tr>
                                                )}
                                            </React.Fragment>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}
            </Section>

            <Section title="Each request" description="A ceiling on one call, set in your code.">
                <div className="rounded-lg border border-border/40 bg-muted/20 px-4 py-4 text-xs leading-5 text-muted-foreground">
                    Send <code className="font-mono text-foreground">max_cost_usd</code> with a request. If the call costs more, it returns{" "}
                    <code className="font-mono text-foreground">402 budget_exceeded</code> instead of its answer, so a loop knows to stop. The call that
                    crossed the line is still billed.{" "}
                    <a className="underline underline-offset-2 hover:text-foreground" href={getMainSiteUrl("/docs/platform/cost-control#per-request-ceiling")} target="_blank" rel="noreferrer">
                        Docs
                    </a>
                </div>
            </Section>

            <ProjectLimitsDialog
                orgSlug={orgSlug}
                project={editingProject}
                onClose={() => setEditingProject(null)}
                onSaved={refresh}
            />

            <CustomerBudgetDialog
                projectId={editingBudget?.project.id ?? ""}
                agentId={editingBudget?.item.agentId ?? ""}
                customerName={editingBudget?.item.customerName ?? ""}
                item={editingBudget?.item ?? null}
                open={!!editingBudget}
                onOpenChange={(next) => { if (!next) setEditingBudget(null); }}
                save={async (payload: BudgetSavePayload) => {
                    if (!editingBudget?.item.agentId) throw new Error("This budget can only be changed through the API.");
                    const result = await updateAgentCustomerBudget(orgSlug, {
                        projectId: editingBudget.project.id,
                        agentId: editingBudget.item.agentId,
                        tenantId: payload.tenant_id,
                        budget: payload.budget,
                        resume: payload.resume,
                    });
                    if ("error" in result) throw new Error(result.error);
                    await refresh();
                }}
            />
        </main>
    );
}

function planLimits(plan: RatePlanSummary): string {
    const parts: string[] = [];
    if (plan.dailyCostLimitUsd !== null) parts.push(`${money(plan.dailyCostLimitUsd)}/day`);
    if (plan.monthlyCostLimitUsd !== null) parts.push(`${money(plan.monthlyCostLimitUsd)}/month`);
    if (plan.dailyTokenLimit !== null) parts.push(`${compact(plan.dailyTokenLimit)} tokens/day`);
    if (plan.monthlyTokenLimit !== null) parts.push(`${compact(plan.monthlyTokenLimit)} tokens/month`);
    if (plan.requestsPerMinute !== null) parts.push(`${plan.requestsPerMinute}/min`);
    return parts.length ? parts.join(" · ") : "No limits";
}

function ProjectCustomers({
    orgSlug,
    project,
    canEdit,
    onEditBudget,
}: {
    orgSlug: string;
    project: ProjectCostControl;
    canEdit: boolean;
    onEditBudget: (item: AgentCustomerBudget) => void;
}) {
    const base = `/${orgSlug}/${project.slug}`;
    return (
        <div className="grid gap-6 lg:grid-cols-2">
            <div>
                <div className="mb-2 flex items-center justify-between gap-3">
                    <p className="text-xs font-medium">Your users</p>
                    <Link href={`${base}/revenue`} className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
                        Plans <ArrowUpRight className="size-3" />
                    </Link>
                </div>
                {!project.endUserBillingEnabled ? (
                    <p className="text-xs leading-5 text-muted-foreground">
                        Off. Turn on end-user billing in Revenue to give each of your users limits on dollars, tokens and requests.
                    </p>
                ) : project.ratePlans.length === 0 ? (
                    <p className="text-xs leading-5 text-muted-foreground">No plans yet, so your {project.endUsers} user{project.endUsers === 1 ? " has" : "s have"} no limits.</p>
                ) : (
                    <ul className="divide-y divide-border/30 rounded-md border border-border/30">
                        {project.ratePlans.map((plan) => (
                            <li key={plan.id} className="flex items-start justify-between gap-4 px-3 py-2 text-xs">
                                <span className="font-medium">
                                    {plan.name}
                                    {plan.isDefault && <span className="ml-1.5 text-[10px] font-normal text-muted-foreground">default</span>}
                                </span>
                                <span className="text-right text-muted-foreground">
                                    {planLimits(plan)}
                                    <span className="block text-[10px]">{plan.overageAction === "alert_only" ? "Lets requests through" : "Blocks when reached"}</span>
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
            </div>

            <div>
                <div className="mb-2 flex items-center justify-between gap-3">
                    <p className="text-xs font-medium">Your agents&apos; customers</p>
                    <Link href={`${base}/agents`} className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
                        Agents <ArrowUpRight className="size-3" />
                    </Link>
                </div>
                {project.agentBudgets.length === 0 ? (
                    <p className="text-xs leading-5 text-muted-foreground">No budgets. Set one for a customer on an agent&apos;s Customers page.</p>
                ) : (
                    <ul className="divide-y divide-border/30 rounded-md border border-border/30">
                        {project.agentBudgets.map((item) => {
                            const reached = !!item.budget && item.spent !== null && item.spent >= item.budget.max_spend_usd;
                            const state = item.paused ? "Paused" : reached ? (item.budget?.action === "alert" ? "Refusing requests" : "At budget") : null;
                            const clickable = canEdit && item.editable;
                            const content = (
                                <>
                                    <span className="min-w-0">
                                        <span className="block truncate font-medium">{item.customerName}</span>
                                        <span className="block truncate text-[10px] text-muted-foreground">{item.agentName}</span>
                                    </span>
                                    <span className="shrink-0 text-right">
                                        <span className={cn("tabular-nums", (item.paused || reached) && "text-amber-600 dark:text-amber-400")}>
                                            {item.budget ? `${item.spent === null ? "—" : money(item.spent)} of ${money(item.budget.max_spend_usd)}` : "No budget"}
                                        </span>
                                        <span className="block text-[10px] text-muted-foreground">
                                            {state ?? (item.budget ? (item.budget.window === "calendar_month" ? "this month" : `last ${item.budget.window_days ?? 30} days`) : "")}
                                            {!item.editable && " · set through the API"}
                                        </span>
                                    </span>
                                </>
                            );
                            return (
                                <li key={`${item.scope}:${item.tenant_id}:${item.agentId ?? "all"}`}>
                                    {clickable ? (
                                        <button type="button" onClick={() => onEditBudget(item)} className="flex w-full items-center justify-between gap-4 px-3 py-2 text-left text-xs hover:bg-muted/40">
                                            {content}
                                        </button>
                                    ) : (
                                        <div className="flex items-center justify-between gap-4 px-3 py-2 text-xs">{content}</div>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                )}
            </div>
        </div>
    );
}

function ProjectLimitsDialog({
    orgSlug,
    project,
    onClose,
    onSaved,
}: {
    orgSlug: string;
    project: ProjectCostControl | null;
    onClose: () => void;
    onSaved: () => Promise<unknown>;
}) {
    const [budget, setBudget] = React.useState("");
    const [cap, setCap] = React.useState("");
    const [hardStop, setHardStop] = React.useState(true);
    const [alerts, setAlerts] = React.useState(true);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);

    React.useEffect(() => {
        if (!project) return;
        setBudget(project.monthlyBudget === null ? "" : String(project.monthlyBudget));
        setCap(project.spendCap === null ? "" : String(project.spendCap));
        setHardStop(project.spendCap === null ? true : project.enforceSpendCap);
        setAlerts(project.alertsEnabled);
        setError(null);
    }, [project]);

    const parse = (value: string) => (value.trim() === "" ? null : Number(value));

    async function save() {
        if (!project) return;
        const monthlyBudget = parse(budget);
        const spendCap = parse(cap);
        for (const value of [monthlyBudget, spendCap]) {
            if (value !== null && (!Number.isFinite(value) || value <= 0)) {
                setError("Enter amounts above $0, or leave them empty.");
                return;
            }
        }
        setSaving(true);
        setError(null);
        const result = await updateProjectLimits(orgSlug, project.id, { monthlyBudget, spendCap, enforceSpendCap: hardStop, alertsEnabled: alerts });
        setSaving(false);
        if ("error" in result) {
            setError(result.error);
            return;
        }
        toast.success("Limits saved", { description: project.name });
        await onSaved();
        onClose();
    }

    const field = "w-full rounded-md bg-border/30 px-3 py-2 text-sm outline-none transition-colors focus:bg-border/50 focus-visible:ring-0";

    return (
        <Dialog open={!!project} onOpenChange={(next) => { if (!next && !saving) onClose(); }}>
            <DialogContent className="border-0 bg-popover shadow-2xl ring-1 ring-black/5 sm:max-w-[440px] dark:ring-white/[0.06]">
                <DialogHeader>
                    <DialogTitle className="text-base font-medium">Limits for {project?.name}</DialogTitle>
                    <DialogDescription className="text-xs leading-5">
                        Spent this month: {money(project?.currentSpend ?? 0)}. Leave a field empty for no limit.
                    </DialogDescription>
                </DialogHeader>

                <label className="block">
                    <span className="mb-1.5 block text-xs">Monthly budget (USD)</span>
                    <input inputMode="decimal" placeholder="No budget" value={budget} onChange={(event) => setBudget(event.target.value.replace(/[^0-9.]/g, ""))} className={field} />
                    <span className="mt-1 block text-[11px] text-muted-foreground">You&apos;re alerted at 50, 80 and 100% of it.</span>
                </label>

                <label className="block">
                    <span className="mb-1.5 block text-xs">Spend cap (USD)</span>
                    <input inputMode="decimal" placeholder="No cap" value={cap} onChange={(event) => setCap(event.target.value.replace(/[^0-9.]/g, ""))} className={field} />
                </label>

                <div className="space-y-3">
                    <label className="flex items-center justify-between gap-4 text-xs">
                        <span>
                            Stop paid calls at the cap
                            <span className="block text-[11px] text-muted-foreground">Off: you&apos;re only alerted.</span>
                        </span>
                        <Switch checked={hardStop} onCheckedChange={setHardStop} disabled={cap.trim() === ""} />
                    </label>
                    <label className="flex items-center justify-between gap-4 text-xs">
                        <span>
                            Budget alerts
                            <span className="block text-[11px] text-muted-foreground">Email and the cost.threshold webhook.</span>
                        </span>
                        <Switch checked={alerts} onCheckedChange={setAlerts} />
                    </label>
                </div>

                {error && <p role="alert" className="text-xs text-destructive">{error}</p>}

                <div className="flex justify-end gap-3 pt-1">
                    <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={onClose} disabled={saving}>Cancel</Button>
                    <Button size="sm" className="h-7 gap-1.5 text-xs" onClick={() => void save()} disabled={saving}>
                        {saving && <Spinner className="h-3 w-3 animate-spin" />}
                        Save limits
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}

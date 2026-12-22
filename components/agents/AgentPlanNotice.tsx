"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useAgentWorkspace } from "@/components/agents/AgentWorkspace";
import { useAgentsBasePath } from "@/components/agents/studio";
import { Button } from "@/components/ui/button";
import type { PlanBlockedAgent } from "@/lib/plan-blocked-agents";

/**
 * When the project charges its customers and the default plan's model list
 * leaves out this agent's model, every new customer is refused before a run
 * starts, so nothing shows in Runs. Its overview says so. Shares the Revenue
 * page's plans query, so saving a plan there clears it.
 */
export function AgentPlanNotice() {
    const { agent, projectId } = useAgentWorkspace();
    const agentsPath = useAgentsBasePath();
    const plans = useQuery<{ blockedAgents?: PlanBlockedAgent[] }>({
        queryKey: ["rate-plans", projectId],
        queryFn: async () => {
            const res = await fetch(`/api/projects/${projectId}/rate-plans`);
            if (!res.ok) throw new Error("Could not load plans");
            return res.json();
        },
        enabled: !!projectId,
        staleTime: 60 * 1000,
    });
    const blocked = plans.data?.blockedAgents?.find((item) => item.id === agent.id);
    if (!blocked) return null;

    return (
        <section className="mb-6 flex items-center gap-4 rounded-lg border border-red-500/30 bg-red-500/5 px-5 py-3">
            <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">New customers can&apos;t chat with this agent</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                    It runs on <span className="font-mono">{blocked.model}</span>, which your default plan, {blocked.plan}, doesn&apos;t allow. Add the model to the plan, or allow every model.
                </p>
            </div>
            <Button asChild size="sm" className="h-7 shrink-0 text-xs"><Link href={`${agentsPath.replace(/\/agents$/, "")}/revenue?tab=plans`}>Edit plan</Link></Button>
        </section>
    );
}

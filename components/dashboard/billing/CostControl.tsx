"use client";

import React from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { OrgSpendingCap } from "./OrgSpendingCap";

interface Project {
    id: string;
    slug: string;
    name: string;
    monthlyBudget: number | null;
    spendCap: number | null;
    enforceSpendCap: boolean;
    currentSpend: number;
}

interface CostControlProps {
    orgSlug: string;
    projects: Project[];
    demo?: boolean;
}

export function CostControl({ orgSlug, projects, demo = false }: CostControlProps) {
    return (
        <section className="grid gap-6 border-t border-border/30 py-9 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-12">
            <div>
                <h2 className="text-sm font-medium">Spend limits</h2>
                <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
                    Cap what the organization spends each month. Project budgets and customer limits are in Cost control.
                </p>
            </div>

            <div className="min-w-0 space-y-4">
            <OrgSpendingCap orgSlug={orgSlug} demo={demo} />
            {/* Project budgets and customers' limits live on the organization's Cost control page. */}
            <Link
                href={`/${orgSlug}/~/cost-control`}
                className="flex items-center justify-between gap-4 rounded-lg border border-border/40 bg-muted/20 px-4 py-3 text-xs transition-colors hover:bg-muted/40"
            >
                <span>
                    <span className="block text-sm font-medium">Projects and customers</span>
                    <span className="mt-0.5 block text-muted-foreground">
                        {projects.length === 0
                            ? "Set each project's budget and cap, and your customers' limits, in Cost control."
                            : `${projects.filter((project) => project.spendCap !== null || project.monthlyBudget !== null).length} of ${projects.length} project${projects.length === 1 ? " has" : "s have"} a budget or cap. Manage them, and your customers' limits, in Cost control.`}
                    </span>
                </span>
                <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />
            </Link>
            </div>
        </section>
    );
}

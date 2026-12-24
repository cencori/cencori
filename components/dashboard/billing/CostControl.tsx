"use client";

import React from "react";
import { OrgSpendingCap } from "./OrgSpendingCap";

/** The organization's monthly cap. Project budgets and customers' limits live on the Cost control page. */
export function CostControl({ orgSlug, demo = false }: { orgSlug: string; demo?: boolean }) {
    return (
        <section className="grid gap-6 border-t border-border/30 py-9 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-12">
            <div>
                <h2 className="text-sm font-medium">Spend limits</h2>
                <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
                    Cap what the organization spends each month. Project budgets and customer limits are in Cost control.
                </p>
            </div>

            <OrgSpendingCap orgSlug={orgSlug} demo={demo} />
        </section>
    );
}

"use client";

import { use } from "react";
import { OrgCostControl } from "@/components/dashboard/cost-control/OrgCostControl";

/** The organization's spend limits, level by level (components/dashboard/cost-control). */
export default function CostControlPage({ params }: { params: Promise<{ orgSlug: string }> }) {
    const { orgSlug } = use(params);
    return <OrgCostControl orgSlug={orgSlug} />;
}

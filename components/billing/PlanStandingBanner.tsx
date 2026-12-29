"use client";

import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { planState, type OrgPlanColumns } from "@/lib/billing/plan-state";
import { useUpgrade } from "@/components/billing/UpgradeProvider";
import { TOP_BAR_ACTION, TopBar } from "@/components/dashboard/TopBar";
import { useTopBar } from "@/components/dashboard/use-top-bar";

// Under the maintenance bar when both show, at the very top otherwise.
const PLACE = "top-[calc(var(--maintenance-banner-height,48px)-48px)]";

/**
 * A full-width bar above every console page when the org's plan isn't in good
 * standing: an extra org that needs Pro (one Free org per person), a lapsed
 * Pro subscription in its grace period, or projects paused after it.
 */
export function PlanStandingBanner({ org, orgSlug }: { org: (OrgPlanColumns & { id?: string }) | null | undefined; orgSlug: string }) {
    const upgrade = useUpgrade();
    const isFree = (org?.subscription_tier ?? "free") === "free" && org?.account_type !== "business";

    // Read on its own, and a read error means "not required": the column may
    // not be on this database yet, and the rule must never take an org down.
    const { data: requiresPro } = useQuery({
        queryKey: ["orgRequiresPro", org?.id],
        enabled: Boolean(org?.id) && isFree,
        staleTime: 60_000,
        queryFn: async () => {
            const { data, error } = await supabase.from("organizations").select("requires_pro").eq("id", org!.id!).maybeSingle();
            return !error && (data as { requires_pro?: boolean } | null)?.requires_pro === true;
        },
    });

    const state = planState(org ? { ...org, requires_pro: requiresPro === true } : org);

    // An extra org that needs Pro: offer the checkout as soon as it opens (once per visit).
    const offered = useRef(false);
    useEffect(() => {
        if (state.reason === "pro_required" && upgrade.canUpgrade && !offered.current) {
            offered.current = true;
            upgrade.openUpgrade();
        }
    }, [state.reason, upgrade]);

    useTopBar("plan", state.standing !== "active");

    if (state.standing === "active") return null;

    if (state.reason === "pro_required") {
        return (
            <TopBar
                role="alert"
                tone="red"
                icon={TriangleAlert}
                className={PLACE}
                title="This organization needs Pro"
                detail={<><span className="hidden lg:inline">Everyone gets one Free organization; others are on Pro · </span>Its projects stay paused until it&apos;s upgraded</>}
            >
                <button type="button" onClick={upgrade.openUpgrade} onMouseEnter={upgrade.preloadUpgrade} className={TOP_BAR_ACTION}>
                    Upgrade to Pro
                </button>
            </TopBar>
        );
    }

    const paused = state.standing === "paused";
    const failed = state.reason === "payment_failed";
    const by = state.graceEndsAt
        ? new Date(state.graceEndsAt).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" })
        : "";

    // Stays until it's paid: there is no way to dismiss it.
    return (
        <TopBar
            role="alert"
            tone="red"
            icon={TriangleAlert}
            className={PLACE}
            title={paused ? "Your projects are paused" : failed ? "Your Pro payment failed" : "Your Pro payment is overdue"}
            detail={paused ? undefined : `Pay by ${by} or your projects will be paused`}
        >
            <Link href={`/${orgSlug}/~/billing?pay=1`} className={TOP_BAR_ACTION}>
                Pay now
            </Link>
        </TopBar>
    );
}

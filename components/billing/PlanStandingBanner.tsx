"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { planState, type OrgPlanColumns } from "@/lib/billing/plan-state";
import { useUpgrade } from "@/components/billing/UpgradeProvider";
import { useTopBar } from "@/components/dashboard/use-top-bar";

// Under the maintenance bar when both show, at the very top otherwise.
const BAR = "fixed inset-x-0 top-[calc(var(--maintenance-banner-height,48px)-48px)] z-[60] flex h-12 items-center justify-center gap-4 px-4 text-xs";
const BAR_BUTTON = "inline-flex h-7 shrink-0 items-center rounded-md px-3 text-xs font-semibold";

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
            <div role="alert" className={`${BAR} bg-red-600 text-white`}>
                <p className="min-w-0 leading-4">
                    <span className="font-semibold">This organization needs Pro.</span>
                    <span className="hidden lg:inline"> Everyone gets one Free organization; others are on Pro.</span> Its projects stay paused until it&apos;s upgraded.
                </p>
                <button type="button" onClick={upgrade.openUpgrade} onMouseEnter={upgrade.preloadUpgrade} className={`${BAR_BUTTON} bg-white text-red-700 hover:bg-white/90`}>
                    Upgrade to Pro
                </button>
            </div>
        );
    }

    const paused = state.standing === "paused";
    const failed = state.reason === "payment_failed";
    const by = state.graceEndsAt
        ? new Date(state.graceEndsAt).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" })
        : "";
    const title = paused ? "Your projects are paused" : failed ? "Your Pro payment failed" : "Your Pro payment is overdue";
    const detail = paused ? "" : ` Pay by ${by} or your projects will be paused.`;

    // Stays until it's paid: there is no way to dismiss it.
    return (
        <div
            role="alert"
            className={`${BAR} ${paused
                ? "bg-red-600 text-white"
                : "bg-amber-400 text-black"}`}
        >
            <p className="min-w-0 leading-4">
                <span className="font-semibold">{title}.</span>{detail}
            </p>
            <Link
                href={`/${orgSlug}/~/billing?pay=1`}
                className={`${BAR_BUTTON} ${paused
                    ? "bg-white text-red-700 hover:bg-white/90"
                    : "bg-black text-white hover:bg-black/85"}`}
            >
                Pay now
            </Link>
        </div>
    );
}

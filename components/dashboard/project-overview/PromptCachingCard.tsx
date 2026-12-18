"use client";

import { useQuery } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/skeleton";
import { useDisplayCurrency } from "@/hooks/useDisplayCurrency";

type PromptCaching = {
    available: boolean;
    hit_rate: number | null;
    saved_usd: number;
    cache_read_tokens: number;
    days: Array<{ day: string; saved_usd: number; hit_rate: number | null }>;
};

function usePromptCaching(orgSlug: string) {
    return useQuery({
        queryKey: ["homePromptCaching", orgSlug],
        queryFn: async (): Promise<PromptCaching> => {
            const response = await fetch(`/api/organizations/${orgSlug}/prompt-caching`);
            if (!response.ok) throw new Error("Could not load prompt caching");
            return response.json();
        },
        staleTime: 5 * 60 * 1000,
    });
}

/** Seven days of savings as a small line, oldest on the left. */
function SavingsLine({ values }: { values: number[] }) {
    const width = 96;
    const height = 36;
    const max = Math.max(...values, 0);
    const step = values.length > 1 ? width / (values.length - 1) : width;
    const y = (value: number) => (max > 0 ? height - 2 - (value / max) * (height - 4) : height - 2);
    const points = values.map((value, index) => `${(index * step).toFixed(1)},${y(value).toFixed(1)}`);
    return (
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" className="shrink-0 overflow-visible">
            <polygon points={`0,${height} ${points.join(" ")} ${width},${height}`} className="fill-blue-500/10" />
            <polyline points={points.join(" ")} fill="none" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" className="stroke-blue-500" />
        </svg>
    );
}

export function PromptCachingCard({ orgSlug }: { orgSlug: string }) {
    const { data, isPending, error } = usePromptCaching(orgSlug);
    const { formatMoney } = useDisplayCurrency();
    const hitRate = data?.hit_rate;

    return (
        <article className="rounded-md bg-muted/60 p-5">
            <div className="flex items-start justify-between gap-3">
                <p
                    className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground"
                    title="Prompt tokens read from the model provider's cache cost a fraction of the normal input price. Cencori marks agent prompts for caching automatically. Savings are estimated from each model's cached rate, plus answers served from your response cache."
                >
                    Prompt caching
                </p>
                {data?.available && hitRate != null && (
                    <span className="rounded-full bg-foreground/[0.06] px-2 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
                        {Math.round(hitRate * 100)}% hit rate
                    </span>
                )}
            </div>
            {isPending ? (
                <div className="mt-3 space-y-2">
                    <Skeleton className="h-8 w-24" />
                    <Skeleton className="h-3 w-40" />
                </div>
            ) : error || !data?.available ? (
                <>
                    <p className="mt-3 text-2xl font-medium tracking-tight">—</p>
                    <p className="mt-1 text-xs text-muted-foreground">Caching stats aren&apos;t available yet.</p>
                </>
            ) : (
                <div className="mt-3 flex items-end justify-between gap-4">
                    <div className="min-w-0">
                        <p className="font-mono text-2xl font-medium tracking-tight tabular-nums">
                            {data.saved_usd > 0 ? `~${formatMoney(data.saved_usd)}` : formatMoney(0)}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                            {data.saved_usd > 0 || data.cache_read_tokens > 0
                                ? "est. saved last 7 days"
                                : "No cached prompts in the last 7 days."}
                        </p>
                    </div>
                    <SavingsLine values={data.days.map((day) => day.saved_usd)} />
                </div>
            )}
        </article>
    );
}

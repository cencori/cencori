"use client";

import React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, CreditCard, Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { BillingAfterwardsLine } from "@/components/dashboard/billing/BillingAfterwardsLine";
import type { SavedCard } from "@/lib/billing/saved-cards";
import { DEMO_CARDS } from "@/lib/billing/demo-data";

type CardsResponse = { cards: SavedCard[]; canManage: boolean };

async function cardsRequest(method: "GET" | "POST" | "PATCH" | "DELETE", orgId: string, paymentMethodId?: string) {
    const res = method === "GET"
        ? await fetch(`/api/billing/cards?orgId=${encodeURIComponent(orgId)}`, { cache: "no-store" })
        : await fetch("/api/billing/cards", {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ orgId, paymentMethodId }),
        });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || "Something went wrong");
    return json;
}

function brandName(brand: string | null): string {
    if (!brand) return "Card";
    const b = brand.toLowerCase();
    if (b === "visa") return "Visa";
    if (b === "mastercard") return "Mastercard";
    if (b === "amex" || b === "american_express") return "Amex";
    if (b === "verve") return "Verve";
    return brand.charAt(0).toUpperCase() + brand.slice(1);
}

/**
 * The organization's saved cards. Bachs keeps them (Cencori never holds card
 * details); the default card is the one usage is billed to. The subscription
 * and receipts stay in the Bachs customer portal.
 */
export function BillingPortal({
    orgId,
    orgSlug,
    hasAccount,
    opening,
    onOpen,
    demo = false,
}: {
    demo?: boolean;
    orgId: string;
    orgSlug: string;
    hasAccount: boolean;
    opening: boolean;
    onOpen: () => void;
}) {
    const queryClient = useQueryClient();
    const key = ["savedCards", orgId, demo];
    const { data, isLoading, isError } = useQuery<CardsResponse>({
        queryKey: key,
        queryFn: () => (demo ? { cards: DEMO_CARDS, canManage: true } : cardsRequest("GET", orgId)),
        staleTime: 60 * 1000,
    });
    const [busy, setBusy] = React.useState<string | null>(null);
    const [error, setError] = React.useState<string | null>(null);
    const [notice, setNotice] = React.useState<string | null>(null);

    // Back from a Bachs card checkout (?card=saved|cancelled): say so once, and re-read the cards.
    React.useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const outcome = params.get("card");
        if (outcome !== "saved" && outcome !== "cancelled") return;
        setNotice(outcome === "saved" ? "Card saved." : "Adding the card was cancelled.");
        if (outcome === "saved") {
            // The cards first: reading them is what records the new one, which the line below depends on.
            void queryClient.invalidateQueries({ queryKey: ["savedCards", orgId, demo] })
                .then(() => queryClient.invalidateQueries({ queryKey: ["postpaid", orgSlug] }));
        }
        params.delete("card");
        const rest = params.toString();
        window.history.replaceState({}, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
    }, [orgId, orgSlug, demo, queryClient]);

    const cards = data?.cards ?? [];
    const canManage = data?.canManage ?? false;
    // If the cards didn't load, still offer to add one; the server checks who may.
    const canAdd = canManage || isError;
    const addButton = (
        <Button
            className="h-7 shrink-0 rounded-md px-3 text-[11px] font-medium shadow-none"
            disabled={busy !== null}
            onClick={() => void run("add", () => request("POST"))}
        >
            {busy === "add" ? "Opening…" : cards.length > 0 ? "Add card" : "Add a card"}
        </Button>
    );

    /** Demo: act on the sample cards in the browser; nothing reaches Bachs. */
    function demoAction(method: "POST" | "PATCH" | "DELETE", paymentMethodId?: string): CardsResponse {
        if (method === "POST") {
            setNotice("Demo: this would open the payment partner's page to save a card at $0.");
            return { cards, canManage: true };
        }
        const next = method === "DELETE"
            ? cards.filter((c) => c.id !== paymentMethodId)
            : cards.map((c) => ({ ...c, isDefault: c.id === paymentMethodId }));
        if (method === "DELETE" && next.length && !next.some((c) => c.isDefault)) next[0] = { ...next[0], isDefault: true };
        return { cards: [...next].sort((a, b) => Number(b.isDefault) - Number(a.isDefault)), canManage: true };
    }

    function request(method: "POST" | "PATCH" | "DELETE", paymentMethodId?: string) {
        return demo ? Promise.resolve(demoAction(method, paymentMethodId)) : cardsRequest(method, orgId, paymentMethodId);
    }

    async function run(id: string, action: () => Promise<CardsResponse | { url: string }>) {
        setBusy(id);
        setError(null);
        try {
            const result = await action();
            if ("url" in result) {
                window.location.href = result.url;
                return;
            }
            queryClient.setQueryData(key, result);
            if (!demo) void queryClient.invalidateQueries({ queryKey: ["postpaid", orgSlug] });
        } catch (err) {
            setError(err instanceof Error ? err.message : "Something went wrong");
        } finally {
            setBusy(null);
        }
    }

    return (
        <section className="grid gap-6 border-t border-border/30 py-9 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-12">
            <div>
                <h2 className="text-sm font-medium">Payment methods</h2>
                <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
                    Cards used for subscriptions, prepaid credits and usage.
                </p>
            </div>

            <div className="overflow-hidden rounded-lg border border-border/40 bg-muted/20">
                {cards.length > 0 ? (
                    <ul className="divide-y divide-border/30">
                        {cards.map((card) => (
                            <li key={card.id} className="flex flex-wrap items-center gap-3 px-4 py-3.5 sm:px-5">
                                <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border/40 bg-background">
                                    <CreditCard className="size-3.5 text-muted-foreground" aria-hidden="true" />
                                </span>
                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-2 text-xs font-medium">
                                        {brandName(card.brand)} <span className="tracking-wider">••••</span> {card.last4 ?? "····"}
                                        {card.isDefault && (
                                            <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-px text-[10px] font-normal text-emerald-600 dark:text-emerald-400">Default</span>
                                        )}
                                    </div>
                                    <div className={card.expired ? "mt-0.5 text-[11px] text-red-500" : "mt-0.5 text-[11px] text-muted-foreground"}>
                                        {card.expMonth && card.expYear
                                            ? `${card.expired ? "Expired" : "Expires"} ${String(card.expMonth).padStart(2, "0")}/${String(card.expYear).slice(-2)}`
                                            : null}
                                        {card.currency ? `${card.expMonth ? " · " : ""}${card.currency.toUpperCase()}` : null}
                                    </div>
                                </div>
                                {canManage && (
                                    <div className="flex items-center gap-1">
                                        {!card.isDefault && (
                                            <Button
                                                variant="ghost"
                                                disabled={busy !== null}
                                                onClick={() => void run(card.id, () => request("PATCH", card.id))}
                                                className="h-7 rounded-md px-2.5 text-[11px] font-medium text-muted-foreground shadow-none"
                                            >
                                                Make default
                                            </Button>
                                        )}
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            disabled={busy !== null}
                                            onClick={() => void run(card.id, () => request("DELETE", card.id))}
                                            aria-label={`Remove ${brandName(card.brand)} ending ${card.last4 ?? ""}`}
                                            title="Remove card"
                                            className="size-7 rounded-md text-muted-foreground shadow-none hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400"
                                        >
                                            {busy === card.id ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
                                        </Button>
                                    </div>
                                )}
                            </li>
                        ))}
                    </ul>
                ) : (
                    <div className="flex items-center gap-3 bg-muted/50 px-4 py-4 sm:px-5">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border/40 bg-background">
                            <CreditCard className="size-3.5 text-muted-foreground" aria-hidden="true" />
                        </span>
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                            <p className="text-xs font-medium">
                                {isLoading ? "Loading cards…" : canAdd ? "Add a card" : "No saved card"}
                            </p>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <button type="button" aria-label="About saved cards" className="text-muted-foreground transition-colors hover:text-foreground">
                                        <AlertCircle className="size-3.5" />
                                    </button>
                                </TooltipTrigger>
                                <TooltipContent className="max-w-[17rem] text-[11px] leading-4">
                                    Cards are saved securely by our payment partner. Add one here, or it&apos;s saved when you subscribe to Pro.
                                </TooltipContent>
                            </Tooltip>
                        </div>
                        {canAdd && addButton}
                    </div>
                )}

                <BillingAfterwardsLine orgSlug={orgSlug} card={cards.length > 1 ? "your default card" : "this card"} demo={demo} />

                {notice && <p className="border-t border-border/30 px-5 py-2 text-[11px] text-muted-foreground">{notice}</p>}
                {error && <p role="alert" className="border-t border-border/30 px-5 py-2 text-[11px] text-red-500">{error}</p>}

                {((canManage && cards.length > 0) || hasAccount) && (
                    <div className="flex flex-wrap justify-end gap-2 border-t border-border/30 px-4 py-3 sm:px-5">
                        {hasAccount && (
                            <Button
                                variant="ghost"
                                className="h-7 rounded-md px-3 text-[11px] font-medium text-muted-foreground shadow-none"
                                onClick={onOpen}
                                disabled={opening}
                            >
                                {opening ? "Opening…" : "Subscription and receipts"}
                            </Button>
                        )}
                        {canManage && cards.length > 0 && addButton}
                    </div>
                )}
            </div>
        </section>
    );
}

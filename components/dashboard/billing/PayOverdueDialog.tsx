"use client";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CENCORI_PAID_PLANS } from "@/lib/billing/plans";

const PRICE = `₦${(CENCORI_PAID_PLANS.pro.ngnPrices?.month ?? 0).toLocaleString("en-NG")}`;

/** How an overdue card subscriber pays: a month in naira, or by fixing their card. */
export function PayOverdueDialog({ open, onOpenChange, opening, error, onPayNaira, onUpdateCard }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    opening: "naira" | "card" | null;
    error: string | null;
    onPayNaira: () => void;
    onUpdateCard: () => void;
}) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle className="text-base font-medium">Pay for Pro</DialogTitle>
                    <DialogDescription className="text-xs leading-5">
                        Pay {PRICE} for one month, by naira card or bank transfer. It replaces your card subscription, so you won&apos;t be charged twice. You&apos;ll renew each month from Billing.
                    </DialogDescription>
                </DialogHeader>
                {error && <p role="alert" className="text-xs leading-5 text-red-500">{error}</p>}
                <div className="flex flex-col gap-2">
                    <Button onClick={onPayNaira} disabled={opening !== null} className="h-9 text-xs font-medium shadow-none">
                        {opening === "naira" ? "Opening…" : `Pay ${PRICE}`}
                    </Button>
                    <Button variant="ghost" onClick={onUpdateCard} disabled={opening !== null} className="h-9 text-xs font-medium">
                        {opening === "card" ? "Opening…" : "Update my dollar card instead"}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}

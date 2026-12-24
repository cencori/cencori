import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

// The Billing page while it loads: the same sections, boxes and row heights as
// the page itself, so nothing jumps when the figures arrive.

const card = "min-w-0 overflow-hidden rounded-lg border border-border/40 bg-muted/20";

function Bar({ className }: { className?: string }) {
    return <Skeleton className={cn("h-3 rounded", className)} />;
}

function Section({ children }: { children: React.ReactNode }) {
    return (
        <section aria-hidden="true" className="grid gap-6 border-t border-border/30 py-9 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-12">
            <div>
                <Bar className="my-1 w-24" />
                <Bar className="mt-3.5 h-2.5 w-44" />
                <Bar className="mt-2.5 h-2.5 w-28" />
            </div>
            {children}
        </section>
    );
}

function Rows({ count, className }: { count: number; className?: string }) {
    return (
        <div className="divide-y divide-border/30 border-t border-border/30">
            {Array.from({ length: count }, (_, i) => (
                <div key={i} className={cn("flex items-center justify-between gap-4 px-4 py-4 sm:px-5", className)}>
                    <Bar className={i % 2 ? "w-28" : "w-36"} />
                    <Bar className={i % 2 ? "w-20" : "w-14"} />
                </div>
            ))}
        </div>
    );
}

/** A figure with its label, and optionally the button beside it. */
function Figure({ button = true }: { button?: boolean }) {
    return (
        <div className="flex items-start justify-between gap-4 bg-muted/50 p-4 sm:p-5">
            <div>
                <Bar className="w-24" />
                <Skeleton className="mt-3 h-6 w-32" />
                <Bar className="mt-3 h-2.5 w-40" />
            </div>
            {button && <Skeleton className="h-7 w-24" />}
        </div>
    );
}

export function UsageBreakdownSkeleton() {
    return (
        <Section>
            <div className={card}>
                <div className="flex items-start justify-between gap-4 bg-muted/50 p-4">
                    {[0, 1].map((i) => (
                        <div key={i} className={i ? "flex flex-col items-end" : undefined}>
                            <Bar className="w-24" />
                            <Skeleton className="mt-3 h-6 w-28" />
                        </div>
                    ))}
                </div>
                <Rows count={4} />
            </div>
        </Section>
    );
}

export function SpendingCapSkeleton() {
    return (
        <div aria-hidden="true" className={card}>
            <div className="flex items-center justify-between gap-4 border-b border-border/30 bg-muted/50 px-4 py-3">
                <Bar className="w-28" />
                <Skeleton className="h-7 w-20" />
            </div>
            <div className="px-4 py-5"><Bar className="h-2.5 w-3/5" /></div>
        </div>
    );
}

export function BillingSkeleton() {
    return (
        <div role="status" aria-label="Loading billing">
            {/* Plan */}
            <Section>
                <div className={card}><Figure /><Rows count={4} /></div>
            </Section>
            {/* Prepaid credits */}
            <Section>
                <div className={card}><Figure /><Rows count={3} /></div>
            </Section>
            <UsageBreakdownSkeleton />
            {/* Payment methods */}
            <Section>
                <div className={card}>
                    <div className="flex items-center gap-3 bg-muted/50 px-4 py-4 sm:px-5">
                        <Skeleton className="size-8" />
                        <Bar className="w-24" />
                        <Skeleton className="ml-auto h-7 w-20" />
                    </div>
                </div>
            </Section>
            {/* Billing details */}
            <Section>
                <div className={card}>
                    <div className="flex items-center justify-between px-4 py-3 sm:px-5">
                        <Bar className="w-32" />
                        <Skeleton className="h-7 w-14" />
                    </div>
                    <Rows count={4} />
                </div>
            </Section>
            {/* Spend limits */}
            <Section><SpendingCapSkeleton /></Section>
            {/* Invoices */}
            <Section>
                <div className={card}>
                    <div className="flex justify-end p-3"><Skeleton className="h-8 w-full sm:w-64" /></div>
                    <Rows count={3} />
                </div>
            </Section>
        </div>
    );
}

"use client";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { type Tab, type PageProps } from "./_components/types";
import { PAYMENT_PROVIDERS } from "./_components/PaymentProviderMark";
import { useRevenuePage } from "./_components/useRevenuePage";
import { ConfigurationTab } from "./_components/ConfigurationTab";
import { CustomersTab } from "./_components/CustomersTab";
import { PlansTab } from "./_components/PlansTab";
import { InvoicesTab } from "./_components/InvoicesTab";

export default function UsageBillingPage({ params }: PageProps) {
  const page = useRevenuePage(params);
  const { projectLoading, configLoading, tab, enabled, setTab, openRpCreate } = page;

  // ─── Tab labels ───

  const tabs: { key: Tab; label: string }[] = [
    { key: "configuration", label: "Overview" },
    { key: "end_users", label: "Customers" },
    { key: "rate_plans", label: "Plans" },
    { key: "revenue", label: "Invoices" },
  ];

  // Identity (project + billing config) resolves from cache on warm sessions.
  // The static shell below renders on the first paint regardless — only the
  // data regions wait.
  const identityLoading = projectLoading || configLoading;

  if (identityLoading) {
    return (
      <main className="mx-auto w-full max-w-[1180px] px-0 pb-6 pt-0 sm:px-6 sm:pt-4 lg:px-8 lg:pt-6">
        <header className="mb-6 flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-base font-medium">Revenue</h1>
            <p className="mt-0.5 max-w-[60ch] text-xs text-muted-foreground">
              Meter AI usage, set pricing, and bill your customers.
            </p>
          </div>
          <div className="flex min-h-8 items-center gap-2">
            {tab === "configuration" && (
              <span className={cn(
                "rounded-[4px] border px-2 py-1 font-mono text-[9px] font-medium uppercase tracking-[0.08em]",
                enabled
                  ? "border-emerald-500/20 bg-emerald-500/[0.07] text-emerald-500"
                  : "border-border/40 bg-secondary/60 text-muted-foreground"
              )}>
                {enabled ? "Active" : "Not enabled"}
              </span>
            )}
          </div>
        </header>

        {/* Tabs */}
        <nav className="mb-7 flex items-center gap-6 overflow-x-auto border-b border-border/30" aria-label="Revenue sections">
          {tabs.map((t) => (
            <button
              type="button"
              key={t.key}
              onClick={() => setTab(t.key)}
              aria-current={tab === t.key ? "page" : undefined}
              className={cn(
                "relative h-10 shrink-0 text-sm font-medium transition-colors after:absolute after:inset-x-0 after:bottom-0 after:h-px after:transition-colors",
                tab === t.key
                  ? "text-foreground after:bg-foreground"
                  : "text-muted-foreground after:bg-transparent hover:text-foreground"
              )}
            >
              {t.label}
            </button>
          ))}
        </nav>

        <div className="space-y-8">
          <Skeleton className="h-[276px] rounded-xl" />
          <section aria-label="Loading payment providers">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="mt-2 h-3 w-72 max-w-full" />
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: PAYMENT_PROVIDERS.length }).map((_, index) => (
                <Skeleton key={index} className="h-[154px] rounded-xl" />
              ))}
            </div>
          </section>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-[1180px] px-0 pb-6 pt-0 sm:px-6 sm:pt-4 lg:px-8 lg:pt-6">
      <header className="mb-6 flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-base font-medium">Revenue</h1>
          <p className="mt-0.5 max-w-[60ch] text-xs text-muted-foreground">
            Meter AI usage, set pricing, and bill your customers.
          </p>
        </div>
        <div className="flex min-h-8 items-center gap-2">
          {tab === "rate_plans" && (
            <Button size="sm" className="h-7 text-xs" onClick={openRpCreate}>Create plan</Button>
          )}
          {tab === "configuration" && (
            <span className={cn(
              "rounded-[4px] border px-2 py-1 font-mono text-[9px] font-medium uppercase tracking-[0.08em]",
              enabled
                ? "border-emerald-500/20 bg-emerald-500/[0.07] text-emerald-500"
                : "border-border/40 bg-secondary/60 text-muted-foreground"
            )}>
              {enabled ? "Active" : "Not enabled"}
            </span>
          )}
        </div>
      </header>

      {/* Tabs */}
      <nav className="mb-7 flex items-center gap-6 overflow-x-auto border-b border-border/30" aria-label="Revenue sections">
        {tabs.map((t) => (
          <button
            type="button"
            key={t.key}
            onClick={() => setTab(t.key)}
            aria-current={tab === t.key ? "page" : undefined}
            className={cn(
              "relative h-10 shrink-0 text-sm font-medium transition-colors after:absolute after:inset-x-0 after:bottom-0 after:h-px after:transition-colors",
              tab === t.key
                ? "text-foreground after:bg-foreground"
                : "text-muted-foreground after:bg-transparent hover:text-foreground"
            )}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {/* ═══════════════════════ Configuration Tab ═══════════════════════ */}
      {tab === "configuration" && <ConfigurationTab page={page} />}

      {/* ═══════════════════════ Customers Tab ═══════════════════════ */}
      {tab === "end_users" && <CustomersTab page={page} />}

      {/* ═══════════════════════ Pricing Tab ═══════════════════════ */}
      {tab === "rate_plans" && <PlansTab page={page} />}

      {/* ═══════════════════════ Revenue Tab ═══════════════════════ */}
      {tab === "revenue" && <InvoicesTab page={page} />}
    </main>
  );
}

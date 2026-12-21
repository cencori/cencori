"use client";

import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { DollarSign, AlertTriangle, Bell } from "lucide-react";
import { toast } from "@/components/ui/toast";
import { TabsContent } from "@/components/ui/tabs";
import { Checkbox } from "@/components/ui/checkbox";
import { SettingsPageLabel } from "./SettingsPageLabel";
import { type ProjectData } from "./types";
import type { ProjectSettingsState } from "./useProjectSettings";

export function BudgetTab({ page, project }: { page: ProjectSettingsState; project: ProjectData }) {
  const {
    settingsTabClass,
    formatMoney,
    budgetSettings,
    budgetInNaira,
    nairaRate,
    budgetSymbol,
    monthlyBudget,
    setMonthlyBudget,
    spendCap,
    setSpendCap,
    enforceSpendCap,
    setEnforceSpendCap,
    budgetAlertsEnabled,
    setBudgetAlertsEnabled,
    isSavingBudget,
    setIsSavingBudget,
    fromBudgetInput,
    refetchBudget,
  } = page;

  return (
    <TabsContent value="budget" className={settingsTabClass}>
      <SettingsPageLabel
        title="Budget"
        description="Set spending limits and monitor project costs."
      />

      {/* Current Spend */}
      <section>
        <div className="space-y-0.5">
          <h2 className="text-sm font-medium">Current month spend</h2>
          <p className="text-xs md:text-[10px] text-muted-foreground">Your AI usage cost this billing period.</p>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
          <div className="px-4 py-4">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                  <DollarSign className="h-5 w-5 text-emerald-500" />
                </div>
                <div>
                  <p className="text-2xl font-bold">{formatMoney(budgetSettings?.current_spend ?? 0)}</p>
                  <p className="text-xs text-muted-foreground">spent this month</p>
                </div>
              </div>
              {budgetSettings?.monthly_budget && (
                <div className="text-right">
                  <p className="text-sm font-medium">
                    {budgetSettings.percent_used?.toFixed(0) || 0}%
                  </p>
                  <p className="text-xs text-muted-foreground">
                    of {formatMoney(budgetSettings.monthly_budget)} budget
                  </p>
                </div>
              )}
            </div>
            {budgetSettings?.monthly_budget && (
              <div className="w-full bg-muted/50 rounded-full h-2">
                <div
                  className={`h-2 rounded-full transition-all ${(budgetSettings.percent_used || 0) >= 100
                    ? 'bg-red-500'
                    : (budgetSettings.percent_used || 0) >= 80
                      ? 'bg-amber-500'
                      : 'bg-emerald-500'
                    }`}
                  style={{ width: `${Math.min(budgetSettings.percent_used || 0, 100)}%` }}
                />
              </div>
            )}
            {budgetSettings?.is_cap_reached && (
              <div className="mt-3 flex items-center gap-2 text-red-500 text-xs">
                <AlertTriangle className="h-3.5 w-3.5" />
                <span>Spend cap reached — requests are being blocked</span>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Budget Configuration */}
      <section>
        <div className="space-y-0.5">
          <h2 className="text-sm font-medium">Budget configuration</h2>
          <p className="text-xs md:text-[10px] text-muted-foreground">
            {budgetInNaira
              ? `Set limits in naira, at ₦${nairaRate.toLocaleString("en-NG")} per $1. Limits are kept in dollars.`
              : "Set spending limits and alerts."}
          </p>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
          {/* Monthly Budget */}
          <div data-copilot-spot="monthly_budget" className="flex flex-col md:flex-row md:items-center md:justify-between px-4 py-3 border-b border-border/30 gap-2 md:gap-0">
            <div className="space-y-0.5">
              <p className="text-sm md:text-xs font-medium">Monthly budget</p>
              <p className="text-xs md:text-[10px] text-muted-foreground">Get alerts when you approach this amount.</p>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground">{budgetSymbol}</span>
              <Input
                type="number"
                min="0"
                step="1"
                placeholder={budgetInNaira ? "150000" : "100"}
                value={monthlyBudget}
                onChange={(e) => setMonthlyBudget(e.target.value)}
                className="w-full md:w-28 h-10 md:h-8 text-sm"
              />
            </div>
          </div>

          {/* Spend Cap */}
          <div data-copilot-spot="spend_cap" className="flex flex-col md:flex-row md:items-center md:justify-between px-4 py-3 border-b border-border/30 gap-2 md:gap-0">
            <div className="space-y-0.5">
              <p className="text-sm md:text-xs font-medium">Spend cap (hard limit)</p>
              <p className="text-xs md:text-[10px] text-muted-foreground">Block requests when this limit is reached.</p>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground">{budgetSymbol}</span>
              <Input
                type="number"
                min="0"
                step="1"
                placeholder={budgetInNaira ? "200000" : "150"}
                value={spendCap}
                onChange={(e) => setSpendCap(e.target.value)}
                className="w-full md:w-28 h-10 md:h-8 text-sm"
              />
            </div>
          </div>

          {/* Enforce Spend Cap */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-border/30">
            <div className="space-y-0.5">
              <p className="text-sm md:text-xs font-medium">Enforce spend cap</p>
              <p className="text-xs md:text-[10px] text-muted-foreground">When enabled, requests will be blocked at the cap.</p>
            </div>
            <Checkbox
              checked={enforceSpendCap}
              onCheckedChange={(checked) => setEnforceSpendCap(checked === true)}
            />
          </div>

          {/* Budget Alerts */}
          <div data-copilot-spot="budget_alerts" className="flex items-center justify-between px-4 py-3 border-b border-border/30">
            <div className="flex items-center gap-3">
              <Bell className="h-4 w-4 text-muted-foreground" />
              <div className="space-y-0.5">
                <p className="text-sm md:text-xs font-medium">Budget alerts</p>
                <p className="text-xs md:text-[10px] text-muted-foreground">Email alerts at 50%, 80%, and 100% of budget.</p>
              </div>
            </div>
            <Checkbox
              checked={budgetAlertsEnabled}
              onCheckedChange={(checked) => setBudgetAlertsEnabled(checked === true)}
            />
          </div>

          {/* Save Button */}
          <div className="flex justify-end px-4 py-2.5 md:py-2 bg-muted/20">
            <Button
              size="sm"
              className="h-9 md:h-7 px-4 md:px-3 text-sm md:text-xs"
              disabled={isSavingBudget}
              onClick={async () => {
                if (!project) return;
                setIsSavingBudget(true);
                try {
                  const response = await fetch(`/api/projects/${project.id}/budget`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      monthly_budget: fromBudgetInput(monthlyBudget),
                      spend_cap: fromBudgetInput(spendCap),
                      enforce_spend_cap: enforceSpendCap,
                      budget_alerts_enabled: budgetAlertsEnabled,
                    }),
                  });
                  if (!response.ok) throw new Error('Failed to save');
                  toast.success('Budget settings saved!');
                  refetchBudget();
                } catch {
                  toast.error('Failed to save budget settings');
                } finally {
                  setIsSavingBudget(false);
                }
              }}
            >
              {isSavingBudget ? 'Saving...' : 'Save changes'}
            </Button>
          </div>
        </div>
      </section>

      {/* Alert History */}
      <section>
        <div className="space-y-0.5">
          <h2 className="text-sm font-medium">Alert thresholds</h2>
          <p className="text-xs md:text-[10px] text-muted-foreground">Alerts are sent when budget reaches these levels.</p>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
          <div className="divide-y divide-border/30">
            {[50, 80, 100].map((threshold) => (
              <div key={threshold} className="flex items-center justify-between px-4 py-2.5">
                <div className="flex items-center gap-3">
                  <div className={`w-2 h-2 rounded-full ${threshold >= 100 ? 'bg-red-500' :
                    threshold >= 80 ? 'bg-amber-500' : 'bg-emerald-500'
                    }`} />
                  <span className="text-xs">{threshold}% of budget</span>
                </div>
                <span className="text-xs text-muted-foreground">
                  {budgetSettings?.monthly_budget
                    ? formatMoney(budgetSettings.monthly_budget * threshold / 100)
                    : '—'}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>
    </TabsContent>
  );
}

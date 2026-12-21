"use client";

import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { TabsContent } from "@/components/ui/tabs";
import { Checkbox } from "@/components/ui/checkbox";
import dynamic from "next/dynamic";
import { Skeleton } from "@/components/ui/skeleton";
import { SUPPORTED_PROVIDERS, getModelsForProvider } from "@/lib/providers/config";
import { SettingsPageLabel } from "./SettingsPageLabel";
import { type ProjectData } from "./types";
import type { ProjectSettingsState } from "./useProjectSettings";

// The map and charts are most of this page's JavaScript and only show here, so they load with the tab.
const GeoAnalyticsSection = dynamic(
  () => import("@/components/dashboard/GeoAnalyticsSection").then((module) => module.GeoAnalyticsSection),
  { ssr: false, loading: () => <Skeleton className="h-[320px]" /> },
);

export function ProvidersTab({ page, project }: { page: ProjectSettingsState; project: ProjectData }) {
  const {
    settingsTabClass,
    defaultProvider,
    setDefaultProvider,
    setProviderSettingsDirty,
    defaultModel,
    setDefaultModel,
    requestsPerMinute,
    setRequestsPerMinute,
    tokensPerDay,
    setTokensPerDay,
    concurrentRequests,
    setConcurrentRequests,
    enableFallback,
    setEnableFallback,
    fallbackProvider,
    setFallbackProvider,
    fallbackModel,
    setFallbackModel,
    maxRetriesBeforeFallback,
    setMaxRetriesBeforeFallback,
    circuitBreakerEnabled,
    setCircuitBreakerEnabled,
    circuitBreakerFailureThreshold,
    setCircuitBreakerFailureThreshold,
    circuitBreakerTimeoutSeconds,
    setCircuitBreakerTimeoutSeconds,
    providerSettingsDirty,
    isSavingProviders,
    setIsSavingProviders,
    queryClient,
  } = page;

  return (
    <TabsContent value="providers" className={settingsTabClass}>
      <SettingsPageLabel
        title="Providers"
        description="Configure model access, routing defaults, and failover behavior."
      />

      {/* Default Provider & Model */}
      <section>
        <div>
          <h2 className="text-sm font-medium">Default provider</h2>
          <p className="text-xs md:text-[10px] text-muted-foreground">Select the default provider and model for requests without explicit model specification.</p>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between px-4 py-3 border-b border-border/30 gap-2 md:gap-0">
            <div className="space-y-0.5">
              <p className="text-sm md:text-xs font-medium">Default provider</p>
              <p className="text-xs md:text-[10px] text-muted-foreground">Used when no provider is specified in API requests.</p>
            </div>
            <Select value={defaultProvider} onValueChange={(v) => { setDefaultProvider(v); setProviderSettingsDirty(true); }}>
              <SelectTrigger className="w-full md:w-48 h-10 md:h-8 text-sm md:text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-64">
                {SUPPORTED_PROVIDERS.map((provider) => (
                  <SelectItem key={provider.id} value={provider.id} className="text-xs">
                    {provider.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col md:flex-row md:items-center md:justify-between px-4 py-3 gap-2 md:gap-0">
            <div className="space-y-0.5">
              <p className="text-sm md:text-xs font-medium">Default model</p>
              <p className="text-xs md:text-[10px] text-muted-foreground">Fallback model when not specified.</p>
            </div>
            <Select value={defaultModel} onValueChange={(v) => { setDefaultModel(v); setProviderSettingsDirty(true); }}>
              <SelectTrigger className="w-full md:w-56 h-10 md:h-8 text-sm md:text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-64">
                {getModelsForProvider(defaultProvider).map((model) => (
                  <SelectItem key={model.id} value={model.id} className="text-xs">
                    {model.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </section>

      {/* Rate Limiting */}
      <section>
        <div>
          <h2 className="text-sm font-medium">Rate limiting</h2>
          <p className="text-xs md:text-[10px] text-muted-foreground">Configure request limits enforced via your Cencori API key.</p>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between px-4 py-3 border-b border-border/30 gap-2 md:gap-0">
            <div className="space-y-0.5">
              <p className="text-sm md:text-xs font-medium">Requests per minute</p>
              <p className="text-xs md:text-[10px] text-muted-foreground">Maximum API requests allowed per minute.</p>
            </div>
            <Input
              value={requestsPerMinute}
              onChange={(e) => { setRequestsPerMinute(e.target.value); setProviderSettingsDirty(true); }}
              className="w-full md:w-24 h-10 md:h-8 text-sm md:text-xs text-right"
            />
          </div>
          <div className="flex flex-col md:flex-row md:items-center md:justify-between px-4 py-3 border-b border-border/30 gap-2 md:gap-0">
            <div className="space-y-0.5">
              <p className="text-sm md:text-xs font-medium">Tokens per day</p>
              <p className="text-xs md:text-[10px] text-muted-foreground">Daily token usage limit across all requests.</p>
            </div>
            <Input
              value={tokensPerDay}
              onChange={(e) => { setTokensPerDay(e.target.value); setProviderSettingsDirty(true); }}
              className="w-full md:w-24 h-10 md:h-8 text-sm md:text-xs text-right"
            />
          </div>
          <div className="flex flex-col md:flex-row md:items-center md:justify-between px-4 py-3 gap-2 md:gap-0">
            <div className="space-y-0.5">
              <p className="text-sm md:text-xs font-medium">Concurrent requests</p>
              <p className="text-xs md:text-[10px] text-muted-foreground">Max simultaneous requests allowed.</p>
            </div>
            <Input
              value={concurrentRequests}
              onChange={(e) => { setConcurrentRequests(e.target.value); setProviderSettingsDirty(true); }}
              className="w-full md:w-24 h-10 md:h-8 text-sm md:text-xs text-right"
            />
          </div>
        </div>
      </section>

      {/* Fallback Configuration */}
      <section data-copilot-spot="failover">
        <div>
          <h2 className="text-sm font-medium">Fallback configuration</h2>
          <p className="text-xs md:text-[10px] text-muted-foreground">Configure automatic failover when primary provider is unavailable.</p>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between px-4 py-3 border-b border-border/30 gap-2 md:gap-0">
            <div className="space-y-0.5">
              <p className="text-sm md:text-xs font-medium">Enable automatic fallback</p>
              <p className="text-xs md:text-[10px] text-muted-foreground">Route to backup provider on failure.</p>
            </div>
            <Checkbox
              checked={enableFallback}
              onCheckedChange={(checked) => { setEnableFallback(!!checked); setProviderSettingsDirty(true); }}
              className="h-5 w-5 md:h-4 md:w-4"
            />
          </div>
          <div className="flex flex-col md:flex-row md:items-center md:justify-between px-4 py-3 border-b border-border/30 gap-2 md:gap-0">
            <div className="space-y-0.5">
              <p className="text-sm md:text-xs font-medium">Fallback provider</p>
              <p className="text-xs md:text-[10px] text-muted-foreground">Used when primary fails.</p>
            </div>
            <Select value={fallbackProvider} onValueChange={(v) => { setFallbackProvider(v); setProviderSettingsDirty(true); }} disabled={!enableFallback}>
              <SelectTrigger className="w-full md:w-48 h-10 md:h-8 text-sm md:text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-64">
                {SUPPORTED_PROVIDERS.filter(p => p.id !== defaultProvider).map((provider) => (
                  <SelectItem key={provider.id} value={provider.id} className="text-xs">
                    {provider.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col md:flex-row md:items-center md:justify-between px-4 py-3 border-b border-border/30 gap-2 md:gap-0">
            <div className="space-y-0.5">
              <p className="text-sm md:text-xs font-medium">Fallback model</p>
              <p className="text-xs md:text-[10px] text-muted-foreground">Leave empty to auto-map from the primary model.</p>
            </div>
            <Select value={fallbackModel || '__auto__'} onValueChange={(v) => { setFallbackModel(v === '__auto__' ? '' : v); setProviderSettingsDirty(true); }} disabled={!enableFallback}>
              <SelectTrigger className="w-full md:w-56 h-10 md:h-8 text-sm md:text-xs">
                <SelectValue placeholder="Auto (default)" />
              </SelectTrigger>
              <SelectContent className="max-h-64">
                <SelectItem value="__auto__" className="text-xs">Auto (default)</SelectItem>
                {getModelsForProvider(fallbackProvider).map((model) => (
                  <SelectItem key={model.id} value={model.id} className="text-xs">
                    {model.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col md:flex-row md:items-center md:justify-between px-4 py-3 gap-2 md:gap-0">
            <div className="space-y-0.5">
              <p className="text-sm md:text-xs font-medium">Max retries before fallback</p>
              <p className="text-xs md:text-[10px] text-muted-foreground">Attempts before switching provider.</p>
            </div>
            <Input
              value={maxRetriesBeforeFallback}
              onChange={(e) => { setMaxRetriesBeforeFallback(e.target.value); setProviderSettingsDirty(true); }}
              className="w-full md:w-24 h-10 md:h-8 text-sm md:text-xs text-right"
              disabled={!enableFallback}
            />
          </div>
        </div>
      </section>

      {/* Circuit Breaker Configuration */}
      <section>
        <div>
          <h2 className="text-sm font-medium">Circuit breaker</h2>
          <p className="text-xs md:text-[10px] text-muted-foreground">Configure automatic provider isolation when failures are detected.</p>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between px-4 py-3 border-b border-border/30 gap-2 md:gap-0">
            <div className="space-y-0.5">
              <p className="text-sm md:text-xs font-medium">Enable circuit breaker</p>
              <p className="text-xs md:text-[10px] text-muted-foreground">Automatically isolate failing providers to prevent cascading failures.</p>
            </div>
            <Checkbox
              checked={circuitBreakerEnabled}
              onCheckedChange={(checked) => { setCircuitBreakerEnabled(!!checked); setProviderSettingsDirty(true); }}
              className="h-5 w-5 md:h-4 md:w-4"
            />
          </div>
          <div className="flex flex-col md:flex-row md:items-center md:justify-between px-4 py-3 border-b border-border/30 gap-2 md:gap-0">
            <div className="space-y-0.5">
              <p className="text-sm md:text-xs font-medium">Failure threshold</p>
              <p className="text-xs md:text-[10px] text-muted-foreground">Consecutive failures before circuit opens.</p>
            </div>
            <Input
              type="number"
              min="1"
              max="50"
              value={circuitBreakerFailureThreshold}
              onChange={(e) => { setCircuitBreakerFailureThreshold(e.target.value); setProviderSettingsDirty(true); }}
              className="w-full md:w-24 h-10 md:h-8 text-sm md:text-xs text-right"
              disabled={!circuitBreakerEnabled}
            />
          </div>
          <div className="flex flex-col md:flex-row md:items-center md:justify-between px-4 py-3 gap-2 md:gap-0">
            <div className="space-y-0.5">
              <p className="text-sm md:text-xs font-medium">Recovery timeout</p>
              <p className="text-xs md:text-[10px] text-muted-foreground">Seconds before retrying a failed provider.</p>
            </div>
            <Input
              type="number"
              min="10"
              max="600"
              value={circuitBreakerTimeoutSeconds}
              onChange={(e) => { setCircuitBreakerTimeoutSeconds(e.target.value); setProviderSettingsDirty(true); }}
              className="w-full md:w-24 h-10 md:h-8 text-sm md:text-xs text-right"
              disabled={!circuitBreakerEnabled}
            />
          </div>
        </div>
      </section>

      {/* Save Button */}
      <div className="flex items-center justify-between pt-2">
        <p className="text-xs text-muted-foreground">
          {providerSettingsDirty ? "You have unsaved changes" : "All changes saved"}
        </p>
        <Button
          size="sm"
          className="h-8 text-xs"
          disabled={!providerSettingsDirty || isSavingProviders}
          onClick={async () => {
            setIsSavingProviders(true);
            try {
              const response = await fetch(`/api/projects/${project.id}/settings`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  default_provider: defaultProvider,
                  default_model: defaultModel,
                  requests_per_minute: parseInt(requestsPerMinute),
                  tokens_per_day: parseInt(tokensPerDay),
                  concurrent_requests: parseInt(concurrentRequests),
                  enable_fallback: enableFallback,
                  fallback_provider: fallbackProvider,
                  fallback_model: fallbackModel || null,
                  max_retries_before_fallback: parseInt(maxRetriesBeforeFallback),
                  circuit_breaker_enabled: circuitBreakerEnabled,
                  circuit_breaker_failure_threshold: parseInt(circuitBreakerFailureThreshold),
                  circuit_breaker_timeout_seconds: parseInt(circuitBreakerTimeoutSeconds),
                }),
              });
              if (!response.ok) throw new Error('Failed to save settings');
              toast.success('Provider settings saved');
              setProviderSettingsDirty(false);
              // Refresh rate limits in Infrastructure tab to reflect new settings
              queryClient.invalidateQueries({ queryKey: ["rateLimits", project.id] });
              queryClient.invalidateQueries({ queryKey: ["providerSettings", project.id] });
            } catch {
              toast.error('Failed to save settings');
            } finally {
              setIsSavingProviders(false);
            }
          }}
        >
          {isSavingProviders ? (
            <>
              <Spinner className="h-3 w-3 mr-1.5" />
              Saving...
            </>
          ) : (
            'Save changes'
          )}
        </Button>
      </div>

      {/* Geographic Usage */}
      <section>
        <div>
          <h2 className="text-sm font-medium">Requests by Geography</h2>
          <p className="text-xs text-muted-foreground">Monitor API request distribution by country.</p>
        </div>
        <GeoAnalyticsSection projectId={project.id} />
      </section>
    </TabsContent>
  );
}

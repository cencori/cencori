"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  Globe,
  Clock,
  RefreshCw as ArrowPathIcon,
  Server,
  Webhook,
  MoreHorizontal,
  Trash2,
} from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { MinimalScrollArea } from "@/components/ui/scroll-area";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { TabsContent } from "@/components/ui/tabs";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { Checkbox } from "@/components/ui/checkbox";
import { SUPPORTED_PROVIDERS } from "@/lib/providers/config";
import { SettingsPageLabel } from "./SettingsPageLabel";
import { PLATFORM_REGION, WEBHOOK_EVENTS } from "./constants";
import { type ProjectData } from "./types";
import type { ProjectSettingsState } from "./useProjectSettings";

export function InfrastructureTab({ page, project }: { page: ProjectSettingsState; project: ProjectData }) {
  const {
    settingsTabClass,
    providerSettings,
    versions,
    refetchProviders,
    providersLoading,
    providers,
    rateLimits,
    showWebhookDialog,
    setShowWebhookDialog,
    webhookName,
    setWebhookName,
    webhookUrl,
    setWebhookUrl,
    webhookEvents,
    toggleWebhookEvent,
    createWebhookMutation,
    webhooks,
    deleteWebhookMutation,
  } = page;

  return (
    <TabsContent value="infrastructure" className={settingsTabClass}>
      <SettingsPageLabel
        title="Infrastructure"
        description="Inspect the proxy runtime, service health, and request limits."
      />

      {/* Proxy Instance */}
      <section>
        <div className="space-y-0.5">
          <h2 className="text-sm font-medium">Proxy instance</h2>
          <p className="text-[10px] text-muted-foreground">Your primary proxy endpoint and region.</p>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
          <div className="flex items-center justify-between px-4 py-3">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                <Globe className="h-4 w-4 text-emerald-500" />
              </div>
              <div className="space-y-0.5">
                <p className="text-xs font-medium">Primary Proxy</p>
                <p className="text-[10px] text-muted-foreground">
                  {PLATFORM_REGION.name}
                </p>
              </div>
            </div>
            <span className="text-lg">{PLATFORM_REGION.flag}</span>
          </div>
        </div>
      </section>

      {/* Default AI Configuration */}
      <section>
        <div className="space-y-0.5">
          <h2 className="text-sm font-medium">Default AI configuration</h2>
          <p className="text-[10px] text-muted-foreground">Configure in Providers tab.</p>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
          <div className="divide-y divide-border/30">
            <div className="flex items-center justify-between px-4 py-2.5">
              <span className="text-[10px] text-muted-foreground">Default provider</span>
              <span className="text-[10px] font-medium">
                {SUPPORTED_PROVIDERS.find(p => p.id === providerSettings?.settings?.default_provider)?.name || 'OpenAI'}
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-2.5">
              <span className="text-[10px] text-muted-foreground">Default Model</span>
              <span className="text-[10px] font-mono">
                {providerSettings?.settings?.default_model || 'groq/compound-mini'}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Service Versions */}
      <section>
        <div>
          <h2 className="text-sm font-medium">Service versions</h2>
          <p className="mt-1 text-[10px] leading-4 text-muted-foreground">Runtime versions currently serving this project.</p>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
          <div className="divide-y divide-border/30">
            <div className="flex justify-between px-4 py-2.5">
              <span className="text-[10px] text-muted-foreground">SDK version</span>
              <span className="font-mono text-[10px]">{versions?.sdk || '—'}</span>
            </div>
            <div className="flex justify-between px-4 py-2.5">
              <span className="text-[10px] text-muted-foreground">API version</span>
              <span className="font-mono text-[10px]">{versions?.api || '—'}</span>
            </div>
            <div className="flex justify-between px-4 py-2.5">
              <span className="text-[10px] text-muted-foreground">Proxy version</span>
              <span className="font-mono text-[10px]">{versions?.proxy || '—'}</span>
            </div>
          </div>
        </div>
      </section>

      {/* Provider Connections */}
      <section>
        <div>
          <h2 className="text-sm font-medium">Provider connections</h2>
          <p className="mt-1 text-[10px] leading-4 text-muted-foreground">Live availability and latency across configured providers.</p>
        </div>
        <div className="min-w-0 space-y-3">
          <div className="flex justify-end">
            <Button
              size="sm"
              className="h-7 text-xs"
              onClick={() => refetchProviders()}
              disabled={providersLoading}
            >
              {providersLoading ? 'Refreshing...' : 'Refresh'}
            </Button>
          </div>
          <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
            <MinimalScrollArea className="max-h-[104px]">
              <div className="divide-y divide-border/30">
                {providersLoading && providers.length === 0 ? (
                  <>
                    <div className="flex items-center justify-between px-4 py-2">
                      <Skeleton className="h-3 w-16" />
                      <Skeleton className="h-3 w-10" />
                    </div>
                    <div className="flex items-center justify-between px-4 py-2">
                      <Skeleton className="h-3 w-20" />
                      <Skeleton className="h-3 w-10" />
                    </div>
                  </>
                ) : providers.length > 0 ? (
                  providers.map((provider) => (
                    <div key={provider.name} className="flex items-center justify-between px-4 py-2">
                      <div className="flex items-center gap-2">
                        <span className={`w-1.5 h-1.5 rounded-full ${provider.status === 'healthy' ? 'bg-emerald-500' :
                          provider.status === 'degraded' ? 'bg-amber-500' : 'bg-red-500'
                          }`} />
                        <span className="text-[10px]">{provider.name}</span>
                        {provider.circuit?.state === 'open' && (
                          <span className="text-[8px] px-1 py-0.5 rounded bg-red-500/10 text-red-500 font-medium">
                            CIRCUIT OPEN
                          </span>
                        )}
                        {provider.circuit?.state === 'half-open' && (
                          <span className="text-[8px] px-1 py-0.5 rounded bg-amber-500/10 text-amber-500 font-medium">
                            TESTING
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {provider.circuit && provider.circuit.failures > 0 && (
                          <span className="text-[9px] text-muted-foreground">
                            {provider.circuit.failures} failures
                          </span>
                        )}
                        <span className="text-[10px] text-muted-foreground">
                          {provider.latency ? `${provider.latency}ms` : provider.error || 'N/A'}
                        </span>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="px-4 py-3 text-center">
                    <p className="text-[10px] text-muted-foreground">Click refresh to check providers</p>
                  </div>
                )}
              </div>
            </MinimalScrollArea>
          </div>
        </div>
      </section>

      {/* Rate Limits */}
      <section>
        <div className="space-y-0.5">
          <h2 className="text-sm font-medium">Rate limits</h2>
          <p className="text-[10px] text-muted-foreground">
            Current usage against your {rateLimits?.customLimits ? 'custom limits' : `plan limits (${rateLimits?.tier || 'free'} tier)`}.
            {!rateLimits?.customLimits && ' Configure in Providers tab.'}
          </p>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
          <div className="divide-y divide-border/30">
            <div className="px-4 py-3">
              <div className="flex justify-between text-[10px] mb-1.5">
                <span className="text-muted-foreground">Requests / min</span>
                <span>{rateLimits?.usage.requestsPerMinute.used.toLocaleString() || '—'} / {rateLimits?.usage.requestsPerMinute.limit.toLocaleString() || '—'}</span>
              </div>
              <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full ${(rateLimits?.usage.requestsPerMinute.percentage || 0) > 80 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                  style={{ width: `${rateLimits?.usage.requestsPerMinute.percentage || 0}%` }}
                />
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="flex justify-between text-[10px] mb-1.5">
                <span className="text-muted-foreground">Tokens / day</span>
                <span>{rateLimits?.usage.tokensPerDay.used.toLocaleString() || '—'} / {rateLimits?.usage.tokensPerDay.limit.toLocaleString() || '—'}</span>
              </div>
              <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full ${(rateLimits?.usage.tokensPerDay.percentage || 0) > 80 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                  style={{ width: `${rateLimits?.usage.tokensPerDay.percentage || 0}%` }}
                />
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="flex justify-between text-[10px] mb-1.5">
                <span className="text-muted-foreground">Concurrent requests</span>
                <span>{rateLimits?.usage.concurrentRequests.used || '—'} / {rateLimits?.usage.concurrentRequests.limit || '—'}</span>
              </div>
              <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full ${(rateLimits?.usage.concurrentRequests.percentage || 0) > 80 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                  style={{ width: `${rateLimits?.usage.concurrentRequests.percentage || 0}%` }}
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Request Configuration */}
      <section>
        <div className="space-y-0.5">
          <h2 className="text-sm font-medium">Request configuration</h2>
          <p className="text-[10px] text-muted-foreground">Default settings for request handling. Configure in Providers tab.</p>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
          <div className="divide-y divide-border/30">
            <div className="flex items-center justify-between px-4 py-2.5">
              <div className="flex items-center gap-2">
                <Clock className="h-3 w-3 text-muted-foreground" />
                <span className="text-[10px]">Request timeout</span>
              </div>
              <span className="text-[10px] font-mono">{project?.request_timeout_seconds || 30}s</span>
            </div>
            <div className="flex items-center justify-between px-4 py-2.5">
              <div className="flex items-center gap-2">
                <ArrowPathIcon strokeWidth={1.5} className="h-3 w-3 text-muted-foreground" />
                <span className="text-[10px]">Max retries before fallback</span>
              </div>
              <span className="text-[10px] font-mono">{providerSettings?.settings?.max_retries_before_fallback ?? 3}</span>
            </div>
            <div className="flex items-center justify-between px-4 py-2.5">
              <div className="flex items-center gap-2">
                <Server className="h-3 w-3 text-muted-foreground" />
                <span className="text-[10px]">Automatic fallback</span>
              </div>
              <span className={`text-[10px] font-mono ${providerSettings?.settings?.enable_fallback ? 'text-emerald-500' : 'text-muted-foreground'}`}>
                {providerSettings?.settings?.enable_fallback ? 'Enabled' : 'Disabled'}
              </span>
            </div>
            {providerSettings?.settings?.enable_fallback && (
              <div className="flex items-center justify-between px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <Server className="h-3 w-3 text-muted-foreground" />
                  <span className="text-[10px]">Fallback provider</span>
                </div>
                <span className="text-[10px] font-mono capitalize">
                  {SUPPORTED_PROVIDERS.find(p => p.id === providerSettings?.settings?.fallback_provider)?.name || providerSettings?.settings?.fallback_provider || 'None'}
                </span>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Webhooks */}
      <section>
        <div className="space-y-0.5">
          <h2 className="text-sm font-medium">Webhooks</h2>
          <p className="text-[10px] text-muted-foreground">HTTP callbacks for request events.</p>
        </div>
        <div className="min-w-0 space-y-3">
          <div className="flex justify-end">
            <Dialog open={showWebhookDialog} onOpenChange={setShowWebhookDialog}>
              <DialogTrigger asChild>
                <Button size="sm" className="h-7 text-xs">
                  Add webhook
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-md">
                <DialogHeader>
                  <DialogTitle>Create Webhook</DialogTitle>
                  <DialogDescription className="text-xs">
                    Add a webhook to receive real-time event notifications.
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-4 py-2">
                  <div className="space-y-2">
                    <Label htmlFor="webhook-name" className="text-xs">Name</Label>
                    <Input
                      id="webhook-name"
                      placeholder="My Webhook"
                      value={webhookName}
                      onChange={(e) => setWebhookName(e.target.value)}
                      className="h-8 text-sm"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="webhook-url" className="text-xs">Endpoint URL</Label>
                    <Input
                      id="webhook-url"
                      placeholder="https://your-server.com/webhook"
                      value={webhookUrl}
                      onChange={(e) => setWebhookUrl(e.target.value)}
                      className="h-8 text-sm"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label className="text-xs">Events</Label>
                    <div className="grid grid-cols-2 gap-2">
                      {WEBHOOK_EVENTS.map((event) => (
                        <div key={event.value} className="flex items-center gap-2">
                          <Checkbox
                            id={event.value}
                            checked={webhookEvents.includes(event.value)}
                            onCheckedChange={() => toggleWebhookEvent(event.value)}
                          />
                          <label htmlFor={event.value} className="text-[10px] cursor-pointer">
                            {event.label}
                          </label>
                        </div>
                      ))}
                      </div>
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="ghost" size="sm" onClick={() => setShowWebhookDialog(false)}>
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => createWebhookMutation.mutate({ name: webhookName, url: webhookUrl, events: webhookEvents })}
                    disabled={createWebhookMutation.isPending || !webhookName || !webhookUrl}
                  >
                    {createWebhookMutation.isPending ? 'Creating...' : 'Create'}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
          <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
            {webhooks.length === 0 ? (
              <div className="flex items-center justify-between px-4 py-3">
                <div className="flex items-center gap-3">
                  <Webhook className="h-4 w-4 text-muted-foreground" />
                  <div className="space-y-0.5">
                    <p className="text-xs font-medium">No webhooks configured</p>
                    <p className="text-[10px] text-muted-foreground">Add webhooks to receive real-time events.</p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="divide-y divide-border/30">
                {webhooks.map((webhook) => (
                  <div key={webhook.id} className="flex items-center justify-between px-4 py-2.5">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${webhook.is_active ? 'bg-emerald-500' : 'bg-muted-foreground'
                        }`} />
                      <div className="min-w-0">
                        <p className="text-xs font-medium truncate">{webhook.name}</p>
                        <p className="text-[10px] text-muted-foreground truncate">{webhook.url}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-muted-foreground">
                        {webhook.events.length} event{webhook.events.length !== 1 ? 's' : ''}
                      </span>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" className="h-6 w-6">
                            <MoreHorizontal className="h-3 w-3" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            className="text-red-500 text-xs"
                            onClick={() => deleteWebhookMutation.mutate(webhook.id)}
                          >
                            <Trash2 className="h-3 w-3 mr-2" />
                            Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
    </TabsContent>
  );
}

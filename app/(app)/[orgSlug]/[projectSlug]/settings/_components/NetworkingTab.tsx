"use client";

import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { TabsContent } from "@/components/ui/tabs";
import { SettingsPageLabel } from "./SettingsPageLabel";
import { GATEWAY_ENDPOINT, PLATFORM_REGION } from "./constants";
import type { ProjectSettingsState } from "./useProjectSettings";

export function NetworkingTab({ page }: { page: ProjectSettingsState }) {
  const {
    settingsTabClass,
    handleCopyEndpoint,
    copiedEndpoint,
    networkPolicyLoading,
    networkAccessMode,
    setNetworkAccessMode,
    setNetworkPolicyDirty,
    allowedCidrsText,
    setAllowedCidrsText,
    networkPolicyDirty,
    isSavingNetworkPolicy,
    handleSaveNetworkPolicy,
  } = page;

  return (
    <TabsContent value="networking" className={settingsTabClass}>
      <SettingsPageLabel
        title="Networking"
        description="Control how traffic reaches this project and where its data plane runs."
      />

      <section>
        <div className="space-y-0.5">
          <h2 className="text-sm font-medium">API endpoint</h2>
          <p className="text-[10px] leading-4 text-muted-foreground">
            The public endpoint used by every environment in this project.
          </p>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
          <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-0.5">
              <p className="text-xs font-medium">API base URL</p>
              <p className="truncate font-mono text-[10px] text-muted-foreground">{GATEWAY_ENDPOINT}</p>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="h-7 shrink-0 px-3 text-xs dark:bg-white dark:text-black dark:hover:bg-white/90"
              onClick={handleCopyEndpoint}
            >
              {copiedEndpoint ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <div className="grid border-t border-border/30 sm:grid-cols-3 sm:divide-x sm:divide-border/30">
            <div className="px-4 py-3">
              <p className="text-[10px] text-muted-foreground">Data-plane region</p>
              <p className="mt-1 text-xs">{PLATFORM_REGION.name} <span className="font-mono text-muted-foreground">{PLATFORM_REGION.code}</span></p>
            </div>
            <div className="border-t border-border/30 px-4 py-3 sm:border-t-0">
              <p className="text-[10px] text-muted-foreground">Transport</p>
              <p className="mt-1 text-xs">HTTPS · TLS 1.2+</p>
            </div>
            <div className="border-t border-border/30 px-4 py-3 sm:border-t-0">
              <p className="text-[10px] text-muted-foreground">Edge routing</p>
              <p className="mt-1 text-xs">Anycast ingress</p>
            </div>
          </div>
        </div>
      </section>

      <section>
        <div className="space-y-0.5">
          <h2 className="text-sm font-medium">Source policy</h2>
          <p className="text-[10px] leading-4 text-muted-foreground">
            Restrict API traffic to trusted IPv4 and IPv6 networks.
          </p>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
          {networkPolicyLoading ? (
            <div className="space-y-3 px-4 py-4">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-0.5">
                  <p className="text-xs font-medium">Access mode</p>
                  <p className="text-[10px] text-muted-foreground">
                    Restricted mode is enforced before rate limits or model routing.
                  </p>
                </div>
                <Select
                  value={networkAccessMode}
                  onValueChange={(value: 'public' | 'restricted') => {
                    setNetworkAccessMode(value);
                    setNetworkPolicyDirty(true);
                  }}
                >
                  <SelectTrigger className="h-8 w-full text-xs sm:w-44">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="public">Public ingress</SelectItem>
                    <SelectItem value="restricted">Restricted ingress</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {networkAccessMode === 'restricted' && (
                <div className="border-t border-border/30 px-4 py-4">
                  <Label htmlFor="network-cidrs" className="text-xs font-medium">Allowed source ranges</Label>
                  <p className="mt-1 text-[10px] leading-4 text-muted-foreground">
                    Add one address or CIDR per line. Exact addresses are stored as /32 or /128 ranges.
                  </p>
                  <Textarea
                    id="network-cidrs"
                    value={allowedCidrsText}
                    onChange={(event) => {
                      setAllowedCidrsText(event.target.value);
                      setNetworkPolicyDirty(true);
                    }}
                    placeholder={'203.0.113.0/24\n2001:db8:1234::/48'}
                    spellCheck={false}
                    className="mt-3 min-h-28 resize-y bg-background/40 font-mono text-xs leading-6"
                  />
                </div>
              )}

              <div className="flex flex-col gap-3 border-t border-border/30 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="max-w-2xl text-[10px] leading-4 text-muted-foreground">
                  Cencori evaluates the connection source at the edge. End-user IP metadata cannot bypass this policy.
                </p>
                <Button
                  size="sm"
                  className="h-7 shrink-0 px-3 text-xs"
                  disabled={!networkPolicyDirty || isSavingNetworkPolicy}
                  onClick={handleSaveNetworkPolicy}
                >
                  {isSavingNetworkPolicy ? 'Saving...' : 'Save'}
                </Button>
              </div>
            </>
          )}
        </div>
      </section>

      <section>
        <div className="space-y-0.5">
          <h2 className="text-sm font-medium">Enforcement path</h2>
          <p className="text-[10px] leading-4 text-muted-foreground">
            Where the policy runs in the request lifecycle.
          </p>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
          <div className="grid sm:grid-cols-3 sm:divide-x sm:divide-border/30">
            <div className="px-4 py-3">
              <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">01 · Edge</p>
              <p className="mt-1.5 text-xs font-medium">Resolve source</p>
              <p className="mt-1 text-[10px] leading-4 text-muted-foreground">Read the trusted connection IP.</p>
            </div>
            <div className="border-t border-border/30 px-4 py-3 sm:border-t-0">
              <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">02 · Policy</p>
              <p className="mt-1.5 text-xs font-medium">Match network</p>
              <p className="mt-1 text-[10px] leading-4 text-muted-foreground">Evaluate all configured CIDR ranges.</p>
            </div>
            <div className="border-t border-border/30 px-4 py-3 sm:border-t-0">
              <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground">03 · Cencori</p>
              <p className="mt-1.5 text-xs font-medium">Route or reject</p>
              <p className="mt-1 text-[10px] leading-4 text-muted-foreground">Block before spend or provider execution.</p>
            </div>
          </div>
        </div>
      </section>
    </TabsContent>
  );
}

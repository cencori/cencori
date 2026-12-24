"use client";

import { Button } from "@/components/ui/button";
import { Copy, MoreHorizontal, Trash2 } from "lucide-react";
import { TabsContent } from "@/components/ui/tabs";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { SettingsPageLabel } from "./SettingsPageLabel";
import { type ApiKeyData } from "./types";
import { ApiKeysNeedAdmin } from "@/components/api-keys/ApiKeysNeedAdmin";
import { useApiKeyAccess } from "@/components/api-keys/useApiKeyAccess";
import type { ProjectSettingsState } from "./useProjectSettings";

export function ApiTab({ page }: { page: ProjectSettingsState }) {
  const {
    settingsTabClass,
    setCreateKeyType,
    setShowCreateKeyDialog,
    publishableKeys,
    handleCopyKey,
    setRevokeTarget,
    secretKeys,
    formatRelativeDate,
    project,
  } = page;
  const { blocked, managers } = useApiKeyAccess(project?.id);

  if (blocked) {
    return (
      <TabsContent value="api" className={settingsTabClass}>
        <SettingsPageLabel
          title="API"
          description="Create and manage credentials used to access this project."
        />
        <ApiKeysNeedAdmin managers={managers} />
      </TabsContent>
    );
  }

  return (
    <TabsContent value="api" className={settingsTabClass}>
      <SettingsPageLabel
        title="API"
        description="Create and manage credentials used to access this project."
      />

      {/* Publishable Keys Section */}
      <section data-copilot-spot="publishable_keys">
        <div>
          <h2 className="text-sm font-medium">Publishable keys</h2>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">Safe for browser use. Requires domain whitelisting for security.</p>
        </div>
        <div className="min-w-0 space-y-3">
          <div className="flex justify-end">
            <Button
              size="sm"
              className="h-7 gap-1.5 text-xs"
              onClick={() => {
                setCreateKeyType('publishable');
                setShowCreateKeyDialog(true);
              }}
            >
              New publishable key
            </Button>
          </div>
          <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(160px,2fr)_auto] gap-4 border-b border-border/30 bg-muted/30 px-4 py-2">
              <span className="text-[10px] font-medium uppercase text-muted-foreground">Name</span>
              <span className="text-[10px] font-medium uppercase text-muted-foreground">API key</span>
              <span className="sr-only text-[10px] font-medium uppercase text-muted-foreground">Actions</span>
            </div>
            {publishableKeys.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-muted-foreground">
                No publishable keys created yet.
              </div>
            ) : (
              <div className="divide-y divide-border/30">
                {publishableKeys.map((k: ApiKeyData) => (
                  <div key={k.id} className="group grid grid-cols-[minmax(0,1fr)_minmax(160px,2fr)_auto] items-center gap-4 px-4 py-3">
                    <span className="truncate text-xs font-medium">{k.name}</span>
                    <div className="flex min-w-0 items-center gap-2">
                      <code className="truncate rounded bg-muted/50 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                        {k.key_prefix}••••••••
                      </code>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                        onClick={() => handleCopyKey(k.key_prefix)}
                      >
                        <Copy className="h-3 w-3" />
                      </Button>
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="h-7 w-7">
                          <MoreHorizontal className="h-3.5 w-3.5" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-32">
                        <DropdownMenuItem
                          className="cursor-pointer text-red-500 focus:bg-red-50 focus:text-red-500"
                          onSelect={() => setRevokeTarget({ id: k.id, name: k.name, prefix: k.key_prefix })}
                        >
                          <Trash2 className="mr-2 h-3.5 w-3.5" />
                          Revoke key
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Secret Keys Section */}
      <section data-copilot-spot="secret_keys">
        <div>
          <h2 className="text-sm font-medium">Secret keys</h2>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">Server-side keys. Keep them private and never share with models.</p>
        </div>
        <div className="min-w-0 space-y-3">
          <div className="flex justify-end">
            <Button
              size="sm"
              className="h-7 gap-1.5 text-xs"
              onClick={() => {
                setCreateKeyType('secret');
                setShowCreateKeyDialog(true);
              }}
            >
              New secret key
            </Button>
          </div>
          <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(160px,2fr)_auto] gap-4 border-b border-border/30 bg-muted/30 px-4 py-2">
              <span className="text-[10px] font-medium uppercase text-muted-foreground">Name</span>
              <span className="text-[10px] font-medium uppercase text-muted-foreground">API key</span>
              <span className="sr-only text-[10px] font-medium uppercase text-muted-foreground">Actions</span>
            </div>
            {secretKeys.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-muted-foreground">
                No secret keys created yet.
              </div>
            ) : (
              <div className="divide-y divide-border/30">
                {secretKeys.map((k: ApiKeyData) => (
                  <div key={k.id} className="group grid grid-cols-[minmax(0,1fr)_minmax(160px,2fr)_auto] items-center gap-4 px-4 py-3">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="truncate text-xs font-medium">{k.name}</span>
                      <span className="text-[10px] text-muted-foreground">Created {formatRelativeDate(k.created_at)}</span>
                    </div>
                    <div className="flex min-w-0 items-center gap-2">
                      <code className="truncate rounded bg-muted/50 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                        {k.key_prefix}••••••••
                      </code>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                        onClick={() => handleCopyKey(k.key_prefix)}
                      >
                        <Copy className="h-3 w-3" />
                      </Button>
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="h-7 w-7">
                          <MoreHorizontal className="h-3.5 w-3.5" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-32">
                        <DropdownMenuItem
                          className="cursor-pointer text-red-500 focus:bg-red-50 focus:text-red-500"
                          onSelect={() => setRevokeTarget({ id: k.id, name: k.name, prefix: k.key_prefix })}
                        >
                          <Trash2 className="mr-2 h-3.5 w-3.5" />
                          Revoke key
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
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

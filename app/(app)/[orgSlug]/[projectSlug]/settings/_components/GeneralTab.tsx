"use client";

import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Check, Copy, AlertTriangle, Trash2 } from "lucide-react";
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
import { ResponseCachingSetting, PiiProtectionSetting, ZeroRetentionSetting } from "@/components/dashboard/ProjectRequestSettings";
import { SettingsPageLabel } from "./SettingsPageLabel";
import { type ProjectData } from "./types";
import type { ProjectSettingsState } from "./useProjectSettings";

export function GeneralTab({ page, project }: { page: ProjectSettingsState; project: ProjectData }) {
  const {
    settingsTabClass,
    projectName,
    setProjectName,
    isSaving,
    handleCopy,
    copiedSlug,
    handleSave,
    hasNameChanges,
    showDeleteDialog,
    setShowDeleteDialog,
    deleteConfirmName,
    setDeleteConfirmName,
    handleDeleteProject,
  } = page;

  return (
    <TabsContent value="general" className={settingsTabClass}>
      <SettingsPageLabel
        title="General"
        description="Manage this project's name and stable identifier."
      />

      {/* General Settings */}
      <section>
        <div className="space-y-0.5">
          <h2 className="text-sm font-medium">Project identity</h2>
          <p className="text-xs text-muted-foreground md:text-[10px]">The name and stable identifier used across Cencori.</p>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
          {/* Project Name */}
          <div className="flex flex-col md:flex-row md:items-center md:justify-between px-4 py-3 border-b border-border/30 gap-2 md:gap-0">
            <div className="space-y-0.5">
              <p className="text-sm md:text-xs font-medium">Project name</p>
              <p className="text-xs md:text-[10px] text-muted-foreground">Displayed throughout the dashboard.</p>
            </div>
            <Input
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              className="w-full md:w-64 h-10 md:h-8 text-sm"
              maxLength={48}
              disabled={isSaving}
            />
          </div>
          {/* Project ID */}
          <div className="flex flex-col md:flex-row md:items-center md:justify-between px-4 py-3 gap-2 md:gap-0 border-b border-border/30">
            <div className="space-y-0.5">
              <p className="text-sm md:text-xs font-medium">Project ID</p>
              <p className="text-xs md:text-[10px] text-muted-foreground">Reference used in APIs and URLs.</p>
            </div>
            <div className="flex items-center gap-2">
              <span className="px-3 py-1.5 md:py-1 bg-muted/50 rounded-md font-mono text-sm md:text-xs text-muted-foreground">
                {project.slug}
              </span>
              <Button variant="outline" size="sm" className="h-8 md:h-7 text-xs gap-1.5" onClick={handleCopy}>
                {copiedSlug ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                Copy
              </Button>
            </div>
          </div>
          <div className="flex justify-end bg-background/25 px-4 py-3">
            <Button size="sm" className="h-7 px-3 text-xs" onClick={handleSave} disabled={isSaving || !hasNameChanges}>
              {isSaving ? "Saving…" : "Save"}
            </Button>
          </div>
        </div>
      </section>

      {/* Data protection */}
      <section data-copilot-spot="request_handling">
        <div className="space-y-0.5">
          <h2 className="text-sm font-medium">Request handling</h2>
          <p className="text-xs text-muted-foreground md:text-[10px]">Optional behaviour for requests sent through this project. All are off by default.</p>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/35 bg-muted/30">
          <div className="border-b border-border/30">
            <ResponseCachingSetting projectId={project.id} />
          </div>
          <div className="border-b border-border/30">
            <PiiProtectionSetting projectId={project.id} />
          </div>
          <ZeroRetentionSetting projectId={project.id} />
        </div>
      </section>

      {/* Delete Project */}
      <section>
        <div className="space-y-0.5">
          <h2 className="text-sm font-medium">Delete project</h2>
          <p className="text-xs md:text-[10px] text-muted-foreground">Permanently remove your project and its data.</p>
        </div>
        <div className="rounded-lg border border-red-500/30 bg-red-500/5 overflow-hidden">
          <div className="px-4 py-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="h-5 w-5 md:h-4 md:w-4 text-red-500 mt-0.5 shrink-0" />
              <div className="space-y-2.5 md:space-y-2 flex-1">
                <div className="space-y-0.5">
                  <p className="text-sm md:text-xs font-medium">Deleting this project will remove all data.</p>
                  <p className="text-xs md:text-[10px] text-muted-foreground">
                    This includes API keys, logs, and observability data. This action cannot be undone.
                  </p>
                </div>
                <Dialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
                  <DialogTrigger asChild>
                    <Button variant="destructive" size="sm" className="w-full md:w-auto h-10 md:h-7 text-sm md:text-xs gap-1.5">
                      <Trash2 className="h-4 w-4 md:h-3 md:w-3" />
                      Delete project
                    </Button>
                  </DialogTrigger>
                  <DialogContent className="max-w-sm">
                    <DialogHeader>
                      <DialogTitle>Delete project</DialogTitle>
                      <DialogDescription className="text-xs">
                        Type <span className="font-mono font-medium text-foreground">{project.name}</span> to confirm.
                      </DialogDescription>
                    </DialogHeader>
                    <Input
                      placeholder={project.name}
                      value={deleteConfirmName}
                      onChange={(e) => setDeleteConfirmName(e.target.value)}
                      className="h-9"
                    />
                    <DialogFooter>
                      <Button variant="ghost" size="sm" onClick={() => setShowDeleteDialog(false)}>
                        Cancel
                      </Button>
                      <Button
                        variant="destructive"
                        size="sm"
                        onClick={handleDeleteProject}
                        disabled={deleteConfirmName !== project.name}
                      >
                        Delete
                      </Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
              </div>
            </div>
          </div>
        </div>
      </section>
    </TabsContent>
  );
}

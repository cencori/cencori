"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { GenerateKeyDialog } from "@/components/api-keys/GenerateKeyDialog";
import { type ProjectSettingsTab, type PageProps } from "./_components/types";
import { SettingsPageLabel } from "./_components/SettingsPageLabel";
import { useProjectSettings } from "./_components/useProjectSettings";
import { GeneralTab } from "./_components/GeneralTab";
import { BudgetTab } from "./_components/BudgetTab";
import { ProvidersTab } from "./_components/ProvidersTab";
import { InfrastructureTab } from "./_components/InfrastructureTab";
import { NetworkingTab } from "./_components/NetworkingTab";
import { IntegrationsTab } from "./_components/IntegrationsTab";
import { ApiTab } from "./_components/ApiTab";
import { WebhooksTab } from "./_components/WebhooksTab";

export default function ProjectSettingsPage({ params }: PageProps) {
  const page = useProjectSettings(params);
  const { identityLoading, error, project, activeSettingsTab, settingsTabClass, revokeTarget, setRevokeTarget, revoking, confirmRevokeKey, showCreateKeyDialog, setShowCreateKeyDialog, createKeyType, refetchApiKeys, showSuggestModal, setShowSuggestModal, suggestion, setSuggestion, isSubmittingSuggestion, setIsSubmittingSuggestion } = page;

  const SETTINGS_TAB_META: Record<ProjectSettingsTab, { title: string; description: string }> = {
    general: { title: "General", description: "Manage this project's name and stable identifier." },
    budget: { title: "Budget", description: "Set spending limits and monitor project costs." },
    providers: { title: "Providers", description: "Configure model access, routing defaults, and failover behavior." },
    infrastructure: { title: "Infrastructure", description: "Inspect the proxy runtime, service health, and request limits." },
    networking: { title: "Networking", description: "Control how traffic reaches this project and where its data plane runs." },
    integrations: { title: "Integrations", description: "Connect external services to this project's workflows." },
    api: { title: "API", description: "Create and manage credentials used to access this project." },
    webhooks: { title: "Webhooks", description: "Send real-time notifications to your endpoints when events occur." },
  };

  if (!identityLoading && (error || !project)) {
    return (
      <div className="flex items-center justify-center min-h-[50vh]">
        <p className="text-sm text-red-500">{error?.message || "Project not found."}</p>
      </div>
    );
  }

  // Phones: no side or top padding of its own; the layout's spacing is enough.
  return (
    <main className="w-full max-w-[1180px] mx-auto px-0 pt-0 pb-12 sm:px-6 sm:pt-12 lg:px-10">
      <Tabs value={activeSettingsTab} className="space-y-0">
        {identityLoading || !project ? (
          <TabsContent value={activeSettingsTab} className={settingsTabClass}>
            <SettingsPageLabel
              title={SETTINGS_TAB_META[activeSettingsTab].title}
              description={SETTINGS_TAB_META[activeSettingsTab].description}
            />
            <div className="space-y-3 pt-7">
              <Skeleton className="h-[120px]" />
              <Skeleton className="h-[120px]" />
              <Skeleton className="h-[200px]" />
            </div>
          </TabsContent>
        ) : (
          <>
        {/* GENERAL TAB */}
        <GeneralTab page={page} project={project} />

        {/* BUDGET TAB */}
        <BudgetTab page={page} project={project} />

        {/* PROVIDERS TAB */}
        <ProvidersTab page={page} project={project} />

        {/* INFRASTRUCTURE TAB */}
        <InfrastructureTab page={page} project={project} />

        {/* NETWORKING TAB */}
        <NetworkingTab page={page} />

        {/* INTEGRATIONS TAB */}
        <IntegrationsTab page={page} />

        {/* API TAB */}
        <ApiTab page={page} />
        <WebhooksTab page={page} />
          </>
        )}
      </Tabs>

      {/* Revoke Key Confirmation */}
      <AlertDialog open={!!revokeTarget} onOpenChange={(open) => !open && setRevokeTarget(null)}>
        <AlertDialogContent className="max-w-sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke API key</AlertDialogTitle>
            <AlertDialogDescription className="text-xs">
              Are you sure you want to revoke <span className="font-medium text-foreground">{revokeTarget?.name}</span>?
              Applications using this key will immediately fail.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={revoking}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-500 hover:bg-red-600 focus:ring-red-500"
              onClick={(e) => { e.preventDefault(); confirmRevokeKey(); }}
              disabled={revoking}
            >
              {revoking ? "Revoking..." : "Revoke Key"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Generate Key Dialog */}
      {!identityLoading && project && (
        <GenerateKeyDialog
          open={showCreateKeyDialog}
          onOpenChange={setShowCreateKeyDialog}
          projectId={project.id}
          defaultKeyType={createKeyType}
          onKeyGenerated={() => refetchApiKeys()}
        />
      )}

      {/* Suggest Integration Dialog */}
      <Dialog open={showSuggestModal} onOpenChange={setShowSuggestModal}>
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle className="text-sm">Suggest an integration</DialogTitle>
            <DialogDescription className="text-xs">
              Tell us which tool you&apos;d like to see integrated with Cencori.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-3">
            <div className="space-y-1.5">
              <Label className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">Tool name</Label>
              <Input
                placeholder="e.g. LangSmith, Weights & Biases"
                value={suggestion}
                onChange={(e) => setSuggestion(e.target.value)}
                className="h-8 text-xs"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              size="sm"
              className="w-full text-xs h-8"
              disabled={!suggestion.trim() || isSubmittingSuggestion}
              onClick={async () => {
                setIsSubmittingSuggestion(true);
                try {
                  // Send to feedback API if exists, or just log for now
                  await fetch('/api/feedback', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      type: 'integration_suggestion',
                      content: suggestion,
                      project_id: project?.id
                    })
                  }).catch(() => { /* fallback to success toast anyway */ });

                  toast.success("Thanks! We've received your suggestion.");
                  setSuggestion("");
                  setShowSuggestModal(false);
                } finally {
                  setIsSubmittingSuggestion(false);
                }
              }}
            >
              {isSubmittingSuggestion ? <Spinner className="mr-1.5 h-3 w-3 animate-spin" /> : null}
              {isSubmittingSuggestion ? "Submitting..." : "Submit Suggestion"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  );
}

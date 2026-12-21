"use client";

import { Plus } from "lucide-react";
import { TabsContent } from "@/components/ui/tabs";
import { CostGraphIntegration } from "@/components/finops/CostGraphIntegration";
import { CardShell } from "@/components/integrations/CardShell";
import { IntegrationGroup } from "@/components/integrations/IntegrationGroup";
import { SettingsPageLabel } from "./SettingsPageLabel";
import type { ProjectSettingsState } from "./useProjectSettings";

export function IntegrationsTab({ page }: { page: ProjectSettingsState }) {
  const {
    settingsTabClass,
    orgSlug,
    setShowSuggestModal,
  } = page;

  return (
    <TabsContent value="integrations" className={settingsTabClass}>
      <SettingsPageLabel
        title="Integrations"
        description="Connect external services to this project's workflows."
      />

      {/* A div, not a section: sections here are label | content grids, and these groups span the width. */}
      <div className="space-y-8 border-t border-border/35 py-7">
        {/* "More integrations" trails the last group, so it shares a row (and height) with real cards. */}
        <IntegrationGroup label="FinOps">
          <CostGraphIntegration orgSlug={orgSlug} />

          {/* Placeholder for future integrations */}
          <button
            type="button"
            onClick={() => setShowSuggestModal(true)}
            className="h-full rounded-lg text-left transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {/* Stretches to the row, whose height the CostGraph card sets, with its content centred. */}
            <CardShell
              className="flex h-full flex-col justify-center"
              layout="compact"
              icon={Plus}
              title="More integrations"
              description="Suggest a tool for the ecosystem"
            />
          </button>
        </IntegrationGroup>
      </div>
    </TabsContent>
  );
}

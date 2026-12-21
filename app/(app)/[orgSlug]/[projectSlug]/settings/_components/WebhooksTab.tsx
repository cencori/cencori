"use client";

import { TabsContent } from "@/components/ui/tabs";
import { WebhooksManager } from "@/components/dashboard/WebhooksManager";
import { SettingsPageLabel } from "./SettingsPageLabel";
import type { ProjectSettingsState } from "./useProjectSettings";

export function WebhooksTab({ page }: { page: ProjectSettingsState }) {
  const {
    settingsTabClass,
    orgSlug,
    projectSlug,
  } = page;

  return (
    <TabsContent value="webhooks" className={settingsTabClass}>
      <SettingsPageLabel
        title="Webhooks"
        description="Send real-time notifications to your endpoints when events occur."
      />

      <section data-copilot-spot="webhooks">
        <div className="space-y-0.5">
          <h2 className="text-sm font-medium">Event deliveries</h2>
          <p className="text-xs text-muted-foreground md:text-[10px]">Endpoints subscribed to this project&apos;s events.</p>
        </div>
        <div className="min-w-0">
          <WebhooksManager orgSlug={orgSlug} projectSlug={projectSlug} />
        </div>
      </section>
    </TabsContent>
  );
}

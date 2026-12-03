"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { HugeiconsIcon } from "@hugeicons/react";
import Loading03Icon from "@hugeicons/core-free-icons/Loading03Icon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { useAgentWorkspace } from "@/components/agents/AgentWorkspace";
import { postStudioAction, studioQueryKey, useAgentsBasePath } from "@/components/agents/studio";
import { AgentWidget } from "@/components/agents/AgentWidget";
import { AgentWhatsApp } from "@/components/agents/AgentWhatsApp";
import { AgentOwnerAlerts } from "@/components/agents/AgentOwnerAlerts";
import { SettingsCard, SettingsPageLabel, SettingsRow, SettingsSection } from "@/components/agents/settings-layout";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** Who can use the live version, and what each choice means. */
const VISIBILITY = [
    { value: "private", label: "Private", note: "Only your project. Nobody else can find or install it." },
    { value: "tenant", label: "Customers", note: "Only the customers you've installed it for." },
    { value: "unlisted", label: "Unlisted", note: "Anyone with its link can install it. Not listed in the marketplace." },
    { value: "public", label: "Public", note: "Listed in the marketplace for anyone to install." },
];

/** Agent settings: who can use it, the website widget, WhatsApp, owner alerts, and deleting the agent. */
export default function AgentSettingsPage() {
    const { projectId, agent, versions, data, canManage, version, publishedVersion, setVisibility, busy } = useAgentWorkspace();
    // What customers and the marketplace see comes from the live version.
    const visibility = (publishedVersion ?? version)?.visibility ?? "private";
    const router = useRouter();
    const basePath = useAgentsBasePath();
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [confirmName, setConfirmName] = useState("");
    const [deleting, setDeleting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const installs = data.installations.filter((item) => item.agent_id === agent.id).length;
    const matches = confirmName.trim() === agent.name.trim();

    const close = (next: boolean) => {
        if (deleting) return;
        setOpen(next);
        if (!next) { setConfirmName(""); setError(null); }
    };

    const remove = async () => {
        setDeleting(true);
        setError(null);
        try {
            await postStudioAction(projectId, "delete_agent", { agent_id: agent.id });
            // Leave the page before the list refreshes, so it never flashes "agent not found".
            router.replace(basePath);
            toast.success(`${agent.name} deleted`);
            void queryClient.invalidateQueries({ queryKey: studioQueryKey(projectId) });
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "That didn't work. Try again.");
            setDeleting(false);
        }
    };

    return (
        <div>
            <SettingsPageLabel title="Settings" description={`Where ${agent.name} is available, who hears about what it does, and deleting it.`} />

            {version && (
                <SettingsSection id="visibility" title="Visibility" description={`Who can find and install ${agent.name}.`}>
                    <SettingsCard>
                        <SettingsRow label="Who can use it" description={VISIBILITY.find((item) => item.value === visibility)?.note}>
                            <Select value={visibility} onValueChange={(value) => void setVisibility(value)} disabled={!canManage || !!busy}>
                                <SelectTrigger className="h-10 text-sm shadow-none md:h-8 md:w-48" aria-label="Visibility">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {VISIBILITY.map((item) => (
                                        <SelectItem key={item.value} value={item.value} className="text-sm">{item.label}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </SettingsRow>
                    </SettingsCard>
                </SettingsSection>
            )}

            <AgentWidget />

            <AgentWhatsApp />

            <AgentOwnerAlerts />

            <SettingsSection id="delete" title="Delete agent" description="Permanently remove this agent and everything it holds.">
                <SettingsCard danger>
                    <SettingsRow
                        label={`Delete ${agent.name}`}
                        description={<>Removes its {versions.length} {versions.length === 1 ? "version" : "versions"}{installs > 0 ? `, ${installs} customer ${installs === 1 ? "install" : "installs"}` : ""}, its documents and its run history, and takes it off the marketplace. This can&apos;t be undone.</>}
                    >
                        <Button size="sm" className="h-7 shrink-0 bg-red-600 text-xs text-white hover:bg-red-600/90 disabled:opacity-50" onClick={() => setOpen(true)} disabled={!canManage}>
                            Delete agent
                        </Button>
                    </SettingsRow>
                    {!canManage && <p className="border-t border-red-500/20 px-4 py-2.5 text-[11px] text-muted-foreground">Only project admins can delete agents.</p>}
                </SettingsCard>
            </SettingsSection>

            <Dialog open={open} onOpenChange={close}>
                <DialogContent className="sm:max-w-[440px]">
                    <DialogHeader>
                        <DialogTitle className="text-base font-medium">Delete {agent.name}?</DialogTitle>
                        <DialogDescription className="text-xs leading-5">
                            Customers using it lose access right away. Usage already billed stays in your logs.
                        </DialogDescription>
                    </DialogHeader>
                    <label className="block">
                        <span className="mb-1.5 block text-xs">Type <span className="font-medium text-foreground">{agent.name}</span> to confirm</span>
                        <input
                            value={confirmName}
                            onChange={(event) => setConfirmName(event.target.value)}
                            onKeyDown={(event) => { if (event.key === "Enter" && matches && !deleting) void remove(); }}
                            autoFocus
                            className="w-full rounded-md border border-border/50 bg-background px-3 py-2 text-sm outline-none transition-colors focus:border-foreground/25 focus-visible:ring-0"
                        />
                    </label>
                    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
                    <div className="flex justify-end gap-3 pt-1">
                        <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => close(false)} disabled={deleting}>Cancel</Button>
                        <Button size="sm" className="h-7 gap-1.5 text-xs bg-red-600 text-white hover:bg-red-600/90 disabled:opacity-50" onClick={() => void remove()} disabled={!matches || deleting}>
                            {deleting && <HugeiconsIcon icon={Loading03Icon} className="h-3.5 w-3.5 animate-spin" />}
                            Delete agent
                        </Button>
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}

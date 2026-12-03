"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ModelSelect } from "@/components/dashboard/embedded-agents/ModelSelect";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { useAgentWorkspace } from "@/components/agents/AgentWorkspace";
import { MODEL_LOCK_NOTE, usableModels, useAgentModels } from "@/components/agents/studio";
import { readJson, useAgentWidget, widgetEndpoint, widgetQueryKey, type WidgetPayload } from "@/components/agents/widget-preview";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

// Filled with the border colour, no outline: the same fields as Integrations.
const field = "w-full rounded-md bg-border/30 px-3 text-sm outline-none transition-colors placeholder:text-muted-foreground/60 hover:bg-border/40 focus:bg-border/50 disabled:cursor-not-allowed disabled:opacity-60";
const DEFAULT_GREETING = "Hi! How can I help?";
const DEFAULT_TIME_ZONE = "Africa/Lagos";

type AlertsPayload = { alerts: { time_zone: string } & Record<string, unknown>; configured: boolean; can_manage: boolean };

function Field({ label, spot, aside, note, children }: { label: string; spot?: string; aside?: React.ReactNode; note?: React.ReactNode; children: React.ReactNode }) {
    return (
        <section data-copilot-spot={spot}>
            <div className="mb-2 flex items-baseline justify-between gap-3">
                <h2 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</h2>
                {aside && <span className="text-[11px] text-muted-foreground">{aside}</span>}
            </div>
            {children}
            {note && <p className="mt-2 text-xs leading-5 text-muted-foreground">{note}</p>}
        </section>
    );
}

/** "+01:00" for a zone right now. */
function offsetOf(zone: string): string {
    try {
        const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? "";
        const match = /GMT([+-]\d{2}:\d{2})/.exec(name);
        return match ? match[1] : "+00:00";
    } catch {
        return "+00:00";
    }
}

/** Every time zone the browser knows, with its offset, for the picker. */
function useTimeZones(current: string) {
    return useMemo(() => {
        const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [DEFAULT_TIME_ZONE, "UTC"];
        const zones = [...new Set([current, "UTC", ...all])];
        return zones.map((zone) => ({ zone, label: `${zone.replaceAll("_", " ")} (UTC${offsetOf(zone)})` })).sort((a, b) => a.zone.localeCompare(b.zone));
    }, [current]);
}

/** The agent itself: name, model, its time zone, its instructions and how it opens a conversation. */
export default function AgentConfigurePage() {
    const { projectId, agent, form, updateForm, version, visualEditable, editable, simpleVersion, canManage, busy, dirty, saveDraft, discardChanges } = useAgentWorkspace();
    const queryClient = useQueryClient();
    const models = useAgentModels(projectId).data;
    const locked = !visualEditable || !canManage;

    // Kept outside the version (they apply straight away, published or not): the greeting with
    // the website chat's settings, the time zone with the agent's alerts.
    const widgetQuery = useAgentWidget();
    const alertsEndpoint = `/api/projects/${projectId}/embedded-agents/${agent.id}/alerts`;
    const alertsKey = ["agent-alerts", projectId, agent.id];
    const alertsQuery = useQuery({ queryKey: alertsKey, queryFn: async () => readJson<AlertsPayload>(await fetch(alertsEndpoint, { cache: "no-store" })) });
    const appearance = { ...(widgetQuery.data?.defaults ?? {}), ...(widgetQuery.data?.widget?.appearance ?? {}) };
    const savedGreeting = appearance.greeting ?? DEFAULT_GREETING;
    const savedZone = alertsQuery.data?.alerts.time_zone ?? DEFAULT_TIME_ZONE;
    const [greeting, setGreeting] = useState<string | null>(null);
    const [zone, setZone] = useState<string | null>(null);
    const greetingDirty = greeting !== null && greeting.trim() !== savedGreeting;
    const zoneDirty = zone !== null && zone !== savedZone;
    const zones = useTimeZones(zone ?? savedZone);
    const [saving, setSaving] = useState(false);

    const anyDirty = dirty || greetingDirty || zoneDirty;
    const canSave = canManage && (visualEditable || greetingDirty || zoneDirty);

    const saveAll = async () => {
        setSaving(true);
        try {
            if (dirty && !(await saveDraft())) return;
            if (greetingDirty && widgetQuery.data?.ready !== false) {
                const result = await readJson<{ widget: NonNullable<WidgetPayload["widget"]> }>(await fetch(widgetEndpoint(projectId, agent.id), {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ appearance: { ...appearance, greeting: greeting!.trim() || DEFAULT_GREETING } }),
                }));
                queryClient.setQueryData<WidgetPayload>(widgetQueryKey(projectId, agent.id), (current) => (current ? { ...current, widget: result.widget } : current));
            }
            if (zoneDirty) {
                const result = await readJson<AlertsPayload>(await fetch(alertsEndpoint, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ time_zone: zone }),
                }));
                queryClient.setQueryData(alertsKey, result);
            }
            setGreeting(null);
            setZone(null);
            if (!dirty) toast.success("Changes saved");
        } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : "Couldn't save. Try again.");
        } finally {
            setSaving(false);
        }
    };

    const discardAll = () => {
        if (dirty) discardChanges();
        setGreeting(null);
        setZone(null);
    };

    const status = version
        ? [
            `v${version.version}`,
            version.status.replaceAll("_", " ").replace(/^\w/, (c) => c.toUpperCase()),
            version.last_tested_at ? (version.last_test_passed ? "Test passed" : "Test failed") : "Not tested yet",
        ].join(" · ")
        : null;
    const instructionsLength = form.instructions.length;

    return (
        <div>
            <header className="mb-8 flex items-start justify-between gap-4">
                <div>
                    <h1 className="text-base font-medium">Agent</h1>
                    {status && <p className="mt-1 text-xs text-muted-foreground">{status}</p>}
                </div>
                {canSave && (
                    <div className="flex shrink-0 items-center gap-2">
                        {anyDirty && (
                            <Button variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground" onClick={discardAll} disabled={!!busy || saving}>Discard</Button>
                        )}
                        {/* Always shown as a solid button; it just does nothing until there's something to save. */}
                        <Button
                            size="sm"
                            className="h-7 bg-foreground text-xs text-background hover:bg-foreground/90 disabled:opacity-100"
                            onClick={() => void saveAll()}
                            disabled={!anyDirty || !!busy || saving}
                        >
                            {saving || busy === "save_draft" ? "Saving…" : anyDirty ? "Save changes" : "Saved"}
                        </Button>
                    </div>
                )}
            </header>

            {!editable && (
                <p className="mb-6 rounded-md bg-border/30 px-4 py-3 text-xs text-muted-foreground">
                    Version {version?.version} is published and locked. Create a new draft to change its name, model or instructions.
                </p>
            )}
            {editable && !simpleVersion && (
                <p className="mb-6 rounded-md bg-amber-500/10 px-4 py-3 text-xs leading-5 text-amber-600 dark:text-amber-400">
                    This version includes advanced tools or skills. Edit and publish it through the API.
                </p>
            )}

            <div className="space-y-8">
                <Field label="Name">
                    <input value={form.name} onChange={(event) => updateForm("name", event.target.value)} disabled={locked} placeholder="Agent name" className={`${field} h-10`} />
                </Field>

                <div className="grid gap-8 sm:grid-cols-2">
                    <Field label="Model" spot="agent_model" note={models?.model_locked ? MODEL_LOCK_NOTE : "What it thinks and answers with."}>
                        <ModelSelect
                            value={form.model}
                            onChange={(value) => updateForm("model", value)}
                            models={usableModels(models?.models ?? [])}
                            disabled={locked}
                            placeholder="Choose a model"
                            triggerClassName="h-10 border-transparent bg-border/30 py-0 hover:border-transparent hover:bg-border/40 focus:border-transparent focus:ring-0"
                        />
                    </Field>
                    <Field label="Time zone" note={`"7 tonight" means 7pm here. Alerts and the morning summary use it too.`}>
                        <Select value={zone ?? savedZone} onValueChange={setZone} disabled={!canManage || alertsQuery.isLoading || saving}>
                            <SelectTrigger className="h-10 border-0 bg-border/30 text-sm shadow-none hover:bg-border/40 focus:ring-0" aria-label="Time zone">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent className="max-h-72">
                                {zones.map((item) => (
                                    <SelectItem key={item.zone} value={item.zone} className="text-sm">{item.label}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </Field>
                </div>

                <Field label="Instructions" spot="agent_instructions" aside={instructionsLength ? `${instructionsLength.toLocaleString()} characters` : undefined}>
                    <textarea
                        value={form.instructions}
                        onChange={(event) => updateForm("instructions", event.target.value)}
                        disabled={locked}
                        placeholder="Who the agent is, what it helps with, and how it should answer. For example: You answer questions about our menu and book tables…"
                        className={`${field} block min-h-[400px] resize-y py-3 leading-6`}
                    />
                </Field>

                <Field label="First message" note="What it says when someone opens the chat on your website.">
                    <textarea
                        value={greeting ?? savedGreeting}
                        onChange={(event) => setGreeting(event.target.value)}
                        maxLength={300}
                        rows={2}
                        disabled={!canManage || widgetQuery.isLoading || widgetQuery.data?.ready === false || saving}
                        className={`${field} block resize-none py-3 leading-6`}
                    />
                </Field>
            </div>
        </div>
    );
}

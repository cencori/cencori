"use client";

import { ModelSelect } from "@/components/dashboard/embedded-agents/ModelSelect";
import { Button } from "@/components/ui/button";
import { useAgentWorkspace } from "@/components/agents/AgentWorkspace";
import { MODEL_LOCK_NOTE, usableModels, useAgentModels } from "@/components/agents/studio";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** Who can use the live version, and what each choice means. */
const VISIBILITY = [
    { value: "private", label: "Private", note: "Only your project. Nobody else can find or install it." },
    { value: "tenant", label: "Customers", note: "Only the customers you've installed it for." },
    { value: "unlisted", label: "Unlisted", note: "Anyone with its link can install it. Not listed in the marketplace." },
    { value: "public", label: "Public", note: "Listed in the marketplace for anyone to install." },
];

// Filled with the border colour, no outline: the same fields as Integrations.
const field = "w-full rounded-md bg-border/30 px-3 text-sm outline-none transition-colors placeholder:text-muted-foreground/60 hover:bg-border/40 focus:bg-border/50 disabled:cursor-not-allowed disabled:opacity-60";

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

/** The agent itself: name, model, who can use it, and its instructions. */
export default function AgentConfigurePage() {
    const { projectId, form, updateForm, version, visualEditable, editable, simpleVersion, canManage, setVisibility, busy, dirty, saveDraft, discardChanges, publishedVersion } = useAgentWorkspace();
    const models = useAgentModels(projectId).data;
    const locked = !visualEditable || !canManage;
    // What customers and the marketplace see comes from the live version.
    const visibility = (publishedVersion ?? version)?.visibility ?? "private";
    const visibilityNote = VISIBILITY.find((item) => item.value === visibility)?.note;
    const status = version
        ? [
            `v${version.version}`,
            version.status.replaceAll("_", " ").replace(/^\w/, (c) => c.toUpperCase()),
            version.last_tested_at ? (version.last_test_passed ? "Test passed" : "Test failed") : "Not tested yet",
        ].join(" · ")
        : null;

    return (
        <div>
            <header className="mb-8 flex items-start justify-between gap-4">
                <div>
                    <h1 className="text-base font-medium">Agent</h1>
                    {status && <p className="mt-1 text-xs text-muted-foreground">{status}</p>}
                </div>
                {canManage && visualEditable && (
                    <div className="flex shrink-0 items-center gap-2">
                        {dirty && (
                            <Button variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground" onClick={discardChanges} disabled={!!busy}>Discard</Button>
                        )}
                        {/* Always shown as a solid button; it just does nothing until there's something to save. */}
                        <Button
                            size="sm"
                            className="h-7 bg-foreground text-xs text-background hover:bg-foreground/90 disabled:opacity-100"
                            onClick={() => void saveDraft()}
                            disabled={!dirty || !!busy}
                        >
                            {busy === "save_draft" ? "Saving…" : dirty ? "Save changes" : "Saved"}
                        </Button>
                    </div>
                )}
            </header>

            {!editable && (
                <p className="mb-6 rounded-md bg-border/30 px-4 py-3 text-xs text-muted-foreground">
                    Version {version?.version} is published and locked. Create a new draft to change it.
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
                    {version && (
                        <Field label="Visibility" note={visibilityNote}>
                            <Select value={visibility} onValueChange={(value) => void setVisibility(value)} disabled={!canManage || !!busy}>
                                <SelectTrigger className="h-10 border-0 bg-border/30 text-sm shadow-none hover:bg-border/40 focus:ring-0">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {VISIBILITY.map((item) => (
                                        <SelectItem key={item.value} value={item.value} className="text-sm">{item.label}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </Field>
                    )}
                </div>

                <Field label="Instructions" spot="agent_instructions" aside={form.instructions.length ? `${form.instructions.length.toLocaleString()} characters` : undefined}>
                    <textarea
                        value={form.instructions}
                        onChange={(event) => updateForm("instructions", event.target.value)}
                        disabled={locked}
                        placeholder="Who the agent is, what it helps with, and how it should answer. For example: You answer questions about our menu and book tables…"
                        className={`${field} block min-h-[440px] resize-y py-3 leading-6`}
                    />
                </Field>
            </div>
        </div>
    );
}

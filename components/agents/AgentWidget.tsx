"use client";

import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { HugeiconsIcon } from "@hugeicons/react";
import Loading03Icon from "@hugeicons/core-free-icons/Loading03Icon";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useAgentWorkspace } from "@/components/agents/AgentWorkspace";
import {
    readJson,
    useAgentWidget,
    useWidgetPreview,
    widgetEndpoint,
    widgetQueryKey,
    widgetSiteOrigin,
    type Widget,
    type WidgetAppearance,
    type WidgetPayload,
} from "@/components/agents/widget-preview";
import { Globe } from "lucide-react";
import { Chip, FieldLabel, Hint, Segmented, SettingsModal, Tile, fieldClass } from "@/components/agents/settings-layout";
import { cn } from "@/lib/utils";
import { WIDGET_MAX_PAGE_PATHS, normalizePagePath } from "@/lib/embedded/widget-pages";

const FALLBACK_LOOK: WidgetAppearance = { title: "Assistant", greeting: "Hi! How can I help?", launcher_text: "Need help?", accent: "#111111", theme: "auto", position: "right", launcher_style: "card", pages: "only", page_paths: ["/"] };

type Form = { origins: string[]; appearance: WidgetAppearance; cap: string };

function formFrom(widget: Widget | null, defaults: WidgetAppearance | undefined): Form {
    return {
        origins: widget?.allowed_origins ?? [],
        appearance: { ...FALLBACK_LOOK, ...(defaults ?? {}), ...(widget?.appearance ?? {}) },
        cap: String(widget?.daily_session_cap ?? 500),
    };
}

/**
 * The agent on a website: one script tag, limited to the sites listed here.
 * The preview lives in the test panel (Widget mode), which shows unsaved look
 * changes as they're made.
 */
export function AgentWidget() {
    const { projectId, agent } = useAgentWorkspace();
    const preview = useWidgetPreview();
    const queryClient = useQueryClient();
    const queryKey = widgetQueryKey(projectId, agent.id);
    const endpoint = widgetEndpoint(projectId, agent.id);
    const query = useAgentWidget();
    const payload = query.data;
    const widget = payload?.widget ?? null;

    const [form, setForm] = useState<Form>(() => formFrom(null, undefined));
    const [originInput, setOriginInput] = useState("");
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pathInput, setPathInput] = useState("");
    const [snippetMode, setSnippetMode] = useState<"widget" | "inline">("widget");
    const [whereOpen, setWhereOpen] = useState(false);
    const [installOpen, setInstallOpen] = useState(false);

    // Load the saved settings into the form whenever they change on the server.
    useEffect(() => {
        if (payload) setForm(formFrom(payload.widget, payload.defaults));
    }, [payload?.widget?.updated_at, payload?.ready]); // eslint-disable-line react-hooks/exhaustive-deps

    // This page drives the test panel: show the widget, live, while it's open.
    const { setMode, setDraftAppearance, openPanel } = preview;
    useEffect(() => {
        setMode("widget");
        openPanel();
        return () => setDraftAppearance(null);
    }, [setMode, openPanel, setDraftAppearance]);
    useEffect(() => {
        if (payload?.ready) setDraftAppearance(form.appearance);
    }, [form.appearance, payload?.ready, setDraftAppearance]);

    const saved = useMemo(() => formFrom(widget, payload?.defaults), [widget, payload?.defaults]);
    const canManage = !!payload?.can_manage;
    // From the workspace, not the widget payload: publishing elsewhere on the page updates it.
    const published = !!agent.stable_version_id;

    const siteOrigin = widgetSiteOrigin();
    const snippet = widget
        ? snippetMode === "widget"
            ? `<script src="${siteOrigin}/widget.js" data-key="${widget.public_key}" async></script>`
            : `<div id="cencori-chat"></div>\n<script src="${siteOrigin}/widget.js" data-key="${widget.public_key}" data-mode="inline" data-target="#cencori-chat" async></script>`
        : "";

    const update = (patch: Partial<WidgetAppearance>) => setForm((current) => ({ ...current, appearance: { ...current.appearance, ...patch } }));

    const addOrigin = () => {
        const value = originInput.trim();
        if (!value) return;
        if (!form.origins.includes(value)) setForm((current) => ({ ...current, origins: [...current.origins, value] }));
        setOriginInput("");
    };

    const addPath = () => {
        const value = normalizePagePath(pathInput);
        if (!value) { setError("Enter a page path like /pricing, or /blog/* for a whole section."); return; }
        setError(null);
        setForm((current) => current.appearance.page_paths.includes(value) || current.appearance.page_paths.length >= WIDGET_MAX_PAGE_PATHS
            ? current
            : { ...current, appearance: { ...current.appearance, page_paths: [...current.appearance.page_paths, value] } });
        setPathInput("");
    };

    const setPages = (pages: WidgetAppearance["pages"]) => {
        const paths = form.appearance.page_paths;
        const onlyHome = paths.length === 1 && paths[0] === "/";
        // Don't carry "/" from "only" into "except" (it would mean everywhere but home), or vice versa leave nothing.
        if (pages === "except" && onlyHome) update({ pages, page_paths: [] });
        else if (pages === "only" && paths.length === 0) update({ pages, page_paths: ["/"] });
        else update({ pages });
    };

    const save = async (extra: Record<string, unknown> = {}, label = "save") => {
        setBusy(label);
        setError(null);
        try {
            const pendingOrigin = originInput.trim();
            const origins = pendingOrigin && !form.origins.includes(pendingOrigin) ? [...form.origins, pendingOrigin] : form.origins;
            const result = await readJson<{ widget: Widget; preview_token: string; share_token: string }>(await fetch(endpoint, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ allowed_origins: origins, appearance: form.appearance, daily_session_cap: Number(form.cap) || 500, ...extra }),
            }));
            setOriginInput("");
            queryClient.setQueryData<WidgetPayload>(queryKey, (current) => current ? { ...current, widget: result.widget, preview_token: result.preview_token, share_token: result.share_token } : current);
            return result.widget;
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Could not save the widget.");
            return null;
        } finally {
            setBusy(null);
        }
    };

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(snippet);
            toast.success("Snippet copied");
        } catch {
            toast.error("Couldn't copy. Select the code and copy it instead.");
        }
    };

    const websiteHint = "A chat on your website, added with one script tag. Visitors talk to the published version.";
    if (query.isLoading || query.isError || !payload || !payload.ready) {
        return (
            <Tile
                icon={<Globe className="h-4 w-4" />}
                title="Website chat"
                hint={websiteHint}
                status={query.isLoading ? "Loading…" : !payload || query.isError ? <span className="text-destructive">{query.error instanceof Error ? query.error.message : "Could not load the widget."}</span> : payload.message}
            />
        );
    }

    const disabled = !canManage || !!busy;
    const sites = (widget?.allowed_origins ?? []).map((origin) => origin.replace(/^https?:\/\//, ""));
    const where = sites.length === 0 ? "not on any site yet" : sites.length === 1 ? sites[0] : `${sites[0]} +${sites.length - 1}`;
    const status = !published
        ? <span className="text-amber-600 dark:text-amber-400">Publish first: the website chat always runs the published version.</span>
        : `${widget?.enabled ? "On" : "Off"} · ${where}`;
    const look = form.appearance;
    const lookDirty = JSON.stringify(form.appearance) !== JSON.stringify(saved.appearance);
    const resetWhere = () => {
        setForm((current) => ({ ...current, origins: saved.origins, cap: saved.cap, appearance: { ...current.appearance, pages: saved.appearance.pages, page_paths: saved.appearance.page_paths } }));
        setOriginInput("");
        setPathInput("");
        setError(null);
    };

    return (
        <>
            <Tile
                icon={<Globe className="h-4 w-4" />}
                title="Website chat"
                hint={websiteHint}
                status={status}
                footer={widget ? (
                    <div className="space-y-3">
                        <div className="grid gap-3 sm:grid-cols-2">
                            <FieldLabel label="Title" hint="Shown at the top of the chat.">
                                <input value={look.title} onChange={(event) => update({ title: event.target.value })} maxLength={60} disabled={disabled} className={fieldClass} />
                            </FieldLabel>
                            <FieldLabel label={look.launcher_style === "card" ? "Card heading" : "Button text"} hint="What the launcher says.">
                                <input value={look.launcher_text} onChange={(event) => update({ launcher_text: event.target.value })} maxLength={40} disabled={disabled} className={fieldClass} />
                            </FieldLabel>
                            <FieldLabel label="Greeting" hint="The first message visitors see." className="sm:col-span-2">
                                <input value={look.greeting} onChange={(event) => update({ greeting: event.target.value })} maxLength={300} disabled={disabled} className={fieldClass} />
                            </FieldLabel>
                        </div>
                        <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
                            <FieldLabel label="Launcher" hint="A card with the agent's orb and heading, or a pill with an icon and text.">
                                <Segmented value={look.launcher_style} disabled={disabled} onChange={(launcher_style) => update({ launcher_style })} options={[{ value: "card", label: "Card" }, { value: "pill", label: "Pill" }]} />
                            </FieldLabel>
                            <FieldLabel label="Position">
                                <Segmented value={look.position} disabled={disabled} onChange={(position) => update({ position })} options={[{ value: "left", label: "Left" }, { value: "right", label: "Right" }]} />
                            </FieldLabel>
                            <FieldLabel label="Theme">
                                <Segmented value={look.theme} disabled={disabled} onChange={(theme) => update({ theme })} options={[{ value: "auto", label: "Auto" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]} />
                            </FieldLabel>
                            <FieldLabel label="Colour" hint="The launcher, your messages and buttons.">
                                <span className="flex items-center gap-1.5">
                                    <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(look.accent) ? look.accent : "#111111"} onChange={(event) => update({ accent: event.target.value })} disabled={disabled} className="h-7 w-7 shrink-0 cursor-pointer rounded-md border-0 bg-transparent p-0" aria-label="Accent colour" />
                                    <input value={look.accent} onChange={(event) => update({ accent: event.target.value })} maxLength={7} disabled={disabled} className={cn(fieldClass, "h-7 w-24 font-mono text-xs")} />
                                </span>
                            </FieldLabel>
                            {lookDirty && (
                                <span className="ml-auto flex items-center gap-2">
                                    <Button variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground" disabled={!!busy} onClick={() => setForm((current) => ({ ...current, appearance: { ...saved.appearance, pages: current.appearance.pages, page_paths: current.appearance.page_paths } }))}>Discard</Button>
                                    <Button size="sm" className="h-7 gap-1.5 text-xs" disabled={disabled} onClick={async () => { if (await save()) toast.success("Website chat saved"); }}>
                                        {busy === "save" && <HugeiconsIcon icon={Loading03Icon} className="h-3.5 w-3.5 animate-spin" />}
                                        Save
                                    </Button>
                                </span>
                            )}
                        </div>
                    </div>
                ) : undefined}
            >
                <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={!canManage} onClick={() => { setError(null); setWhereOpen(true); }}>{widget ? "Sites" : "Set up"}</Button>
                {widget && <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setInstallOpen(true)}>Install</Button>}
                <Switch
                    checked={!!widget?.enabled}
                    disabled={disabled || !published}
                    aria-label="Website chat"
                    onCheckedChange={async (checked) => {
                        if (checked && !(widget?.allowed_origins.length)) { setWhereOpen(true); return; }
                        const next = await save({ enabled: checked }, "toggle");
                        if (next) toast.success(checked ? "Website chat is on" : "Website chat is off");
                    }}
                />
            </Tile>
            {error && !whereOpen && <p role="alert" className="text-xs text-destructive">{error}</p>}

            <SettingsModal
                open={whereOpen}
                onOpenChange={(open) => { if (!open && !busy) { resetWhere(); setWhereOpen(false); } }}
                title="Where the chat shows"
                description="Only on the sites and pages you list here."
                footer={(
                    <>
                        {error && <p role="alert" className="mr-auto text-xs text-destructive">{error}</p>}
                        <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={!!busy} onClick={() => { resetWhere(); setWhereOpen(false); }}>Cancel</Button>
                        <Button size="sm" className="h-7 gap-1.5 text-xs" disabled={disabled} onClick={async () => { if (await save()) { toast.success(widget ? "Saved" : "Website chat created"); setWhereOpen(false); } }}>
                            {busy === "save" && <HugeiconsIcon icon={Loading03Icon} className="h-3.5 w-3.5 animate-spin" />}
                            {widget ? "Save" : "Create"}
                        </Button>
                    </>
                )}
            >
                <FieldLabel label="Websites" hint="Use *.example.com to include subdomains.">
                    {form.origins.length > 0 && (
                        <span className="mb-2 flex flex-wrap gap-1.5">
                            {form.origins.map((origin) => <Chip key={origin} mono disabled={disabled} onRemove={() => setForm((current) => ({ ...current, origins: current.origins.filter((item) => item !== origin) }))}>{origin}</Chip>)}
                        </span>
                    )}
                    <span className="flex gap-2">
                        <input value={originInput} onChange={(event) => setOriginInput(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addOrigin(); } }} placeholder="example.com" inputMode="url" disabled={disabled} className={fieldClass} />
                        <Button type="button" variant="ghost" size="sm" className="h-9 shrink-0 text-xs" onClick={addOrigin} disabled={disabled || !originInput.trim()}>Add</Button>
                    </span>
                </FieldLabel>
                <FieldLabel label="Pages" hint="/ is your landing page; /blog/* covers a whole section; /dashboard/* keeps it out of your app.">
                    <Segmented value={look.pages} disabled={disabled} onChange={setPages} options={[{ value: "only", label: "Only these" }, { value: "except", label: "All except" }, { value: "all", label: "All pages" }]} />
                    {look.pages !== "all" && (
                        <span className="mt-2 block">
                            {look.page_paths.length > 0 && (
                                <span className="mb-2 flex flex-wrap gap-1.5">
                                    {look.page_paths.map((path) => <Chip key={path} mono disabled={disabled} onRemove={() => update({ page_paths: look.page_paths.filter((item) => item !== path) })}>{path}</Chip>)}
                                </span>
                            )}
                            <span className="flex gap-2">
                                <input value={pathInput} onChange={(event) => setPathInput(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addPath(); } }} placeholder={look.pages === "only" ? "/pricing" : "/dashboard/*"} disabled={disabled} className={fieldClass} />
                                <Button type="button" variant="ghost" size="sm" className="h-9 shrink-0 text-xs" onClick={addPath} disabled={disabled || !pathInput.trim()}>Add</Button>
                            </span>
                        </span>
                    )}
                </FieldLabel>
                <FieldLabel label="Conversations per day" hint="Protects your balance from abuse. Each conversation is also capped at 40 messages, and each connection at 20 new conversations an hour.">
                    <input value={form.cap} onChange={(event) => setForm((current) => ({ ...current, cap: event.target.value.replace(/[^0-9]/g, "") }))} inputMode="numeric" disabled={disabled} className={cn(fieldClass, "w-28")} />
                </FieldLabel>
            </SettingsModal>

            {widget && (
                <SettingsModal
                    open={installOpen}
                    onOpenChange={setInstallOpen}
                    wide
                    title="Install on your website"
                    description={<>Paste this into your site&apos;s HTML, just before &lt;/body&gt;.</>}
                    footer={(
                        <>
                            <span className="mr-auto flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                The key isn&apos;t secret
                                <Hint>Only the sites you listed can use it, so it&apos;s safe in your page&apos;s source. Replace it if you want the old snippet to stop working.</Hint>
                            </span>
                            <Button variant="ghost" size="sm" className="h-7 shrink-0 gap-1.5 text-xs" disabled={disabled} onClick={async () => { if (await save({ rotate_key: true }, "rotate")) toast.success("New key created. Update the snippet on your site."); }}>
                                {busy === "rotate" && <HugeiconsIcon icon={Loading03Icon} className="h-3.5 w-3.5 animate-spin" />}
                                Replace key
                            </Button>
                            <Button size="sm" className="h-7 gap-1.5 text-xs" onClick={() => void copy()}>
                                <HugeiconsIcon icon={Copy01Icon} className="h-3.5 w-3.5" />
                                Copy
                            </Button>
                        </>
                    )}
                >
                    <Segmented value={snippetMode} onChange={setSnippetMode} options={[{ value: "widget", label: "Launcher" }, { value: "inline", label: "In the page" }]} />
                    <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md bg-border/30 p-3 font-mono text-[11px] leading-5">{snippet}</pre>
                </SettingsModal>
            )}
        </>
    );
}

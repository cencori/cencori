"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { HugeiconsIcon } from "@hugeicons/react";
import Loading03Icon from "@hugeicons/core-free-icons/Loading03Icon";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useAgentWorkspace } from "@/components/agents/AgentWorkspace";
import { readJson } from "@/components/agents/widget-preview";
import { Bell } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Chip, FieldLabel, Hint, SettingsModal, Tile, fieldClass } from "@/components/agents/settings-layout";
const TIME_ZONES = ["Africa/Lagos", "Africa/Accra", "Africa/Nairobi", "Africa/Johannesburg", "Africa/Cairo", "Europe/London", "America/New_York", "UTC"];

/** A zone's offset from UTC right now, e.g. "+01:00". */
function offsetOf(zone: string): string {
    try {
        const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" }).formatToParts(new Date()).find((part) => part.type === "timeZoneName")?.value ?? "";
        return /GMT([+-]\d{2}:\d{2})/.exec(name)?.[1] ?? "+00:00";
    } catch {
        return "+00:00";
    }
}

type Entry = { type: "booking" | "callback" | "payment" | "order"; at: string; title: string; when?: string | null; contact?: string | null; source?: string | null };
type Alerts = { emails: string[]; bookings: boolean; callbacks: boolean; daily_summary: boolean; time_zone: string; recent: Entry[] };
type Payload = { alerts: Alerts; configured: boolean; can_manage: boolean };
type Form = Omit<Alerts, "recent">;

const formFrom = (alerts: Alerts | undefined): Form => ({
    emails: alerts?.emails ?? [],
    bookings: alerts?.bookings ?? true,
    callbacks: alerts?.callbacks ?? true,
    daily_summary: alerts?.daily_summary ?? true,
    time_zone: alerts?.time_zone ?? "Africa/Lagos",
});

/**
 * Owner alerts: the people who hear, by email, when the agent books
 * something or someone needs a call back, plus a morning summary.
 */
export function AgentOwnerAlerts() {
    const { projectId, agent } = useAgentWorkspace();
    const queryClient = useQueryClient();
    const endpoint = `/api/projects/${projectId}/embedded-agents/${agent.id}/alerts`;
    const queryKey = ["agent-alerts", projectId, agent.id];
    const query = useQuery({ queryKey, queryFn: async () => readJson<Payload>(await fetch(endpoint, { cache: "no-store" })) });
    const payload = query.data;

    const [form, setForm] = useState<Form>(() => formFrom(undefined));
    const [emailInput, setEmailInput] = useState("");
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [open, setOpen] = useState(false);

    useEffect(() => {
        if (payload) setForm(formFrom(payload.alerts));
    }, [payload]);

    const saved = formFrom(payload?.alerts);
    const pending = emailInput.trim();
    const dirty = JSON.stringify(form) !== JSON.stringify(saved) || !!pending;
    const disabled = !payload?.can_manage || !!busy;

    const addEmail = () => {
        if (!pending) return;
        if (!form.emails.includes(pending.toLowerCase())) setForm((current) => ({ ...current, emails: [...current.emails, pending.toLowerCase()] }));
        setEmailInput("");
    };

    const save = async () => {
        setBusy("save");
        setError(null);
        try {
            const emails = pending && !form.emails.includes(pending.toLowerCase()) ? [...form.emails, pending.toLowerCase()] : form.emails;
            const result = await readJson<Payload>(await fetch(endpoint, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ...form, emails }),
            }));
            queryClient.setQueryData<Payload>(queryKey, result);
            setEmailInput("");
            toast.success("Alerts saved");
            return true;
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Couldn't save. Try again.");
            return false;
        } finally {
            setBusy(null);
        }
    };

    const test = async () => {
        setBusy("test");
        setError(null);
        try {
            const result = await readJson<{ sent: number }>(await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "test" }) }));
            toast.success(result.sent === 1 ? "Test email sent" : `Test email sent to ${result.sent} addresses`);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Couldn't send the test.");
        } finally {
            setBusy(null);
        }
    };

    const hint = "Emails about bookings, people to call back, and a morning summary.";
    if (query.isLoading || query.isError || !payload) {
        return (
            <Tile
                icon={<Bell className="h-4 w-4" />}
                title="Owner alerts"
                hint={hint}
                status={query.isLoading ? "Loading…" : <span className="text-destructive">{query.error instanceof Error ? query.error.message : "Could not load alerts."}</span>}
            />
        );
    }

    const on = [saved.bookings && "bookings", saved.callbacks && "callbacks", saved.daily_summary && "morning summary"].filter(Boolean) as string[];
    const who = saved.emails.length === 0 ? "No one gets them yet" : saved.emails.length === 1 ? saved.emails[0] : `${saved.emails[0]} +${saved.emails.length - 1}`;
    const status = saved.emails.length === 0 ? who : `${who} · ${on.length ? on.join(", ").replace(/^\w/, (c) => c.toUpperCase()) : "All off"}`;
    const close = () => { if (busy) return; setForm(saved); setEmailInput(""); setError(null); setOpen(false); };
    const typeLabel: Record<Entry["type"], string> = { booking: "Booking", callback: "Call back", payment: "Payment", order: "Order" };
    const toggles: Array<{ key: "bookings" | "callbacks" | "daily_summary"; label: string; hint: string }> = [
        { key: "bookings", label: "Bookings", hint: "An email for each booking, with the time, the details and who made it." },
        { key: "callbacks", label: "Callback requests", hint: "When someone needs a person, like a large party or a complaint. Needs Request a callback on, under Tools." },
        { key: "daily_summary", label: "Morning summary", hint: "Around 8am, the day before's bookings and callbacks. Skipped on quiet days." },
    ];

    return (
        <>
            <Tile icon={<Bell className="h-4 w-4" />} title="Owner alerts" hint={hint} status={status}>
                {payload.configured && saved.emails.length > 0 && (
                    <Button variant="ghost" size="sm" className="h-7 gap-1.5 text-xs" disabled={disabled} onClick={() => void test()}>
                        {busy === "test" && <HugeiconsIcon icon={Loading03Icon} className="h-3.5 w-3.5 animate-spin" />}
                        Send a test
                    </Button>
                )}
                <Button size="sm" variant={saved.emails.length ? "ghost" : "default"} className="h-7 text-xs" disabled={!payload.can_manage} onClick={() => { setError(null); setOpen(true); }}>
                    {saved.emails.length ? "Edit" : "Set up"}
                </Button>
            </Tile>
            {error && !open && <p role="alert" className="text-xs text-destructive">{error}</p>}

            <SettingsModal
                open={open}
                onOpenChange={(next) => { if (!next) close(); }}
                title="Owner alerts"
                description={hint}
                footer={(
                    <>
                        {error && <p role="alert" className="mr-auto text-xs text-destructive">{error}</p>}
                        <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={!!busy} onClick={close}>Cancel</Button>
                        <Button size="sm" className="h-7 gap-1.5 text-xs" disabled={disabled || !dirty} onClick={async () => { if (await save()) setOpen(false); }}>
                            {busy === "save" && <HugeiconsIcon icon={Loading03Icon} className="h-3.5 w-3.5 animate-spin" />}
                            Save
                        </Button>
                    </>
                )}
            >
                <FieldLabel label="Send alerts to" hint="Up to 5 email addresses.">
                    {form.emails.length > 0 && (
                        <span className="mb-2 flex flex-wrap gap-1.5">
                            {form.emails.map((email) => <Chip key={email} disabled={disabled} onRemove={() => setForm((current) => ({ ...current, emails: current.emails.filter((item) => item !== email) }))}>{email}</Chip>)}
                        </span>
                    )}
                    <span className="flex gap-2">
                        <input value={emailInput} onChange={(event) => setEmailInput(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addEmail(); } }} placeholder="owner@yourbusiness.com" type="email" disabled={disabled} className={fieldClass} />
                        <Button type="button" variant="ghost" size="sm" className="h-9 shrink-0 text-xs" onClick={addEmail} disabled={disabled || !pending}>Add</Button>
                    </span>
                </FieldLabel>
                <div className="divide-y divide-background/40 rounded-md bg-border/30">
                    {toggles.map((toggle) => (
                        <div key={toggle.key} className="flex items-center justify-between gap-4 px-3 py-2.5">
                            <span className="flex items-center gap-1.5 text-xs">{toggle.label}<Hint>{toggle.hint}</Hint></span>
                            <Switch checked={form[toggle.key]} disabled={disabled} onCheckedChange={(value) => setForm((current) => ({ ...current, [toggle.key]: value }))} aria-label={toggle.label} />
                        </div>
                    ))}
                </div>
                <FieldLabel label="Time zone" hint="For the morning summary and the times in alerts.">
                    <Select value={form.time_zone} onValueChange={(time_zone) => setForm((current) => ({ ...current, time_zone }))} disabled={disabled}>
                        <SelectTrigger aria-label="Time zone" className="h-9 w-64 border-0 bg-border/30 text-sm shadow-none hover:bg-border/40 focus:ring-0 data-[state=open]:bg-border/50">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="max-h-72">
                            {[...new Set([form.time_zone, ...TIME_ZONES])].map((zone) => (
                                <SelectItem key={zone} value={zone} className="text-sm">
                                    <span>{zone.replaceAll("_", " ")}</span>
                                    <span className="ml-2 text-xs text-muted-foreground">UTC{offsetOf(zone)}</span>
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </FieldLabel>
                {payload.alerts.recent.length > 0 && (
                    <div>
                        <p className="mb-1.5 text-xs text-muted-foreground">Latest alerts</p>
                        <ul className="max-h-40 space-y-1 overflow-y-auto">
                            {payload.alerts.recent.map((entry) => (
                                <li key={`${entry.at}-${entry.title}`} className="flex items-start justify-between gap-4 rounded-md bg-border/30 px-3 py-2 text-xs">
                                    <span className="min-w-0">
                                        <span className="font-medium">{typeLabel[entry.type] ?? entry.type}:</span> {entry.title}
                                        {entry.when ? `, ${entry.when}` : ""}{entry.contact ? `, ${entry.contact}` : ""}
                                        {entry.source && <span className="block text-[11px] text-muted-foreground">via {entry.source}</span>}
                                    </span>
                                    <span className="shrink-0 text-[11px] text-muted-foreground">{new Date(entry.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
            </SettingsModal>
        </>
    );
}

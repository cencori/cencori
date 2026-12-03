"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { HugeiconsIcon } from "@hugeicons/react";
import Loading03Icon from "@hugeicons/core-free-icons/Loading03Icon";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useAgentWorkspace } from "@/components/agents/AgentWorkspace";
import { readJson } from "@/components/agents/widget-preview";
import { cn } from "@/lib/utils";
import { useWhatsAppSignup, type SignupConfig } from "@/components/agents/whatsapp-signup";
import { WhatsAppMark } from "@/components/studio/ConversationAvatar";
import { FieldLabel, Hint, SettingsModal, Tile, fieldClass } from "@/components/agents/settings-layout";

interface Channel {
    id: string;
    phone_number_id: string;
    display_phone_number: string | null;
    verified_name: string | null;
    enabled: boolean;
    /** Connected through Cencori's Meta app (Connect WhatsApp): no webhook to set up. */
    managed: boolean;
    coexistence: boolean;
    /** Who connected it: Cencori's Meta app, or Kapso's. */
    provider: "meta" | "kapso";
    webhook_url: string | null;
    verify_token: string | null;
    webhook_verified: boolean;
    last_message_at: string | null;
    daily_session_cap: number;
}

/** What Facebook asks for during the connection, from what Cencori already knows. */
type BusinessDetails = { business_name: string; email: string | null; website: string | null };
/** `kapso`: "Connect WhatsApp" goes through Kapso's setup link instead of Meta's popup. */
type Payload = { channel: Channel | null; can_manage: boolean; signup: SignupConfig | null; kapso?: boolean; details?: BusinessDetails | null };

/** Why the connection didn't finish, from Kapso's error_code, in plain words. */
const CONNECT_ERRORS: Record<string, string> = {
    facebook_auth_failed: "Facebook didn't finish logging you in. Try again.",
    phone_verification_failed: "WhatsApp couldn't confirm your number. Check the WhatsApp Business app on your phone and try again.",
    waba_limit_reached: "Facebook says you have too many business accounts. Remove one you don't use in Meta Business Settings, or pick an existing one.",
    token_exchange_failed: "Facebook didn't hand over access. Try again.",
    link_expired: "That connection link expired. Start again.",
    already_used: "That connection link was already used. Start again.",
};
type Form = { phoneNumberId: string; accessToken: string; appSecret: string; cap: string };

function CopyField({ label, value }: { label: string; value: string }) {
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(value);
            toast.success(`${label} copied`);
        } catch {
            toast.error("Couldn't copy. Select it and copy it instead.");
        }
    };
    return (
        <div className="flex items-center gap-3 rounded-md bg-border/30 py-1.5 pl-3 pr-1.5">
            <span className="w-28 shrink-0 text-[11px] text-muted-foreground">{label}</span>
            <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{value}</span>
            <button type="button" onClick={() => void copy()} aria-label={`Copy ${label.toLowerCase()}`} className="rounded p-1.5 text-muted-foreground hover:bg-background/60 hover:text-foreground">
                <HugeiconsIcon icon={Copy01Icon} className="h-3.5 w-3.5" />
            </button>
        </div>
    );
}

const formFrom = (channel: Channel | null): Form => ({ phoneNumberId: channel?.phone_number_id ?? "", accessToken: "", appSecret: "", cap: String(channel?.daily_session_cap ?? 500) });

/**
 * The agent on WhatsApp: customers message the business's number and the
 * published agent replies. Uses the business's own WhatsApp Cloud API app.
 */
export function AgentWhatsApp() {
    const { projectId, agent } = useAgentWorkspace();
    const queryClient = useQueryClient();
    const endpoint = `/api/projects/${projectId}/embedded-agents/${agent.id}/whatsapp`;
    const queryKey = ["agent-whatsapp", projectId, agent.id];
    const query = useQuery({ queryKey, queryFn: async () => readJson<Payload>(await fetch(endpoint, { cache: "no-store" })) });
    const channel = query.data?.channel ?? null;
    const canManage = !!query.data?.can_manage;
    const published = !!agent.stable_version_id;

    const [form, setForm] = useState<Form>(() => formFrom(null));
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [editing, setEditing] = useState(false);
    const [manageOpen, setManageOpen] = useState(false);
    // Embedded Signup ("Connect WhatsApp") when Cencori's Meta app is set up; the
    // business's own Meta app (the form) otherwise, or when they choose it.
    const signup = useWhatsAppSignup(query.data?.signup ?? null);
    const [ownApp, setOwnApp] = useState(false);
    const [coexistence, setCoexistence] = useState(true);

    useEffect(() => {
        setForm(formFrom(channel));
    }, [channel?.id, channel?.phone_number_id, channel?.daily_session_cap]); // eslint-disable-line react-hooks/exhaustive-deps

    // Meta checks the webhook from its side; refresh until it has.
    useEffect(() => {
        if (!channel || channel.webhook_verified) return;
        const timer = setInterval(() => void queryClient.invalidateQueries({ queryKey }), 5000);
        return () => clearInterval(timer);
    }, [channel?.id, channel?.webhook_verified]); // eslint-disable-line react-hooks/exhaustive-deps

    const request = async (method: "PUT" | "DELETE", body: Record<string, unknown> | null, label: string) => {
        setBusy(label);
        setError(null);
        try {
            const result = await readJson<Payload>(await fetch(endpoint, {
                method,
                headers: body ? { "Content-Type": "application/json" } : undefined,
                body: body ? JSON.stringify(body) : undefined,
            }));
            queryClient.setQueryData<Payload>(queryKey, result);
            return result;
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "That didn't work. Try again.");
            return null;
        } finally {
            setBusy(null);
        }
    };

    const connectWithMeta = async () => {
        setError(null);
        let result;
        try {
            // Opens Meta's popup straight from the click.
            result = await signup.start({ coexistence });
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Connecting WhatsApp didn't finish.");
            return;
        }
        setBusy("signup");
        try {
            const saved = await readJson<Payload>(await fetch(endpoint, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ code: result.code, phone_number_id: result.phoneNumberId, waba_id: result.wabaId, coexistence: result.coexistence }),
            }));
            queryClient.setQueryData<Payload>(queryKey, saved);
            setEditing(false);
            toast.success(`Connected ${saved.channel?.display_phone_number ?? "WhatsApp"}`, { description: `${agent.name} now answers messages to this number.` });
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "That didn't work. Try again.");
        } finally {
            setBusy(null);
        }
    };

    // Kapso: off to its setup page, which brings them back here with ?whatsapp=connected.
    const connectWithKapso = async () => {
        setBusy("signup");
        setError(null);
        try {
            const { url } = await readJson<{ url: string }>(await fetch(endpoint, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "kapso_link", return_path: window.location.pathname }),
            }));
            window.location.assign(url);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "That didn't work. Try again.");
            setBusy(null);
        }
    };

    // Back from Kapso: save the number it connected, once.
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const outcome = params.get("whatsapp");
        if (!outcome) return;
        const phoneNumberId = params.get("phone_number_id");
        const errorCode = params.get("error_code");
        // Kapso adds its own parameters on the way back; none of them stay in the address bar.
        for (const key of ["whatsapp", "setup_link_id", "status", "phone_number_id", "business_account_id", "whatsapp_config_id", "provisioned_phone_number_id", "display_phone_number", "error_code"]) params.delete(key);
        window.history.replaceState(null, "", `${window.location.pathname}${params.size ? `?${params}` : ""}${window.location.hash}`);
        window.requestAnimationFrame(() => document.getElementById("channels")?.scrollIntoView({ block: "start" }));
        if (outcome !== "connected") {
            setError((errorCode && CONNECT_ERRORS[errorCode]) || "WhatsApp didn't finish connecting. Try again.");
            return;
        }
        setBusy("signup");
        void (async () => {
            try {
                const saved = await readJson<Payload>(await fetch(endpoint, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "kapso_finish", ...(phoneNumberId ? { phone_number_id: phoneNumberId } : {}) }),
                }));
                queryClient.setQueryData<Payload>(queryKey, saved);
                setEditing(false);
                toast.success(`Connected ${saved.channel?.display_phone_number ?? "WhatsApp"}`, { description: `${agent.name} now answers messages to this number.` });
            } catch (cause) {
                setError(cause instanceof Error ? cause.message : "That didn't work. Try again.");
            } finally {
                setBusy(null);
            }
        })();
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    const connect = async () => {
        const result = await request("PUT", {
            phone_number_id: form.phoneNumberId.trim(),
            ...(form.accessToken.trim() ? { access_token: form.accessToken.trim() } : {}),
            ...(form.appSecret.trim() ? { app_secret: form.appSecret.trim() } : {}),
            daily_session_cap: Number(form.cap) || 500,
        }, "save");
        if (result?.channel) {
            setEditing(false);
            toast.success(channel ? "WhatsApp updated" : `Connected ${result.channel.display_phone_number ?? "WhatsApp"}`);
        }
    };

    const hint = "Customers message your WhatsApp number and the published version replies.";
    if (query.isLoading || query.isError) {
        return (
            <Tile
                icon={<WhatsAppMark className="h-4 w-4 text-[#25D366]" />}
                title="WhatsApp"
                hint={hint}
                status={query.isLoading ? "Loading…" : <span className="text-destructive">{query.error instanceof Error ? query.error.message : "Could not load WhatsApp."}</span>}
            />
        );
    }

    const disabled = !canManage || !!busy;
    // Meta's own signup when it's open to this user (App Review approved 2026-11-16); Kapso otherwise.
    const viaKapso = !query.data?.signup && !!query.data?.kapso;
    const signupAvailable = viaKapso || !!query.data?.signup;
    // Connecting (or changing the number) happens in a modal.
    const connectOpen = editing;
    // The form is for a business's own Meta app: shown when signup isn't available, chosen, or editing such a number.
    const showForm = connectOpen && ((!channel && (!signupAvailable || ownApp)) || (!!channel && !channel.managed));
    const showSignup = connectOpen && !showForm && signupAvailable && (!channel || !!channel.managed);
    const canSubmit = form.phoneNumberId.trim() && (channel || (form.accessToken.trim() && form.appSecret.trim()));
    const closeConnect = () => { if (busy) return; setEditing(false); setOwnApp(false); setForm(formFrom(channel)); setError(null); };
    const webhookPending = !!channel && !channel.managed && !channel.webhook_verified;

    const status = !channel
        ? (!published ? <span className="text-amber-600 dark:text-amber-400">Publish first: WhatsApp always runs the published version.</span> : "Not connected")
        : webhookPending
            ? <span className="text-amber-600 dark:text-amber-400">{channel.display_phone_number ?? channel.phone_number_id} · waiting for Meta to verify the webhook</span>
            : <>{channel.display_phone_number ?? channel.phone_number_id} · {channel.enabled ? "Replies on" : "Replies off"}{channel.last_message_at ? ` · last message ${new Date(channel.last_message_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}` : ""}</>;

    return (
        <>
            <Tile icon={<WhatsAppMark className="h-4 w-4 text-[#25D366]" />} title="WhatsApp" hint={hint} status={status}>
                {channel ? (
                    <>
                        <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => { setError(null); setManageOpen(true); }}>Manage</Button>
                        <Switch
                            checked={channel.enabled}
                            disabled={disabled || !published}
                            aria-label="WhatsApp replies"
                            onCheckedChange={async (checked) => {
                                if (await request("PUT", { enabled: checked }, "toggle")) toast.success(checked ? "WhatsApp replies are on" : "WhatsApp replies are off");
                            }}
                        />
                    </>
                ) : (
                    <Button size="sm" className="h-7 gap-1.5 text-xs" disabled={disabled || !published} onClick={() => { setError(null); setEditing(true); }}>
                        {busy === "signup" && <HugeiconsIcon icon={Loading03Icon} className="h-3.5 w-3.5 animate-spin" />}
                        Connect
                    </Button>
                )}
            </Tile>
            {error && !connectOpen && !manageOpen && <p role="alert" className="text-xs text-destructive">{error}</p>}

            {/* The number: what it is, how it's connected, and changing or disconnecting it. */}
            {channel && (
                <SettingsModal
                    open={manageOpen}
                    onOpenChange={(open) => { if (!busy) setManageOpen(open); }}
                    wide={!channel.managed}
                    title={channel.display_phone_number ?? channel.phone_number_id}
                    description={channel.verified_name ?? undefined}
                    footer={(
                        <>
                            {error && <p role="alert" className="mr-auto text-xs text-destructive">{error}</p>}
                            <Button variant="ghost" size="sm" className="h-7 gap-1.5 text-xs text-destructive hover:text-destructive" disabled={disabled} onClick={async () => { if (await request("DELETE", null, "delete")) { setManageOpen(false); toast.success("WhatsApp disconnected"); } }}>
                                {busy === "delete" && <HugeiconsIcon icon={Loading03Icon} className="h-3.5 w-3.5 animate-spin" />}
                                Disconnect
                            </Button>
                            <Button size="sm" className="h-7 text-xs" disabled={disabled} onClick={() => { setManageOpen(false); setError(null); setEditing(true); }}>{channel.managed ? "Change number" : "Edit credentials"}</Button>
                        </>
                    )}
                >
                    <dl className="space-y-2 rounded-md bg-border/30 p-3 text-xs">
                        <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Replies</dt><dd>{channel.enabled ? `On: ${agent.name} answers` : "Off"}</dd></div>
                        <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Last message</dt><dd>{channel.last_message_at ? new Date(channel.last_message_at).toLocaleString() : "None yet"}</dd></div>
                        <div className="flex justify-between gap-3">
                            <dt className="flex items-center gap-1.5 text-muted-foreground">
                                Connection
                                {channel.managed && channel.coexistence && <Hint>Open the WhatsApp Business app on your phone at least once every 14 days to stay connected.</Hint>}
                            </dt>
                            <dd>{!channel.managed ? "Your own Meta app" : channel.coexistence ? "Alongside the Business app" : "WhatsApp Cloud API"}</dd>
                        </div>
                    </dl>
                    {!channel.managed && channel.webhook_url && channel.verify_token && (
                        <div className="space-y-2">
                            <p className="flex items-center gap-1.5 text-xs font-medium">
                                Webhook
                                <Hint>In your Meta app: WhatsApp → Configuration → Webhook → Edit. Paste these, verify, then subscribe to the messages field.</Hint>
                            </p>
                            <CopyField label="Callback URL" value={channel.webhook_url} />
                            <CopyField label="Verify token" value={channel.verify_token} />
                            <p className={cn("flex items-center gap-2 text-xs", channel.webhook_verified ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground")}>
                                <span className={cn("h-1.5 w-1.5 rounded-full", channel.webhook_verified ? "bg-emerald-500" : "animate-pulse bg-muted-foreground/50")} />
                                {channel.webhook_verified ? "Meta verified the webhook." : "Waiting for Meta to verify the webhook…"}
                            </p>
                        </div>
                    )}
                </SettingsModal>
            )}

            {/* Connecting a number (or changing it): Facebook's signup, or the business's own Meta app. */}
            <SettingsModal
                open={connectOpen}
                onOpenChange={(open) => { if (!open) closeConnect(); }}
                wide
                title={showForm ? (channel ? "Your Meta app's credentials" : "Connect with your own Meta app") : channel ? "Connect another number" : "Connect your WhatsApp"}
                description={showForm
                    ? "From your Meta app with the WhatsApp product added (developers.facebook.com → your app → WhatsApp → API Setup)."
                    : <>{agent.name} answers on your WhatsApp Business number. You keep the app on your phone and see every chat.</>}
                footer={showForm ? (
                    <>
                        {error && <p role="alert" className="mr-auto text-xs text-destructive">{error}</p>}
                        {!channel && signupAvailable && <Button variant="ghost" size="sm" className="mr-auto h-7 text-xs" disabled={!!busy} onClick={() => { setOwnApp(false); setError(null); }}>Back</Button>}
                        <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={!!busy} onClick={closeConnect}>Cancel</Button>
                        <Button size="sm" className="h-7 gap-1.5 text-xs" disabled={disabled || !published || !canSubmit} onClick={() => void connect()}>
                            {busy === "save" && <HugeiconsIcon icon={Loading03Icon} className="h-3.5 w-3.5 animate-spin" />}
                            {channel ? "Save" : "Connect"}
                        </Button>
                    </>
                ) : (
                    <>
                        {(error || signup.error) && <p role="alert" className="mr-auto text-xs text-destructive">{error ?? signup.error}</p>}
                        <Button size="sm" className="h-7 gap-1.5 text-xs" disabled={disabled || !published || (!viaKapso && !signup.ready)} onClick={() => void (viaKapso ? connectWithKapso() : connectWithMeta())}>
                            {busy === "signup" && <HugeiconsIcon icon={Loading03Icon} className="h-3.5 w-3.5 animate-spin" />}
                            Continue with Facebook
                        </Button>
                    </>
                )}
            >
                {showSignup && (
                    <>
                        <ol className="space-y-2 text-xs leading-5 text-muted-foreground">
                            {[
                                "Log in with Facebook.",
                                viaKapso ? "Choose your business, or create it with the details below." : "Pick your business.",
                                viaKapso ? "Approve the connection in the WhatsApp Business app on your phone." : "Confirm your number with the code WhatsApp sends.",
                            ].map((step, index) => (
                                <li key={step} className="flex gap-2.5">
                                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-border/40 text-[10px] font-medium text-foreground">{index + 1}</span>
                                    <span className="pt-px">{step}</span>
                                </li>
                            ))}
                        </ol>
                        {viaKapso && query.data?.details && (
                            <div className="space-y-2">
                                <p className="flex items-center gap-1.5 text-xs font-medium">
                                    Have these ready
                                    <Hint>About two minutes. Needs the WhatsApp Business app (not regular WhatsApp) on that number. Your recent chats come across so {agent.name} has context.</Hint>
                                </p>
                                <CopyField label="Business name" value={query.data.details.business_name} />
                                {query.data.details.email && <CopyField label="Email" value={query.data.details.email} />}
                                {query.data.details.website && <CopyField label="Website" value={query.data.details.website} />}
                            </div>
                        )}
                        {!viaKapso && (
                            <div className="flex items-center justify-between gap-4 rounded-md bg-border/30 px-3 py-2.5">
                                <span className="flex items-center gap-1.5 text-xs">
                                    I use the WhatsApp Business app on this number
                                    <Hint>Keep using the app on your phone; {agent.name} answers alongside you and you see every chat. Turn it off for a new number that isn&apos;t on WhatsApp yet.</Hint>
                                </span>
                                <Switch checked={coexistence} onCheckedChange={setCoexistence} disabled={disabled} aria-label="I use the WhatsApp Business app on this number" />
                            </div>
                        )}
                        {!channel && (
                            <button type="button" className="text-left text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={() => { setOwnApp(true); setError(null); }}>
                                Use my own Meta app instead
                            </button>
                        )}
                    </>
                )}
                {showForm && (
                    <div className="grid gap-3 sm:grid-cols-2">
                        <FieldLabel label="Phone number ID" hint="The long ID under the phone number in API Setup, not the number itself.">
                            <input value={form.phoneNumberId} onChange={(event) => setForm((current) => ({ ...current, phoneNumberId: event.target.value.replace(/[^0-9]/g, "") }))} inputMode="numeric" placeholder="106540352242922" disabled={disabled} className={cn(fieldClass, "font-mono")} />
                        </FieldLabel>
                        <FieldLabel label="Conversations per day" hint="New conversations stop for the day at this number. A conversation restarts after 40 messages or a day of quiet.">
                            <input value={form.cap} onChange={(event) => setForm((current) => ({ ...current, cap: event.target.value.replace(/[^0-9]/g, "") }))} inputMode="numeric" disabled={disabled} className={fieldClass} />
                        </FieldLabel>
                        <FieldLabel label="Access token" hint={channel ? "Leave blank to keep the saved token." : "A permanent system-user token, not the 24-hour test token."}>
                            <input type="password" autoComplete="off" value={form.accessToken} onChange={(event) => setForm((current) => ({ ...current, accessToken: event.target.value }))} placeholder={channel ? "••••••••" : "EAAG…"} disabled={disabled} className={cn(fieldClass, "font-mono")} />
                        </FieldLabel>
                        <FieldLabel label="App secret" hint={channel ? "Leave blank to keep the saved secret." : "App settings → Basic. Checks messages really come from Meta."}>
                            <input type="password" autoComplete="off" value={form.appSecret} onChange={(event) => setForm((current) => ({ ...current, appSecret: event.target.value }))} placeholder={channel ? "••••••••" : ""} disabled={disabled} className={cn(fieldClass, "font-mono")} />
                        </FieldLabel>
                    </div>
                )}
            </SettingsModal>
        </>
    );
}

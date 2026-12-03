"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { HugeiconsIcon } from "@hugeicons/react";
import Loading03Icon from "@hugeicons/core-free-icons/Loading03Icon";
import PlugSocketIcon from "@hugeicons/core-free-icons/PlugSocketIcon";
import { ArrowLeft, ChevronLeft, ChevronRight, RefreshCw, Search, ShoppingBag, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useAgentWorkspace } from "@/components/agents/AgentWorkspace";
import { AgentCatalog, catalogQueryKey, startCatalog, useCatalog } from "@/components/agents/AgentCatalog";
import { applyStudioResult, postStudioAction, StatusBadge } from "@/components/agents/studio";
import { readJson } from "@/components/agents/widget-preview";
import { cn } from "@/lib/utils";
import { AppTilesSkeleton } from "@/components/agents/AgentSkeletons";
import { Spinner } from "@/components/ui/spinner";

type AppTool = { name: string; description: string; readOnly: boolean; destructive: boolean };
/** A connected app as stored on the agent. */
type AgentApp = { id: string; name: string; tools: AppTool[]; enabled: string[]; icon?: string; nango?: { integration: string }; composio?: { toolkit: string } };
type CatalogApp = { id: string; name: string; provider: string; logo: string | null; categories?: string[] };
type Connection = { connectionId: string; integration: string; broken: boolean };
/** An app from the main catalog (Composio): connected per agent, by sign-in, a pasted key, or nothing. */
type ComposioApp = { id: string; name: string; logo: string | null; description: string; categories: string[]; tools: number; auth: "managed" | "key" | "none" };
type AppConnection = { connectionId: string; toolkit: string; status: string };
/** A tile in the Add integration panel: a catalog app, or a Nango app the catalog doesn't have. */
type Entry = { key: string; source: "composio" | "nango"; id: string; name: string; logo: string | null; description: string; categories: string[]; tools: number; app: ComposioApp | CatalogApp };
/** An app signed in to through its own MCP server (Bumpa…); not available until its address is set. */
type McpApp = { id: string; name: string; domain: string; category: string; url: string | null; available: boolean };
type AppsPayload = { configured: boolean; catalog: CatalogApp[]; connections: Connection[]; app_connections?: AppConnection[]; mcp_apps?: McpApp[] };
/** An MCP server on the agent, as stored. */
type AgentServer = { id: string; name: string; url: string; tools: unknown[]; enabled: string[] };
type SignInMessage = { type: "cencori:mcp-oauth"; ok: boolean; name?: string; on?: number; total?: number; error?: string };

const inputClass = "w-full rounded-md border border-border/50 bg-background px-3 py-2 text-sm outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-ring disabled:cursor-not-allowed disabled:opacity-60";
/** How long to wait for a sign-in to show up as a connection. */
const CONNECT_WAIT_MS = 5 * 60_000;
const CONNECT_POLL_MS = 2_000;

const appsQueryKey = (projectId: string, agentId: string) => ["agent-integrations", projectId, agentId];
/** The catalog is the same for every agent; only connections are the agent's. */
const appsCatalogKey = (projectId: string) => ["apps-catalog", projectId];
/** Apps shown per group before "Show all"; a search shows up to RESULTS_MAX. */
const GROUP_PREVIEW = 6;
const RESULTS_MAX = 60;
/** An app's page lists its tools this many at a time. */
const TOOLS_PER_PAGE = 10;
/** Paid through the agent's own payment account (above), not as a catalog app. */
const PAYMENT_APP_IDS = new Set(["paystack", "flutterwave", "stripe"]);
const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
const paymentsQueryKey = (projectId: string, agentId: string) => ["agent-payments", projectId, agentId];

type PaymentProviderInfo = { id: string; name: string; key_help: string; key_placeholder: string; available: boolean };
type ProjectPayment = { reference: string; amount: number; currency: string; description: string; status: "pending" | "paid" | "expired"; created_at: string; paid_at: string | null; customer: string | null };
type PaymentsPayload = {
    providers: PaymentProviderInfo[];
    payments: { provider: string; provider_name: string; mode: "live" | "test"; currency: string; connected_at: string; recent: ProjectPayment[] } | null;
    can_manage: boolean;
};

const PROVIDER_DOMAINS: Record<string, string> = { paystack: "paystack.com", flutterwave: "flutterwave.com", stripe: "stripe.com", bachs: "bachs.io" };
const faviconFor = (domain: string) => `https://www.google.com/s2/favicons?domain=${domain}&sz=64`;
const providerLogo = (id: string) => faviconFor(PROVIDER_DOMAINS[id] ?? `${id}.com`);

/** How the catalog is grouped, from the apps' own categories; the first group that matches wins. */
const APP_GROUPS: Array<{ id: string; label: string; match: string[] }> = [
    { id: "scheduling", label: "Calendar & scheduling", match: ["scheduling & booking", "calendar"] },
    { id: "messaging", label: "Messaging & email", match: ["phone & sms", "communication", "email", "team collaboration"] },
    { id: "customers", label: "CRM & support", match: ["crm", "sales & crm", "customer support", "contact management", "ticketing", "support"] },
    { id: "commerce", label: "Commerce & payments", match: ["ecommerce", "e-commerce", "payment processing", "payment", "accounting"] },
    { id: "social", label: "Social & marketing", match: ["social media marketing", "marketing", "marketing automation", "email newsletters", "social"] },
    { id: "docs", label: "Docs, files & forms", match: ["documents", "file management & storage", "forms & surveys"] },
    { id: "productivity", label: "Projects & productivity", match: ["project management", "task management", "productivity"] },
    { id: "data", label: "Data & analytics", match: ["analytics", "business intelligence", "databases"] },
    { id: "ai", label: "AI", match: ["artificial intelligence", "ai agents", "ai models", "ai content generation", "ai web scraping"] },
    { id: "developer", label: "Developer tools", match: ["developer tools", "server monitoring", "it operations", "security & identity tools"] },
];
const groupOf = (entry: { categories?: string[] }) => APP_GROUPS.find((group) => entry.categories?.some((category) => group.match.includes(category.toLowerCase())))?.id ?? "other";
/** A tool's name without its app's prefix: GOOGLECALENDAR_EVENTS_LIST → events_list. */
const toolLabel = (app: AgentApp, name: string) => (app.nango
    ? name.replace(`${app.nango.integration}__`, "")
    : app.composio ? name.replace(new RegExp(`^${app.composio.toolkit.replace(/[^a-z0-9]/gi, "")}_`, "i"), "").toLowerCase() : name);

function formatMoney(amount: number, currency: string) {
    try {
        return new Intl.NumberFormat("en-NG", { style: "currency", currency, currencyDisplay: "narrowSymbol", minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 }).format(amount);
    } catch {
        return `${currency} ${amount}`;
    }
}

/** A window opened on the click (so it isn't blocked), pointed at the app's sign-in once we have it. */
function openConnectWindow(appName: string): Window | null {
    const width = 520;
    const height = 720;
    const left = Math.max(0, window.screenX + (window.outerWidth - width) / 2);
    const top = Math.max(0, window.screenY + (window.outerHeight - height) / 2);
    const popup = window.open("", "cencori-integration-connect", `width=${width},height=${height},left=${left},top=${top}`);
    if (!popup) return null;
    try {
        popup.document.title = "Connecting…";
        popup.document.body.style.cssText = "margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font:14px -apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif;color:#666";
        popup.document.body.textContent = `Opening ${appName}…`;
    } catch {
        // A window left from an earlier connect may be on another site; it's reused as is.
    }
    return popup;
}

/** A tile's status, top right, as the dashboard's badges: grey to connect, green once connected, amber when it needs signing in again. */
function Badge({ tone, children }: { tone: "gray" | "green" | "amber"; children: string }) {
    return (
        <span className="ml-auto self-start">
            <StatusBadge status={tone === "green" ? "active" : tone === "amber" ? "stale" : "none"} label={children} />
        </span>
    );
}

function Logo({ src, icon, busy }: { src?: string | null; icon?: React.ReactNode; busy?: boolean }) {
    return (
        <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted/70">
            {busy
                ? <HugeiconsIcon icon={Loading03Icon} className="h-4 w-4 animate-spin text-muted-foreground" />
                // eslint-disable-next-line @next/next/no-img-element -- the app's logo from the integrations catalog
                : src ? <img src={src} alt="" loading="lazy" className="h-5 w-5 object-contain" /> : icon ?? <HugeiconsIcon icon={PlugSocketIcon} className="h-4 w-4" />}
        </span>
    );
}

/**
 * The agent's connected apps: 2,000+ apps from the catalog (Composio, plus
 * the Nango apps it lacks), each connected for this agent alone, and the
 * tools of each it may use; plus its own payment provider account and its own products, which
 * belong to this agent alone. The page header owns the Add integration button once apps exist.
 */
export function AgentIntegrations() {
    const { projectId, agent, version, editable, canManage, busy } = useAgentWorkspace();
    const queryClient = useQueryClient();
    const apps = ((version?.config_json.integrations ?? []) as AgentApp[]).filter((app) => app && typeof app.id === "string" && (app.nango || app.composio));
    /** A category opened from its "Show all": every app in it, with a way back to the main page. */
    const [category, setCategory] = useState<string | null>(null);
    const rootRef = useRef<HTMLDivElement | null>(null);
    /** An app's own page: what it is, Connect, and its tools a page at a time. */
    const [openApp, setOpenApp] = useState<{ source: "composio" | "nango"; id: string } | null>(null);
    const [toolPage, setToolPage] = useState(0);
    const openAppPage = (app: { source: "composio" | "nango"; id: string } | null) => {
        setOpenApp(app);
        setToolPage(0);
        setError(null);
        rootRef.current?.scrollIntoView({ block: "start" });
    };
    const openCategory = (id: string | null) => {
        setCategory(id);
        setQuery("");
        setExpanded(new Set());
        rootRef.current?.scrollIntoView({ block: "start" });
    };
    const [expanded, setExpanded] = useState<Set<string>>(new Set());
    const [working, setWorking] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [query, setQuery] = useState("");
    const popupRef = useRef<Window | null>(null);
    const signInPopupRef = useRef<Window | null>(null);
    const cancelled = useRef(false);
    const canEdit = canManage && editable;
    const locked = !canEdit || !!busy || !!working;

    // The agent's own account and catalog: nothing here is shared with the project's other agents.
    const paymentsEndpoint = `/api/projects/${projectId}/payments?agent_id=${encodeURIComponent(agent.id)}`;
    const paymentsQuery = useQuery({
        queryKey: paymentsQueryKey(projectId, agent.id),
        queryFn: async () => readJson<PaymentsPayload>(await fetch(paymentsEndpoint, { cache: "no-store" })),
        staleTime: 30_000,
    });
    const payments = paymentsQuery.data?.payments ?? null;
    const paymentProviders = paymentsQuery.data?.providers ?? [];
    const takePaymentsOn = !!(version?.config_json.system_tools as { take_payments?: unknown } | undefined)?.take_payments;
    // Adding a payment provider: its key form takes over the panel.
    const [paymentForm, setPaymentForm] = useState<PaymentProviderInfo | null>(null);
    // Errors show as a toast; only the payment key form keeps its own, next to the key.
    useEffect(() => {
        if (!error || paymentForm) return;
        toast.error(error);
        setError(null);
    }, [error, paymentForm]);
    const [paymentKey, setPaymentKey] = useState("");

    const catalogQuery = useCatalog(projectId, agent.id);
    const hasCatalog = !!catalogQuery.data?.catalog;

    const appsQuery = useQuery({
        queryKey: appsQueryKey(projectId, agent.id),
        queryFn: async () => postStudioAction(projectId, "integrations_list", { agent_id: agent.id }) as Promise<AppsPayload>,
        staleTime: 30_000,
    });
    const appsCatalogQuery = useQuery({
        queryKey: appsCatalogKey(projectId),
        queryFn: async () => postStudioAction(projectId, "apps_catalog") as Promise<{ apps: ComposioApp[] }>,
        staleTime: 10 * 60_000,
    });
    const composioApps = appsCatalogQuery.data?.apps ?? [];
    const appConnections = appsQuery.data?.app_connections ?? [];
    const appSignedIn = (toolkit: string) => appConnections.some((c) => c.toolkit === toolkit && c.status === "ACTIVE");
    const openOnAgent = openApp ? apps.find((app) => (openApp.source === "composio" ? app.composio?.toolkit : app.nango?.integration) === openApp.id) ?? null : null;
    // An app's tools before it's connected (once it is, they're the ones stored on the agent).
    const appToolsQuery = useQuery({
        queryKey: ["app-tools", projectId, openApp?.id ?? ""],
        queryFn: async () => postStudioAction(projectId, "app_tools", { app: openApp!.id }) as Promise<{ tools: AppTool[] }>,
        staleTime: 10 * 60_000,
        enabled: openApp?.source === "composio" && !openOnAgent,
    });
    const catalog = appsQuery.data?.catalog ?? [];
    const connections = appsQuery.data?.connections ?? [];
    const connected = (integration: string) => connections.some((c) => c.integration === integration);
    const brokenFor = (integration: string) => connections.some((c) => c.integration === integration && c.broken);
    const logoFor = (integration: string) => catalog.find((app) => app.id === integration)?.logo ?? null;
    const mcpApps = appsQuery.data?.mcp_apps ?? [];
    const servers = ((version?.config_json.mcp_servers ?? []) as AgentServer[]).filter((server) => server && typeof server.id === "string");
    const serverFor = (app: McpApp) => (app.url ? servers.find((server) => server.url.replace(/\/$/, "") === app.url!.replace(/\/$/, "")) ?? null : null);
    const connectedMcpApps = mcpApps.map((app) => ({ app, server: serverFor(app) })).filter((entry): entry is { app: McpApp; server: AgentServer } => !!entry.server);

    /** Once something is connected: an app stays on its page (now with its switches); a payment account shows under Connected. */
    const done = () => {
        setPaymentForm(null);
        setPaymentKey("");
    };
    useEffect(() => () => { cancelled.current = true; }, []);

    // Show the saved draft from the response; the full reload runs in the background.
    const refetchAgent = (result?: Record<string, unknown> | null) => applyStudioResult(queryClient, projectId, result);

    /** Add (or refresh) the app on this agent's draft, once the project has it connected. */
    const attach = async (integration: string, name: string, refreshing = false) => {
        if (!version) return;
        const result = await postStudioAction(projectId, "integration_attach", { agent_id: agent.id, version_id: version.id, integration }) as { integration?: AgentApp };
        refetchAgent(result as Record<string, unknown>);
        const app = result.integration;
        toast.success(refreshing ? `${name} refreshed` : `${name} added`, app ? { description: `${app.enabled.length} of ${app.tools.length} tools on.` } : undefined);
    };

    /** Add (or refresh) a catalog app on this agent's draft, once it's connected (or needs no connecting). */
    const attachApp = async (app: { id: string; name: string }, refreshing = false) => {
        if (!version) return;
        const result = await postStudioAction(projectId, "app_attach", { agent_id: agent.id, version_id: version.id, app: app.id }) as { integration?: AgentApp };
        refetchAgent(result as Record<string, unknown>);
        const added = result.integration;
        toast.success(refreshing ? `${app.name} refreshed` : `${app.name} added`, added ? { description: `${added.enabled.length} of ${added.tools.length} tools on.` } : undefined);
    };

    /** Pick a catalog app: connect it for this agent (sign in or paste a key) unless it needs none, then add it. */
    const pickApp = async (app: ComposioApp) => {
        setError(null);
        setWorking(`app:${app.id}`);
        const needsSignIn = app.auth !== "none" && !appSignedIn(app.id);
        const popup = needsSignIn ? openConnectWindow(app.name) : null;
        try {
            if (needsSignIn) {
                if (!popup) throw new Error("Your browser blocked the sign-in window. Allow pop-ups for this site and try again.");
                const { url } = await postStudioAction(projectId, "app_connect", { agent_id: agent.id, app: app.id }) as { url: string };
                popup.location.href = url;
                popupRef.current = popup;
                const started = Date.now();
                for (;;) {
                    if (cancelled.current) return;
                    await new Promise((resolve) => setTimeout(resolve, CONNECT_POLL_MS));
                    const fresh = await queryClient.fetchQuery({ queryKey: appsQueryKey(projectId, agent.id), queryFn: async () => postStudioAction(projectId, "integrations_list", { agent_id: agent.id }) as Promise<AppsPayload>, staleTime: 0 });
                    if ((fresh.app_connections ?? []).some((c) => c.toolkit === app.id && c.status === "ACTIVE")) break;
                    const closed = !popupRef.current || popupRef.current.closed;
                    if ((closed && Date.now() - started > CONNECT_POLL_MS * 3) || Date.now() - started > CONNECT_WAIT_MS) {
                        throw new Error(`${app.name} wasn't connected. Try again when you're ready.`);
                    }
                }
                popupRef.current?.close();
            }
            await attachApp(app);
            done();
        } catch (cause) {
            popup?.close();
            setError(cause instanceof Error ? cause.message : `Couldn't add ${app.name}.`);
        } finally {
            setWorking(null);
        }
    };

    /** Pick an app in the catalog: connect it if the project hasn't, then add it to the agent. */
    const pick = async (app: CatalogApp) => {
        setError(null);
        setWorking(app.id);
        // Opened during the click; closed straight away if no sign-in is needed.
        const needsSignIn = !connected(app.id) || brokenFor(app.id);
        const popup = needsSignIn ? openConnectWindow(app.name) : null;
        try {
            if (needsSignIn) {
                if (!popup) throw new Error("Your browser blocked the sign-in window. Allow pop-ups for this site and try again.");
                const { url } = await postStudioAction(projectId, "integration_connect", { agent_id: agent.id, integration: app.id }) as { url: string };
                popup.location.href = url;
                popupRef.current = popup;
                const started = Date.now();
                const before = new Set(connections.filter((c) => c.integration === app.id).map((c) => c.connectionId));
                // The sign-in page closes or finishes on its own; watch for the new connection.
                for (;;) {
                    if (cancelled.current) return;
                    await new Promise((resolve) => setTimeout(resolve, CONNECT_POLL_MS));
                    const fresh = await queryClient.fetchQuery({ queryKey: appsQueryKey(projectId, agent.id), queryFn: async () => postStudioAction(projectId, "integrations_list", { agent_id: agent.id }) as Promise<AppsPayload>, staleTime: 0 });
                    if (fresh.connections.some((c) => c.integration === app.id && !before.has(c.connectionId))) break;
                    const closed = !popupRef.current || popupRef.current.closed;
                    if ((closed && Date.now() - started > CONNECT_POLL_MS * 3) || Date.now() - started > CONNECT_WAIT_MS) {
                        throw new Error(`${app.name} wasn't connected. Try again when you're ready.`);
                    }
                }
                popupRef.current?.close();
            }
            await attach(app.id, app.name);
            done();
        } catch (cause) {
            popup?.close();
            setError(cause instanceof Error ? cause.message : `Couldn't add ${app.name}.`);
        } finally {
            setWorking(null);
        }
    };

    /** Sign in to an app's own MCP server in a popup; the callback page reports back with a message. */
    const signInApp = async (app: McpApp) => {
        if (!version) return;
        setError(null);
        setWorking(app.id);
        const popup = openConnectWindow(app.name);
        try {
            if (!popup) throw new Error("Your browser blocked the sign-in window. Allow pop-ups for this site and try again.");
            const { authorize_url: url } = await postStudioAction(projectId, "mcp_oauth_start", { agent_id: agent.id, version_id: version.id, app: app.id }) as { authorize_url: string };
            popup.location.href = url;
            signInPopupRef.current = popup;
        } catch (cause) {
            popup?.close();
            setWorking(null);
            setError(cause instanceof Error ? cause.message : `Couldn't start signing in to ${app.name}.`);
        }
    };

    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            if (event.origin !== window.location.origin || (event.data as SignInMessage | null)?.type !== "cencori:mcp-oauth") return;
            const result = event.data as SignInMessage;
            setWorking(null);
            if (!result.ok) {
                setError(result.error ?? "Sign-in didn't complete.");
                return;
            }
            void refetchAgent();
            done();
            toast.success(`${result.name} connected`, { description: `${result.on} of ${result.total} tools on.` });
        };
        window.addEventListener("message", onMessage);
        // Stop waiting if the sign-in window is closed without finishing.
        const poll = window.setInterval(() => {
            if (signInPopupRef.current?.closed) {
                signInPopupRef.current = null;
                setWorking(null);
            }
        }, 800);
        return () => {
            window.removeEventListener("message", onMessage);
            window.clearInterval(poll);
        };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    const removeServer = async (server: AgentServer, name: string) => {
        if (!version) return;
        setWorking(server.id);
        setError(null);
        try {
            refetchAgent(await postStudioAction(projectId, "save_tools", { agent_id: agent.id, version_id: version.id, mcp_servers: servers.filter((s) => s.id !== server.id).map(({ id, name: serverName, enabled }) => ({ id, name: serverName, enabled })) }));
            toast.success(`${name} removed`);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Couldn't remove it. Try again.");
        } finally {
            setWorking(null);
        }
    };

    const saveApps = async (next: AgentApp[], message: string) => {
        if (!version) return;
        setWorking("save");
        setError(null);
        try {
            refetchAgent(await postStudioAction(projectId, "save_tools", { agent_id: agent.id, version_id: version.id, integrations: next.map(({ id, name, enabled }) => ({ id, name, enabled })) }));
            if (message) toast.success(message);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Couldn't save. Try again.");
        } finally {
            setWorking(null);
        }
    };

    const refresh = async (app: AgentApp) => {
        setWorking(app.id);
        setError(null);
        try {
            if (app.composio) await attachApp({ id: app.composio.toolkit, name: app.name }, true);
            else await attach(app.nango!.integration, app.name, true);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : `Couldn't refresh ${app.name}.`);
        } finally {
            setWorking(null);
        }
    };

    /** Connect this agent's own payment provider account, and switch Take payments on in its draft. */
    const connectPayments = async (provider: PaymentProviderInfo) => {
        setError(null);
        setWorking(`pay:${provider.id}`);
        try {
            const result = await readJson<PaymentsPayload>(await fetch(paymentsEndpoint, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ provider: provider.id, secret_key: paymentKey }),
            }));
            queryClient.setQueryData(paymentsQueryKey(projectId, agent.id), result);
            setPaymentKey("");
            let note = takePaymentsOn ? `${agent.name} can take payments.` : "";
            if (!takePaymentsOn && version && editable) {
                const current = (version.config_json.system_tools ?? {}) as Record<string, unknown>;
                refetchAgent(await postStudioAction(projectId, "save_tools", { agent_id: agent.id, version_id: version.id, system_tools: { ...current, take_payments: {} } }));
                note = "Take payments is on in this draft. Publish to make it live.";
            } else if (!takePaymentsOn) {
                note = "Turn on Take payments under Tools in a new draft.";
            }
            toast.success(`${provider.name} connected`, { description: note });
            setPaymentForm(null);
            done();
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : `Couldn't connect ${provider.name}.`);
        } finally {
            setWorking(null);
        }
    };

    const disconnectPayments = async () => {
        setError(null);
        setWorking("pay:disconnect");
        try {
            const result = await readJson<PaymentsPayload>(await fetch(paymentsEndpoint, { method: "DELETE" }));
            queryClient.setQueryData(paymentsQueryKey(projectId, agent.id), result);
            toast.success(`Payments disconnected from ${agent.name}`);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Couldn't disconnect. Try again.");
        } finally {
            setWorking(null);
        }
    };

    /** This agent's own product list. */
    const addCatalog = async () => {
        setError(null);
        setWorking("catalog");
        try {
            const { payload, note } = await startCatalog(projectId, agent.id, version ?? null, editable);
            queryClient.setQueryData(catalogQueryKey(projectId, agent.id), payload);
            refetchAgent();
            toast.success("Products added", { description: note || (payload.catalog?.products.length ? "" : "Add your products, or import a spreadsheet.") || undefined });
            done();
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Couldn't add products.");
        } finally {
            setWorking(null);
        }
    };

    const term = query.trim().toLowerCase();
    // The catalog (Composio), then the Nango apps it doesn't have (WooCommerce…). Big apps first: more tools, more use.
    const covered = new Set(composioApps.map((app) => normalize(app.name)));
    const entries: Entry[] = [
        ...composioApps.filter((app) => !PAYMENT_APP_IDS.has(app.id)).map((app): Entry => ({ key: `c:${app.id}`, source: "composio", id: app.id, name: app.name, logo: app.logo, description: app.description, categories: app.categories, tools: app.tools, app })),
        ...catalog.filter((app) => !covered.has(normalize(app.name)) && !covered.has(normalize(app.provider))).map((app): Entry => ({ key: `n:${app.id}`, source: "nango", id: app.id, name: app.name, logo: app.logo, description: "", categories: app.categories ?? [], tools: 0, app })),
    ].sort((a, b) => b.tools - a.tools);
    const rank = (entry: Entry) => {
        const name = entry.name.toLowerCase();
        return name.startsWith(term) ? 0 : name.includes(term) ? 1 : entry.categories.some((c) => c.toLowerCase().includes(term)) ? 2 : entry.description.toLowerCase().includes(term) ? 3 : 4;
    };
    const results = term ? entries.map((entry) => ({ entry, r: rank(entry) })).filter(({ r }) => r < 4).sort((a, b) => a.r - b.r).slice(0, RESULTS_MAX).map(({ entry }) => entry) : [];
    const visibleProviders = paymentProviders.filter((provider) => !term || provider.name.toLowerCase().includes(term) || "payments".includes(term));
    const showCatalogTile = !term || "products catalog shop store sell orders".includes(term);
    const visibleMcpApps = mcpApps.filter((app) => !term || app.name.toLowerCase().includes(term));
    const allGroups = [...APP_GROUPS, { id: "other", label: "Other apps", match: [] }];
    const openGroup = category ? allGroups.find((group) => group.id === category) ?? null : null;
    const groups = openGroup
        // One category, all of it; a search narrows it.
        ? [{ ...openGroup, apps: entries.filter((entry) => groupOf(entry) === openGroup.id && (!term || rank(entry) < 4)), total: 0 }]
        : term
            ? [{ id: "results", label: results.length >= RESULTS_MAX ? `Top ${RESULTS_MAX} matches` : "Apps", match: [], apps: results, total: results.length }].filter((group) => group.apps.length > 0 || showCatalogTile || visibleMcpApps.length > 0)
            : allGroups
                .map((group) => {
                    const all = entries.filter((entry) => groupOf(entry) === group.id);
                    return { ...group, apps: all.slice(0, GROUP_PREVIEW), total: all.length };
                })
                .filter((group) => group.apps.length > 0 || (group.id === "commerce" && showCatalogTile) || visibleMcpApps.some((app) => app.category === group.id));
    const specialGroup = openGroup ? openGroup.id : term ? "results" : "commerce";
    const categoryTotal = openGroup ? entries.filter((entry) => groupOf(entry) === openGroup.id).length : 0;
    const notConfigured = appsQuery.data && !appsQuery.data.configured && !composioApps.length;

    // Filled with the border colour instead of outlined, so the tiles stand off the page.
    const tile = "relative flex items-center gap-2.5 rounded-lg bg-border/30 p-3 text-left transition-colors hover:bg-border/50 disabled:cursor-default disabled:opacity-60 disabled:hover:bg-border/30";

    // What the agent has: its apps, payment account, products and signed-in MCP apps. They sit first, and open in place.
    const connectedItems: Array<{ key: string; name: string; logo?: string | null; icon?: React.ReactNode; sub: string; broken?: boolean; open?: { source: "composio" | "nango"; id: string } }> = [
        ...(payments ? [{ key: "payments", name: payments.provider_name, logo: providerLogo(payments.provider), sub: `Payments in ${payments.currency}${payments.mode === "test" ? " · test" : ""}` }] : []),
        ...(hasCatalog ? [{ key: "products", name: "Your products", icon: <ShoppingBag className="h-4 w-4" />, sub: `${catalogQuery.data?.catalog?.products.length ?? 0} products` }] : []),
        ...connectedMcpApps.map(({ app, server }) => ({ key: `mcp:${server.id}`, name: app.name, logo: faviconFor(app.domain), sub: `${server.enabled.length} of ${server.tools.length} tools on` })),
        ...apps.map((app) => {
            const integration = app.nango?.integration ?? app.composio!.toolkit;
            const catalogApp = app.composio ? composioApps.find((c) => c.id === integration) : undefined;
            const broken = app.composio
                ? !!appsQuery.data && !!catalogApp && catalogApp.auth !== "none" && !appSignedIn(integration)
                : brokenFor(integration) || (!!appsQuery.data && !connected(integration));
            return { key: `app:${app.id}`, name: app.name, logo: app.icon ?? catalogApp?.logo ?? logoFor(integration), sub: `${app.enabled.length} of ${app.tools.length} tools on`, broken, open: { source: app.composio ? "composio" as const : "nango" as const, id: integration } };
        }),
    ];
    const selected = connectedItems.find((item) => expanded.has(item.key)) ?? null;
    const select = (key: string) => setExpanded((current) => (current.has(key) ? new Set() : new Set([key])));
    const onAgentComposio = new Set(apps.flatMap((app) => (app.composio ? [app.composio.toolkit] : [])));
    const onAgentNango = new Set(apps.flatMap((app) => (app.nango ? [app.nango.integration] : [])));

    /** What a connected item shows when opened: its tools, payments or products, and how to remove it. */
    const detail = (key: string) => {
        if (key === "payments" && payments) {
            return (
                <div>
                    <header className="flex items-center justify-between gap-3 border-b border-border/60 px-4 py-3">
                        <span className="text-xs text-muted-foreground">Payments in {payments.currency}{payments.mode === "test" ? " · test mode" : ""} · {takePaymentsOn ? "Take payments on" : "Take payments off (turn it on under Configure)"}</span>
                        {canEdit && paymentsQuery.data?.can_manage && (
                            <Button variant="ghost" size="sm" className="h-7 gap-1.5 text-xs text-muted-foreground hover:text-destructive" onClick={() => void disconnectPayments()} disabled={locked}>
                                {working === "pay:disconnect" ? <HugeiconsIcon icon={Loading03Icon} className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                                Disconnect
                            </Button>
                        )}
                    </header>
                    {payments.recent.length === 0
                        ? <p className="px-4 py-3 text-xs text-muted-foreground">No payments yet. Links {agent.name} sends show up here.</p>
                        : (
                            <ul className="divide-y divide-border/60">
                                {payments.recent.map((payment) => (
                                    <li key={payment.reference} className="flex items-start justify-between gap-4 px-4 py-2.5 text-xs">
                                        <span className="min-w-0">
                                            <span className="font-medium">{formatMoney(payment.amount, payment.currency)}</span> · {payment.description}
                                            {payment.customer && <span className="block text-[11px] text-muted-foreground">{payment.customer}</span>}
                                        </span>
                                        <span className={cn("shrink-0 text-[11px]", payment.status === "paid" ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground")}>
                                            {payment.status === "paid" ? "Paid" : payment.status === "pending" ? "Waiting" : "Expired"} · {new Date(payment.paid_at ?? payment.created_at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        )}
                </div>
            );
        }
        if (key === "products") return <div className="p-4"><AgentCatalog /></div>;
        const mcp = connectedMcpApps.find(({ server }) => key === `mcp:${server.id}`);
        if (mcp) {
            return (
                <header className="flex items-center justify-between gap-3 px-4 py-3">
                    <span className="text-xs text-muted-foreground">Signed in. Its tools are switched on and off under MCP.</span>
                    {canEdit && (
                        <Button variant="ghost" size="sm" className="h-7 gap-1.5 text-xs text-muted-foreground hover:text-destructive" onClick={() => void removeServer(mcp.server, mcp.app.name)} disabled={locked}>
                            {working === mcp.server.id ? <HugeiconsIcon icon={Loading03Icon} className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                            Remove
                        </Button>
                    )}
                </header>
            );
        }
        return null;
    };

    const sectionTitle = (label: string, action?: React.ReactNode) => (
        <h3 className="mb-2 flex items-center justify-between text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            <span>{label}</span>
            {action}
        </h3>
    );
    const grid = "grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4";
    const loading = appsQuery.isLoading || appsCatalogQuery.isLoading;

    if (openApp) {
        const composioApp = openApp.source === "composio" ? composioApps.find((app) => app.id === openApp.id) ?? null : null;
        const nangoApp = openApp.source === "nango" ? catalog.find((app) => app.id === openApp.id) ?? null : null;
        const name = openOnAgent?.name ?? composioApp?.name ?? nangoApp?.name ?? openApp.id;
        const logo = openOnAgent?.icon ?? composioApp?.logo ?? nangoApp?.logo ?? null;
        const broken = openOnAgent ? connectedItems.find((item) => item.key === `app:${openOnAgent.id}`)?.broken : false;
        const busy = working === (composioApp ? `app:${openApp.id}` : openApp.id);
        const tools: AppTool[] = openOnAgent
            ? [...openOnAgent.tools].sort((a, b) => Number(openOnAgent.enabled.includes(b.name)) - Number(openOnAgent.enabled.includes(a.name)))
            : appToolsQuery.data?.tools ?? [];
        const pages = Math.max(1, Math.ceil(tools.length / TOOLS_PER_PAGE));
        const page = Math.min(toolPage, pages - 1);
        const shown = tools.slice(page * TOOLS_PER_PAGE, (page + 1) * TOOLS_PER_PAGE);
        const label = (tool: string) => (openOnAgent ? toolLabel(openOnAgent, tool) : composioApp ? toolLabel({ id: "", name, tools: [], enabled: [], composio: { toolkit: composioApp.id } }, tool) : tool);
        const how = composioApp
            ? composioApp.auth === "none" ? "No sign-in needed" : composioApp.auth === "key" ? "Connects with an API key" : "Connects by signing in"
            : "Connects by signing in";
        const connect = () => void (composioApp ? pickApp(composioApp) : nangoApp ? pick(nangoApp) : undefined);
        return (
            <div ref={rootRef} className="scroll-mt-6 space-y-6">
                <button type="button" onClick={() => openAppPage(null)} className="flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground">
                    <ArrowLeft className="h-3.5 w-3.5" /> {openGroup ? openGroup.label : "All integrations"}
                </button>
                <header className="flex items-start gap-4">
                    <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-border/30">
                        {/* eslint-disable-next-line @next/next/no-img-element -- the app's logo from the integrations catalog */}
                        {logo ? <img src={logo} alt="" className="h-7 w-7 object-contain" /> : <HugeiconsIcon icon={PlugSocketIcon} className="h-5 w-5" />}
                    </span>
                    <div className="min-w-0 flex-1">
                        <h2 className="flex items-center gap-2 text-base font-medium">
                            {name}
                            {openOnAgent && <StatusBadge status={broken ? "stale" : "active"} label={broken ? "Reconnect" : "Connected"} />}
                        </h2>
                        {composioApp?.description && <p className="mt-1 max-w-[60ch] text-xs leading-5 text-muted-foreground">{composioApp.description}</p>}
                        <p className="mt-1 text-[11px] text-muted-foreground">
                            {(openOnAgent ? openOnAgent.tools.length : composioApp?.tools ?? 0).toLocaleString()} tools · {how}{openOnAgent ? ` · ${openOnAgent.enabled.length} on` : ""}
                        </p>
                    </div>
                    {canEdit && (
                        <div className="flex shrink-0 items-center gap-1">
                            {openOnAgent ? (
                                <>
                                    {broken && <Button size="sm" className="h-8 gap-1.5 text-xs" onClick={connect} disabled={locked}>{busy && <Spinner className="h-3.5 w-3.5" />}Reconnect</Button>}
                                    <Button variant="ghost" size="sm" className="h-8 gap-1.5 text-xs text-muted-foreground hover:text-foreground" onClick={() => void refresh(openOnAgent)} disabled={locked}>
                                        {working === openOnAgent.id ? <Spinner className="h-3.5 w-3.5" /> : <RefreshCw className="h-3.5 w-3.5" />}
                                        Refresh tools
                                    </Button>
                                    <Button variant="ghost" size="sm" className="h-8 gap-1.5 text-xs text-muted-foreground hover:text-destructive" onClick={() => void saveApps(apps.filter((a) => a.id !== openOnAgent.id), `${name} removed`)} disabled={locked}>
                                        <Trash2 className="h-3.5 w-3.5" />
                                        Remove
                                    </Button>
                                </>
                            ) : (
                                <Button size="sm" className="h-8 gap-1.5 px-4 text-xs" onClick={connect} disabled={locked || (!composioApp && !nangoApp)}>
                                    {busy && <Spinner className="h-3.5 w-3.5" />}
                                    {busy ? (composioApp?.auth === "none" ? "Adding…" : "Waiting for sign-in…") : "Connect"}
                                </Button>
                            )}
                        </div>
                    )}
                </header>

                <section>
                    {sectionTitle("Tools", openOnAgent ? <span className="normal-case tracking-normal">Switch on what {agent.name} may use</span> : undefined)}
                    {!openOnAgent && !composioApp ? (
                        <p className="rounded-lg bg-border/30 px-4 py-6 text-center text-xs text-muted-foreground">Its tools show here once it&apos;s connected.</p>
                    ) : !openOnAgent && appToolsQuery.isLoading ? (
                        <p className="rounded-lg bg-border/30 px-4 py-6 text-center text-xs text-muted-foreground"><Spinner className="mr-2 inline h-3.5 w-3.5" />Loading its tools…</p>
                    ) : tools.length === 0 ? (
                        <p className="rounded-lg bg-border/30 px-4 py-6 text-center text-xs text-muted-foreground">{appToolsQuery.error instanceof Error ? appToolsQuery.error.message : "No tools yet."}</p>
                    ) : (
                        <>
                            <ul className="divide-y divide-border/60 overflow-hidden rounded-lg bg-border/30">
                                {shown.map((tool) => (
                                    <li key={tool.name} className="flex items-start justify-between gap-4 px-4 py-3">
                                        <div className="min-w-0">
                                            <p className="flex items-center gap-2">
                                                <span className="truncate font-mono text-[13px]">{label(tool.name)}</span>
                                                {tool.destructive && <span className="shrink-0 rounded-[4px] border border-destructive/30 px-1.5 text-[10px] text-destructive">Can delete</span>}
                                            </p>
                                            {tool.description && <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{tool.description}</p>}
                                        </div>
                                        {openOnAgent && (
                                            <Switch
                                                checked={openOnAgent.enabled.includes(tool.name)}
                                                disabled={locked}
                                                aria-label={tool.name}
                                                onCheckedChange={(checked) => void saveApps(apps.map((a) => (a.id === openOnAgent.id ? { ...a, enabled: checked ? [...a.enabled, tool.name] : a.enabled.filter((n) => n !== tool.name) } : a)), "")}
                                            />
                                        )}
                                    </li>
                                ))}
                            </ul>
                            {tools.length > TOOLS_PER_PAGE && (
                                <div className="mt-3 flex items-center justify-between text-xs text-muted-foreground">
                                    <span>{(page * TOOLS_PER_PAGE + 1).toLocaleString()}–{Math.min((page + 1) * TOOLS_PER_PAGE, tools.length).toLocaleString()} of {tools.length.toLocaleString()}</span>
                                    <div className="flex items-center gap-1">
                                        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => setToolPage(page - 1)} disabled={page === 0} aria-label="Previous tools"><ChevronLeft className="h-4 w-4" /></Button>
                                        <span className="tabular-nums">{page + 1} / {pages}</span>
                                        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => setToolPage(page + 1)} disabled={page >= pages - 1} aria-label="Next tools"><ChevronRight className="h-4 w-4" /></Button>
                                    </div>
                                </div>
                            )}
                        </>
                    )}
                </section>
            </div>
        );
    }

    if (paymentForm) {
        return (
            <div className="max-w-md space-y-4">
                <button type="button" onClick={() => { setPaymentForm(null); setError(null); }} className="flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground">
                    <ArrowLeft className="h-3.5 w-3.5" /> All integrations
                </button>
                <div className="flex items-center gap-3">
                    <Logo src={providerLogo(paymentForm.id)} />
                    <div>
                        <p className="text-sm font-medium">Connect {paymentForm.name}</p>
                        <p className="text-xs text-muted-foreground">Payments {agent.name} takes go straight to this {paymentForm.name} account. Other agents don&apos;t use it.</p>
                    </div>
                </div>
                <label className="block">
                    <span className="mb-1.5 block text-xs font-medium">Secret key</span>
                    <input type="password" autoComplete="off" value={paymentKey} onChange={(event) => setPaymentKey(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && paymentKey.trim()) void connectPayments(paymentForm); }} placeholder={paymentForm.key_placeholder} autoFocus className={cn(inputClass, "font-mono")} />
                    <span className="mt-1.5 block text-[11px] leading-4 text-muted-foreground">{paymentForm.key_help}</span>
                </label>
                {payments && payments.provider !== paymentForm.id && (
                    <p className="rounded-md bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-400">This replaces {payments.provider_name}: {agent.name} takes payments through one provider at a time.</p>
                )}
                {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
                <Button size="sm" className="h-8 w-full gap-1.5 text-xs" disabled={!paymentKey.trim() || !!working || !paymentsQuery.data?.can_manage} onClick={() => void connectPayments(paymentForm)}>
                    {working === `pay:${paymentForm.id}` && <HugeiconsIcon icon={Loading03Icon} className="h-3.5 w-3.5 animate-spin" />}
                    Connect {paymentForm.name}
                </Button>
                {!paymentsQuery.data?.can_manage && <p className="text-[11px] text-muted-foreground">Only project admins can connect payments.</p>}
            </div>
        );
    }

    return (
        <div ref={rootRef} className="scroll-mt-6 space-y-6">
            {openGroup && (
                <div className="space-y-1">
                    <button type="button" onClick={() => openCategory(null)} className="flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground">
                        <ArrowLeft className="h-3.5 w-3.5" /> All integrations
                    </button>
                    <h2 className="text-sm font-medium">{openGroup.label} <span className="font-normal text-muted-foreground">· {categoryTotal.toLocaleString()} apps</span></h2>
                </div>
            )}
            <div className="space-y-2">
                <label className="relative block">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                    <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={openGroup ? `Search ${openGroup.label.toLowerCase()}` : "Search apps"} aria-label="Search apps" className="w-full rounded-md bg-border/30 py-2 pl-8 pr-3 text-sm outline-none transition-colors placeholder:text-muted-foreground/60 focus:bg-border/50" />
                </label>
            </div>

            {connectedItems.length > 0 && !term && !openGroup && (
                <section>
                    {sectionTitle("Connected")}
                    <div className={grid}>
                        {connectedItems.map((item) => (
                            <button key={item.key} type="button" onClick={() => (item.open ? openAppPage(item.open) : select(item.key))} aria-expanded={selected?.key === item.key} className={cn(tile, selected?.key === item.key && "bg-border/60")}>
                                <Logo src={item.logo} icon={item.icon} busy={working === item.key.replace(/^app:/, "")} />
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm">{item.name}</span>
                                    <span className="block truncate text-[11px] text-muted-foreground">{item.sub}</span>
                                </span>
                                <Badge tone={item.broken ? "amber" : "green"}>{item.broken ? "Reconnect" : "Connected"}</Badge>
                            </button>
                        ))}
                    </div>
                    {selected && <div className="mt-2 overflow-hidden rounded-lg border border-border/60">{detail(selected.key)}</div>}
                </section>
            )}

            {notConfigured ? (
                <p className="py-8 text-center text-xs text-muted-foreground">Integrations aren&apos;t set up on this server yet.</p>
            ) : loading ? (
                <AppTilesSkeleton />
            ) : (
                <>
                    {!openGroup && visibleProviders.filter((provider) => payments?.provider !== provider.id).length > 0 && (
                        <section>
                            {sectionTitle("Payments")}
                            <div className={grid}>
                                {visibleProviders.filter((provider) => payments?.provider !== provider.id).map((provider) => (
                                    <button key={provider.id} type="button" onClick={() => { setError(null); setPaymentForm(provider); }} disabled={!provider.available || !canEdit || locked} className={tile}>
                                        <Logo src={providerLogo(provider.id)} />
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-sm">{provider.name}</span>
                                            <span className="block truncate text-[11px] text-muted-foreground">Take payments</span>
                                        </span>
                                        <Badge tone="gray">{provider.available ? "Connect" : "Coming soon"}</Badge>
                                    </button>
                                ))}
                            </div>
                        </section>
                    )}
                    {groups.length === 0 && visibleProviders.length === 0 || (openGroup && groups[0].apps.length === 0) ? (
                        <p className="py-8 text-center text-xs text-muted-foreground">{entries.length === 0 ? "No apps are available yet." : "No apps match."}</p>
                    ) : groups.map((group) => {
                        const list = group.apps.filter((entry) => !(entry.source === "composio" ? onAgentComposio : onAgentNango).has(entry.id));
                        const mcpTiles = visibleMcpApps.filter((app) => !serverFor(app) && (app.category === group.id || (term && !openGroup && group.id === specialGroup)));
                        const productsTile = group.id === specialGroup && showCatalogTile && !hasCatalog;
                        if (list.length === 0 && mcpTiles.length === 0 && !productsTile) return null;
                        return (
                            <section key={group.id}>
                                {!openGroup && sectionTitle(group.label, !term && group.total > GROUP_PREVIEW && (
                                    <button type="button" className="normal-case tracking-normal transition-colors hover:text-foreground" onClick={() => openCategory(group.id)}>
                                        Show all {group.total.toLocaleString()}
                                    </button>
                                ))}
                                <div className={grid}>
                                    {productsTile && (
                                        <button type="button" onClick={() => void addCatalog()} disabled={locked || !canManage} className={tile}>
                                            <Logo icon={<ShoppingBag className="h-4 w-4" />} busy={working === "catalog"} />
                                            <span className="min-w-0 flex-1">
                                                <span className="block truncate text-sm">Your products</span>
                                                <span className="block truncate text-[11px] text-muted-foreground">List or import them</span>
                                            </span>
                                            <Badge tone="gray">Add</Badge>
                                        </button>
                                    )}
                                    {mcpTiles.map((app) => (
                                        <button key={`mcp:${app.id}`} type="button" onClick={() => void signInApp(app)} disabled={locked || !app.available} className={tile}>
                                            <Logo src={faviconFor(app.domain)} busy={working === app.id} />
                                            <span className="min-w-0 flex-1">
                                                <span className="block truncate text-sm">{app.name}</span>
                                                <span className="block truncate text-[11px] text-muted-foreground">{working === app.id ? "Waiting for sign-in…" : "Sign in"}</span>
                                            </span>
                                            <Badge tone="gray">{app.available ? "Connect" : "Coming soon"}</Badge>
                                        </button>
                                    ))}
                                    {list.map((entry) => {
                                        const composioApp = entry.source === "composio" ? entry.app as ComposioApp : null;
                                        const busy = working === (composioApp ? `app:${entry.id}` : entry.id);
                                        const sub = busy
                                            ? (composioApp?.auth === "none" ? "Adding…" : "Waiting for sign-in…")
                                            : composioApp ? `${entry.tools.toLocaleString()} tools${composioApp.auth === "key" ? " · API key" : ""}` : "Sign in";
                                        return (
                                            <button key={entry.key} type="button" onClick={() => openAppPage({ source: entry.source, id: entry.id })} title={entry.description || undefined} className={tile}>
                                                <Logo src={entry.logo} busy={busy} />
                                                <span className="min-w-0 flex-1">
                                                    <span className="block truncate text-sm">{entry.name}</span>
                                                    <span className="block truncate text-[11px] text-muted-foreground">{sub}</span>
                                                </span>
                                                <Badge tone="gray">Connect</Badge>
                                            </button>
                                        );
                                    })}
                                </div>
                            </section>
                        );
                    })}
                </>
            )}
        </div>
    );
}

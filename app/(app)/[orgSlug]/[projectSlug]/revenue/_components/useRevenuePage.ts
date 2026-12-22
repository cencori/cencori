"use client";

import { use, useState, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { useQueryClient, useQuery, useMutation } from "@tanstack/react-query";
import { toast } from "@/components/ui/toast";
import type { PlanBlockedAgent } from "@/lib/plan-blocked-agents";
import { useReducedMotion } from "motion/react";
import { useProjectId } from "./useProjectId";
import {
  type RatePlan,
  type EndUser,
  type Invoice,
  type Tab,
  type StatsEnvironment,
  type RatePlanForm,
  type PaymentAccount,
  type BillingConfig,
  type BillingStats,
  type EndUserStats,
  type Pagination,
  type DailyUsage,
  type GenerateInvoicesResult,
  type InvoiceAction,
  type InvoiceStatus,
  type PageProps,
} from "./types";
import {
  DEMO_RATE_PLANS,
  DEMO_USERS,
  DEMO_INVOICES,
  DEMO_BILLING_CONFIG,
  createDemoBillingStats,
  createDemoEndUserStats,
  createDemoDailyUsage,
  demoDate,
} from "./demo-data";
import { emptyForm, formToPayload, planToForm, validateTierRows } from "./plan-form";
import { slugify, formatChartDate } from "./format";

/** All state, queries and mutations for the page. They live here, above the tabs, so switching tabs keeps unsaved edits. */
export function useRevenuePage(params: PageProps["params"]) {
  const { orgSlug, projectSlug } = use(params);
  const searchParams = useSearchParams();
  const isDemo = searchParams.get("demo") === "1";
  const queryClient = useQueryClient();
  const { data: projectId, isLoading: projectLoading } = useProjectId(orgSlug, projectSlug);

  const [demoRatePlans, setDemoRatePlans] = useState<RatePlan[]>(DEMO_RATE_PLANS);
  const [demoUsers, setDemoUsers] = useState<EndUser[]>(DEMO_USERS);
  const [demoInvoices, setDemoInvoices] = useState<Invoice[]>(DEMO_INVOICES);

  const [tab, setTab] = useState<Tab>(searchParams.get("tab") === "plans" ? "rate_plans" : "configuration");

  // ── Configuration state ──
  const [enabled, setEnabled] = useState(false);
  const [markupPct, setMarkupPct] = useState("20");
  const [billingCycle, setBillingCycle] = useState<"daily" | "weekly" | "monthly">("monthly");
  const [ratePlan, setRatePlan] = useState("");
  const [configDirty, setConfigDirty] = useState(false);

  // ── Revenue state ──
  const [period, setPeriod] = useState<"7d" | "30d" | "90d">("30d");
  const [statsEnv, setStatsEnv] = useState<StatsEnvironment>("production");
  const reduceMotion = useReducedMotion();

  // ── Customers state ──
  const [euSearch, setEuSearch] = useState("");
  const [euSearchInput, setEuSearchInput] = useState("");
  const [euRatePlanFilter, setEuRatePlanFilter] = useState("all");
  const [euStatusFilter, setEuStatusFilter] = useState("all");
  const [euPage, setEuPage] = useState(1);
  const [expandedRow, setExpandedRow] = useState<string | null>(null);

  // ── Pricing plans state ──
  const [rpDialogOpen, setRpDialogOpen] = useState(false);
  const [rpEditingPlan, setRpEditingPlan] = useState<RatePlan | null>(null);
  const [rpForm, setRpForm] = useState<RatePlanForm>(emptyForm);
  const [rpNameManual, setRpNameManual] = useState(false);
  const [rpDeleteTarget, setRpDeleteTarget] = useState<RatePlan | null>(null);

  // ── Invoices state ──
  const [invoiceDialogOpen, setInvoiceDialogOpen] = useState(false);
  const [invoiceSend, setInvoiceSend] = useState(false);
  const [invoiceRange, setInvoiceRange] = useState<"last" | "custom">("last");
  const [invoiceStart, setInvoiceStart] = useState("");
  const [invoiceEnd, setInvoiceEnd] = useState("");
  const [voidTarget, setVoidTarget] = useState<Invoice | null>(null);

  // ── Payment account (Paystack / Flutterwave) state ──
  const [connectProvider, setConnectProvider] = useState<"paystack" | "flutterwave" | null>(null);
  const [connectSecret, setConnectSecret] = useState("");
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [demoPaymentAccount, setDemoPaymentAccount] = useState<PaymentAccount>({
    connected: true, provider: "paystack", mode: "test", currency: "NGN", connected_at: "2026-12-01T08:00:00.000Z",
  });

  // ─── Queries ───

  const { data: persistedConfig, isLoading: persistedConfigLoading } = useQuery<BillingConfig>({
    queryKey: ["endUserBillingConfig", projectId],
    queryFn: async () => {
      const res = await fetch(`/api/projects/${projectId}/end-user-billing`);
      if (!res.ok) throw new Error("Failed to fetch billing config");
      return res.json();
    },
    enabled: !!projectId && !isDemo,
    staleTime: 30 * 1000,
  });
  const config = isDemo ? DEMO_BILLING_CONFIG : persistedConfig;
  const configLoading = !isDemo && persistedConfigLoading;

  // Stripe Connect status
  const { data: persistedStripeConnect, isLoading: persistedStripeLoading } = useQuery<{
    connected: boolean;
    status?: "pending" | "active" | "restricted" | "disabled";
    charges_enabled?: boolean;
    payouts_enabled?: boolean;
    onboarding_completed?: boolean;
    stripe_account_id?: string;
  }>({
    queryKey: ["stripeConnect", orgSlug],
    queryFn: async () => {
      const res = await fetch(`/api/organizations/${orgSlug}/stripe-connect`);
      if (!res.ok) throw new Error("Failed to fetch Stripe status");
      return res.json();
    },
    enabled: tab === "configuration" && !isDemo,
    staleTime: 60 * 1000,
  });
  const stripeConnect = isDemo
    ? { connected: true, status: "active" as const, charges_enabled: true, payouts_enabled: true, onboarding_completed: true, stripe_account_id: "acct_demo" }
    : persistedStripeConnect;
  const stripeLoading = !isDemo && persistedStripeLoading;

  const { data: persistedPaymentAccount, isLoading: persistedPaymentAccountLoading } = useQuery<PaymentAccount>({
    queryKey: ["paymentAccount", projectId],
    queryFn: async () => {
      const res = await fetch(`/api/projects/${projectId}/end-user-billing/payment-account`);
      if (!res.ok) throw new Error("Failed to fetch payment account");
      return res.json();
    },
    enabled: !!projectId && tab === "configuration" && !isDemo,
    staleTime: 60 * 1000,
  });
  const paymentAccount = isDemo ? demoPaymentAccount : persistedPaymentAccount;
  const paymentAccountLoading = !isDemo && persistedPaymentAccountLoading;

  const { data: persistedRatePlansData } = useQuery({
    queryKey: ["rate-plans", projectId],
    queryFn: async () => {
      const res = await fetch(`/api/projects/${projectId}/rate-plans`);
      if (!res.ok) return [];
      return res.json();
    },
    enabled: !!projectId && !isDemo,
    staleTime: 60 * 1000,
  });

  const ratePlansData = isDemo ? demoRatePlans : persistedRatePlansData;
  const ratePlans: RatePlan[] = ratePlansData?.rate_plans ?? ratePlansData?.ratePlans ?? (Array.isArray(ratePlansData) ? ratePlansData : []);
  const ratePlansList: { id: string; name: string }[] = ratePlans;
  const blockedAgents: PlanBlockedAgent[] = isDemo ? [] : persistedRatePlansData?.blockedAgents ?? [];

  const { data: persistedStats, isLoading: persistedStatsLoading } = useQuery<BillingStats>({
    queryKey: ["endUserBillingStats", projectId, period, statsEnv],
    queryFn: async () => {
      const envParam = statsEnv === "test" ? "&environment=test" : "";
      const res = await fetch(`/api/projects/${projectId}/end-user-billing/stats?period=${period}${envParam}`);
      if (!res.ok) throw new Error("Failed to fetch billing stats");
      return res.json();
    },
    enabled: !!projectId && enabled && tab === "revenue" && !isDemo,
    staleTime: 30 * 1000,
  });
  const stats = isDemo ? createDemoBillingStats(period, statsEnv) : persistedStats;
  const statsLoading = !isDemo && persistedStatsLoading;

  const { data: persistedEuStats, isLoading: persistedEuStatsLoading } = useQuery<EndUserStats>({
    queryKey: ["endUserStats", projectId],
    queryFn: async () => {
      const res = await fetch(`/api/projects/${projectId}/end-user-billing/stats?period=30d`);
      if (!res.ok) throw new Error("Failed to fetch stats");
      return res.json();
    },
    enabled: !!projectId && !isDemo && (tab === "end_users" || (tab === "configuration" && enabled)),
  });
  const euStats = isDemo ? createDemoEndUserStats() : persistedEuStats;
  const euStatsLoading = !isDemo && persistedEuStatsLoading;

  const { data: persistedUsersData, isLoading: persistedUsersLoading } = useQuery({
    queryKey: ["endUsers", projectId, euSearch, euRatePlanFilter, euStatusFilter, euPage],
    queryFn: async () => {
      const p = new URLSearchParams({ page: String(euPage), per_page: "50" });
      if (euSearch) p.set("search", euSearch);
      if (euRatePlanFilter !== "all") p.set("rate_plan_id", euRatePlanFilter);
      if (euStatusFilter !== "all") p.set("status", euStatusFilter);
      const res = await fetch(`/api/projects/${projectId}/end-users?${p}`);
      if (!res.ok) throw new Error("Failed to fetch customers");
      return res.json() as Promise<{ users: EndUser[]; pagination: Pagination }>;
    },
    enabled: !!projectId && tab === "end_users" && !isDemo,
  });

  const normalizedSearch = euSearch.trim().toLowerCase();
  const filteredDemoUsers = demoUsers.filter((user) => {
    const matchesSearch = !normalizedSearch
      || user.external_id.toLowerCase().includes(normalizedSearch)
      || user.display_name?.toLowerCase().includes(normalizedSearch);
    const matchesPlan = euRatePlanFilter === "all" || user.rate_plan_id === euRatePlanFilter;
    const matchesStatus = euStatusFilter === "all" || user.status === euStatusFilter;
    return matchesSearch && matchesPlan && matchesStatus;
  });
  const usersData = isDemo ? {
    users: filteredDemoUsers,
    pagination: { page: 1, per_page: 50, total: filteredDemoUsers.length, total_pages: 1 },
  } : persistedUsersData;
  const usersLoading = !isDemo && persistedUsersLoading;

  const { data: persistedDailyUsage } = useQuery<DailyUsage[]>({
    queryKey: ["endUserDailyUsage", projectId, expandedRow],
    queryFn: async () => {
      const res = await fetch(`/api/projects/${projectId}/end-users/${expandedRow}/usage?period=7d`);
      if (!res.ok) throw new Error("Failed to fetch usage");
      return res.json();
    },
    enabled: !!projectId && !!expandedRow && tab === "end_users" && !isDemo,
  });
  const dailyUsage = isDemo && expandedRow ? createDemoDailyUsage(expandedRow) : persistedDailyUsage;

  // ─── Sync config to form ───

  useEffect(() => {
    if (config) {
      setEnabled(config.end_user_billing_enabled ?? false);
      setMarkupPct(String(config.customer_markup_percentage ?? 20));
      setBillingCycle(config.billing_cycle || "monthly");
      setRatePlan(config.default_rate_plan_id || "");
      setConfigDirty(false);
    }
  }, [config]);

  // ─── Mutations ───

  const stripeConnectMutation = useMutation({
    mutationFn: async () => {
      if (isDemo) return { stripe_account_id: "acct_demo", onboarding_url: "" };
      const returnUrl = `${window.location.origin}/${orgSlug}/${projectSlug}/revenue`;
      const res = await fetch(`/api/organizations/${orgSlug}/stripe-connect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ return_url: returnUrl, refresh_url: returnUrl }),
      });
      if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.error || "Failed to connect Stripe"); }
      return res.json() as Promise<{ stripe_account_id: string; onboarding_url: string }>;
    },
    onSuccess: (data) => {
      if (isDemo) {
        toast.success("Stripe is already connected");
        return;
      }
      window.location.href = data.onboarding_url;
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const saveMutation = useMutation({
    mutationFn: async (markup: number) => {
      if (isDemo) return DEMO_BILLING_CONFIG;
      const res = await fetch(`/api/projects/${projectId}/end-user-billing`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          end_user_billing_enabled: enabled,
          customer_markup_percentage: markup,
          billing_cycle: billingCycle,
          default_rate_plan_id: ratePlan || null,
        }),
      });
      if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.error || "Failed to save"); }
      return res.json();
    },
    onSuccess: () => {
      toast.success("Billing configuration saved");
      setConfigDirty(false);
      if (!isDemo) {
        queryClient.invalidateQueries({ queryKey: ["endUserBillingConfig", projectId] });
        // Turning billing on, or a new default plan, changes which agents can answer.
        queryClient.invalidateQueries({ queryKey: ["rate-plans", projectId] });
      }
    },
    onError: (err: Error) => toast.error(err.message),
  });

  function handleSaveConfig() {
    const trimmed = markupPct.trim();
    const markup = Number(trimmed);
    if (trimmed === "" || !Number.isFinite(markup) || markup < 0) {
      toast.error("Enter a default markup of 0% or more.");
      return;
    }
    saveMutation.mutate(markup);
  }

  const connectPaymentMutation = useMutation({
    mutationFn: async ({ provider, secret }: { provider: "paystack" | "flutterwave"; secret: string }): Promise<PaymentAccount> => {
      if (isDemo) {
        return {
          connected: true, provider, currency: "NGN", connected_at: new Date().toISOString(),
          mode: /test/i.test(secret) ? "test" : "live",
        };
      }
      const res = await fetch(`/api/projects/${projectId}/end-user-billing/payment-account`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, secret_key: secret }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.error) throw new Error(body.error || "Failed to connect");
      return body;
    },
    onSuccess: (account) => {
      if (isDemo) setDemoPaymentAccount(account);
      else queryClient.invalidateQueries({ queryKey: ["paymentAccount", projectId] });
      setConnectProvider(null);
      setConnectSecret("");
      toast.success(`${account.provider === "flutterwave" ? "Flutterwave" : "Paystack"} connected`);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const disconnectPaymentMutation = useMutation({
    mutationFn: async () => {
      if (isDemo) return { connected: false };
      const res = await fetch(`/api/projects/${projectId}/end-user-billing/payment-account`, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.error) throw new Error(body.error || "Failed to disconnect");
      return body as PaymentAccount;
    },
    onSuccess: () => {
      if (isDemo) setDemoPaymentAccount({ connected: false });
      else queryClient.invalidateQueries({ queryKey: ["paymentAccount", projectId] });
      setDisconnectOpen(false);
      toast.success("Disconnected");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const toggleStatusMutation = useMutation({
    mutationFn: async ({ userId, newStatus }: { userId: string; newStatus: "active" | "blocked" }) => {
      if (isDemo) return { userId, newStatus };
      const res = await fetch(`/api/projects/${projectId}/end-users/${userId}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });
      if (!res.ok) throw new Error("Failed to update status");
      const result = await res.json();
      return { userId, newStatus, result };
    },
    onSuccess: ({ userId, newStatus }) => {
      if (isDemo) {
        setDemoUsers((current) => current.map((user) => user.id === userId ? { ...user, status: newStatus } : user));
      } else {
        queryClient.invalidateQueries({ queryKey: ["endUsers", projectId] });
        queryClient.invalidateQueries({ queryKey: ["endUserStats", projectId] });
      }
      toast.success("User status updated");
    },
    onError: () => toast.error("Failed to update user status"),
  });

  const assignPlanMutation = useMutation({
    mutationFn: async ({ userId, ratePlanId }: { userId: string; ratePlanId: string | null }) => {
      if (isDemo) return { userId, ratePlanId };
      const res = await fetch(`/api/projects/${projectId}/end-users/${userId}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rate_plan_id: ratePlanId }),
      });
      if (!res.ok) throw new Error("Failed to assign plan");
      const result = await res.json();
      return { userId, ratePlanId, result };
    },
    onSuccess: ({ userId, ratePlanId }) => {
      if (isDemo) {
        const selectedPlan = demoRatePlans.find((plan) => plan.id === ratePlanId);
        setDemoUsers((current) => current.map((user) => user.id === userId ? {
          ...user,
          rate_plan_id: ratePlanId,
          rate_plan_name: selectedPlan?.name ?? null,
        } : user));
      } else {
        queryClient.invalidateQueries({ queryKey: ["endUsers", projectId] });
      }
      toast.success("Rate plan updated");
    },
    onError: () => toast.error("Failed to assign plan"),
  });

  const rpCreateMutation = useMutation({
    mutationFn: async (data: ReturnType<typeof formToPayload>) => {
      if (isDemo) return { id: `demo-plan-${Date.now()}`, ...data };
      const res = await fetch(`/api/projects/${projectId}/rate-plans`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) { const err = await res.json(); throw new Error(err.error || "Failed to create"); }
      return res.json();
    },
    onSuccess: (created) => {
      if (isDemo) {
        setDemoRatePlans((current) => [...current, {
          ...created,
          end_user_count: 0,
          created_at: new Date().toISOString(),
        } as RatePlan]);
      } else {
        queryClient.invalidateQueries({ queryKey: ["rate-plans", projectId] });
      }
      closeRpDialog();
      toast.success("Rate plan created");
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const rpUpdateMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: ReturnType<typeof formToPayload> }) => {
      if (isDemo) return { id, data, result: null };
      const res = await fetch(`/api/projects/${projectId}/rate-plans/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) { const err = await res.json(); throw new Error(err.error || "Failed to update"); }
      const result = await res.json();
      return { id, data, result };
    },
    onSuccess: ({ id, data }) => {
      if (isDemo) {
        setDemoRatePlans((current) => current.map((plan) => plan.id === id ? { ...plan, ...data } : plan));
      } else {
        queryClient.invalidateQueries({ queryKey: ["rate-plans", projectId] });
      }
      closeRpDialog();
      toast.success("Rate plan updated");
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const rpDeleteMutation = useMutation({
    mutationFn: async (id: string) => {
      if (isDemo) return { id };
      const res = await fetch(`/api/projects/${projectId}/rate-plans/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to delete");
      await res.json();
      return { id };
    },
    onSuccess: ({ id }) => {
      if (isDemo) {
        setDemoRatePlans((current) => current.filter((plan) => plan.id !== id));
        setDemoUsers((current) => current.map((user) => user.rate_plan_id === id ? { ...user, rate_plan_id: null, rate_plan_name: null } : user));
      } else {
        queryClient.invalidateQueries({ queryKey: ["rate-plans", projectId] });
      }
      setRpDeleteTarget(null);
      toast.success("Rate plan deleted");
    },
    onError: () => toast.error("Failed to delete plan"),
  });

  // ─── Pricing plan dialog helpers ───

  function closeRpDialog() {
    setRpDialogOpen(false);
    setRpEditingPlan(null);
    setRpForm(emptyForm);
    setRpNameManual(false);
  }

  function openRpCreate() {
    setRpEditingPlan(null);
    setRpForm(emptyForm);
    setRpNameManual(false);
    setRpDialogOpen(true);
  }

  function openRpEdit(plan: RatePlan) {
    setRpEditingPlan(plan);
    setRpForm(planToForm(plan));
    setRpNameManual(true);
    setRpDialogOpen(true);
  }

  function handleRpNameChange(name: string) {
    setRpForm(prev => ({ ...prev, name, slug: rpNameManual ? prev.slug : slugify(name) }));
  }

  function handleRpSubmit() {
    if (rpForm.pricing_model !== "flat") {
      const tierError = validateTierRows(rpForm.pricing_tiers);
      if (tierError) { toast.error(tierError); return; }
    }
    const payload = formToPayload(rpForm);
    if (rpEditingPlan) rpUpdateMutation.mutate({ id: rpEditingPlan.id, data: payload });
    else rpCreateMutation.mutate(payload);
  }

  // ─── Invoices ───

  const { data: persistedInvoicesData, isLoading: persistedInvoicesLoading } = useQuery<{
    invoices: Invoice[];
    pagination: Pagination;
  }>({
    queryKey: ["invoices", projectId],
    queryFn: async () => {
      const res = await fetch(`/api/projects/${projectId}/end-user-billing/invoices?per_page=50`);
      if (!res.ok) throw new Error("Failed to fetch invoices");
      return res.json();
    },
    enabled: !!projectId && enabled && tab === "revenue" && !isDemo,
    staleTime: 30 * 1000,
  });
  const invoicesData = isDemo ? {
    invoices: demoInvoices,
    pagination: { page: 1, per_page: 50, total: demoInvoices.length, total_pages: 1 },
  } : persistedInvoicesData;
  const invoicesLoading = !isDemo && persistedInvoicesLoading;

  const generateInvoicesMutation = useMutation({
    mutationFn: async (params: { period_start?: string; period_end?: string; send: boolean }): Promise<GenerateInvoicesResult> => {
      if (isDemo) {
        const end = params.period_end ?? demoDate(0).slice(0, 8) + "01";
        const startDate = new Date(`${end}T00:00:00Z`);
        startDate.setUTCMonth(startDate.getUTCMonth() - 1);
        const start = params.period_start ?? startDate.toISOString().slice(0, 10);
        const now = new Date().toISOString();
        const invoice: Invoice = {
          id: `demo-invoice-${Date.now()}`,
          end_user_id: "demo-user-4",
          end_user_external_id: "usr_papertrail",
          end_user_name: "Papertrail",
          end_user_email: "billing@papertrail.example",
          stripe_invoice_id: null,
          period_start: start,
          period_end: end,
          total_requests: 2_884,
          total_tokens: 48_664_000,
          subtotal_usd: 352.81,
          markup_usd: 239.91,
          total_usd: 592.72,
          currency: "USD",
          total: 592.72,
          payment_provider: params.send ? "stripe" : null,
          payment_url: params.send ? "https://invoice.stripe.com/i/demo_papertrail" : null,
          fee_charged_usd: null,
          voided_at: null,
          status: params.send ? "sent" : "draft",
          sent_at: params.send ? now : null,
          paid_at: null,
          created_at: now,
        };
        return { period: { start, end }, generated: 1, skipped: 0, errors: 0, invoices: [invoice] };
      }
      const res = await fetch(`/api/projects/${projectId}/end-user-billing/invoices`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      });
      const body = await res.json().catch(() => ({ error: "Failed to generate invoices" }));
      if (!res.ok || body.error) throw new Error(body.error || "Failed to generate invoices");
      return body;
    },
    onSuccess: (data) => {
      if (isDemo) {
        setDemoInvoices((current) => [...data.invoices, ...current]);
      } else {
        queryClient.invalidateQueries({ queryKey: ["invoices", projectId] });
      }
      const extras = [
        data.skipped > 0 ? `${data.skipped} skipped` : "",
        data.errors > 0 ? `${data.errors} failed` : "",
      ].filter(Boolean).join(", ");
      const message = `${data.generated} ${data.generated === 1 ? "invoice" : "invoices"} for ${data.period.start} to ${data.period.end}${extras ? ` (${extras})` : ""}`;
      if (data.errors > 0) toast.error(message);
      else toast.success(message);
      setInvoiceDialogOpen(false);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  function handleGenerateInvoices() {
    if (invoiceRange === "custom") {
      if (!invoiceStart || !invoiceEnd) {
        toast.error("Pick a start date and an end date.");
        return;
      }
      if (invoiceEnd <= invoiceStart) {
        toast.error("The end date must be after the start date.");
        return;
      }
      generateInvoicesMutation.mutate({ period_start: invoiceStart, period_end: invoiceEnd, send: invoiceSend });
      return;
    }
    generateInvoicesMutation.mutate({ send: invoiceSend });
  }

  const invoiceActionMutation = useMutation({
    mutationFn: async ({ invoice, action }: { invoice: Invoice; action: InvoiceAction }): Promise<{ ok?: boolean; status?: InvoiceStatus; payment_url?: string; message?: string }> => {
      if (isDemo) {
        const now = new Date().toISOString();
        const status: InvoiceStatus = action === "send" ? "sent" : action === "void" ? "void" : action === "mark_paid" ? "paid" : invoice.status;
        setDemoInvoices((current) => current.map((row) => row.id === invoice.id ? {
          ...row,
          status,
          sent_at: action === "send" ? now : row.sent_at,
          paid_at: action === "mark_paid" ? now : row.paid_at,
          voided_at: action === "void" ? now : row.voided_at,
          payment_provider: action === "send" ? (row.currency === "NGN" ? "paystack" : "stripe") : row.payment_provider,
          payment_url: action === "send" ? `https://pay.example/demo/${row.id}` : row.payment_url,
        } : row));
        return { ok: true, status, message: action === "check" ? "Not paid yet" : undefined };
      }
      const res = await fetch(`/api/projects/${projectId}/end-user-billing/invoices/${invoice.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.error) throw new Error(body.error || "Invoice action failed");
      return body;
    },
    onSuccess: (result, { action }) => {
      if (!isDemo) queryClient.invalidateQueries({ queryKey: ["invoices", projectId] });
      const fallback = action === "send" ? "Invoice sent"
        : action === "void" ? "Invoice voided"
        : action === "mark_paid" ? "Invoice marked paid"
        : result.status === "paid" ? "Paid" : "Not paid yet";
      toast.success(result.message || fallback);
      setVoidTarget(null);
    },
    onError: (err: Error) => {
      if (!isDemo) queryClient.invalidateQueries({ queryKey: ["invoices", projectId] });
      toast.error(err.message);
    },
  });

  async function copyPaymentLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Payment link copied");
    } catch {
      toast.error("Couldn't copy the link");
    }
  }

  // ─── Customer helpers ───

  const users = usersData?.users || [];
  const pagination = usersData?.pagination;
  const euIsLoading = projectLoading || usersLoading;
  const monetizationChartData = euStats?.daily_breakdown ?? [];
  const revenueChartData = (stats?.daily_breakdown ?? []).map((entry) => {
    const margin = entry.revenue - entry.cost;
    return {
      ...entry,
      margin,
      margin_rate: entry.revenue > 0 ? (margin / entry.revenue) * 100 : 0,
    };
  });
  const ngnRevenue = stats?.revenue_by_currency?.NGN ?? null;
  const hasRevenueChartData = revenueChartData.some((entry) => entry.revenue > 0 || entry.cost > 0);
  // Chart cards share the overview's card component; it labels the x-axis
  // from a pre-formatted `date`.
  const activityCardData = monetizationChartData.map((entry) => ({ ...entry, date: formatChartDate(entry.date) }));
  const revenueCardData = revenueChartData.map((entry) => ({ ...entry, date: formatChartDate(entry.date) }));

  const handleEuSearch = () => { setEuSearch(euSearchInput); setEuPage(1); };

  const rpIsSaving = rpCreateMutation.isPending || rpUpdateMutation.isPending;

  return {
    isDemo,
    projectId,
    projectLoading,
    tab,
    setTab,
    enabled,
    setEnabled,
    markupPct,
    setMarkupPct,
    billingCycle,
    setBillingCycle,
    ratePlan,
    setRatePlan,
    configDirty,
    setConfigDirty,
    period,
    setPeriod,
    statsEnv,
    setStatsEnv,
    reduceMotion,
    euSearch,
    euSearchInput,
    setEuSearchInput,
    euRatePlanFilter,
    setEuRatePlanFilter,
    euStatusFilter,
    setEuStatusFilter,
    euPage,
    setEuPage,
    expandedRow,
    setExpandedRow,
    rpDialogOpen,
    setRpDialogOpen,
    rpEditingPlan,
    rpForm,
    setRpForm,
    setRpNameManual,
    rpDeleteTarget,
    setRpDeleteTarget,
    invoiceDialogOpen,
    setInvoiceDialogOpen,
    invoiceSend,
    setInvoiceSend,
    invoiceRange,
    setInvoiceRange,
    invoiceStart,
    setInvoiceStart,
    invoiceEnd,
    setInvoiceEnd,
    voidTarget,
    setVoidTarget,
    connectProvider,
    setConnectProvider,
    connectSecret,
    setConnectSecret,
    disconnectOpen,
    setDisconnectOpen,
    config,
    configLoading,
    stripeConnect,
    stripeLoading,
    paymentAccount,
    paymentAccountLoading,
    ratePlans,
    blockedAgents,
    ratePlansList,
    stats,
    statsLoading,
    euStats,
    euStatsLoading,
    dailyUsage,
    stripeConnectMutation,
    saveMutation,
    handleSaveConfig,
    connectPaymentMutation,
    disconnectPaymentMutation,
    toggleStatusMutation,
    assignPlanMutation,
    rpDeleteMutation,
    closeRpDialog,
    openRpCreate,
    openRpEdit,
    handleRpNameChange,
    handleRpSubmit,
    invoicesData,
    invoicesLoading,
    generateInvoicesMutation,
    handleGenerateInvoices,
    invoiceActionMutation,
    copyPaymentLink,
    users,
    pagination,
    euIsLoading,
    ngnRevenue,
    hasRevenueChartData,
    activityCardData,
    revenueCardData,
    handleEuSearch,
    rpIsSaving,
  };
}

export type RevenuePageState = ReturnType<typeof useRevenuePage>;

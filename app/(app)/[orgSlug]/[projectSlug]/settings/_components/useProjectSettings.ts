"use client";

import { use, useState, useEffect } from "react";
import React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient, useQuery, useMutation } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { toast } from "@/components/ui/toast";
import { useOrganizationProject } from "@/lib/contexts/OrganizationProjectContext";
import { useDisplayCurrency } from "@/hooks/useDisplayCurrency";
import { cn } from "@/lib/utils";
import { normalizeWebhookResponse } from "@/lib/webhook-response";
import { onSettingsTab } from "@/lib/navigation-intent";
import { useUnsavedChanges } from "@/lib/console/unsaved-changes";
import {
  type ProjectSettingsTab,
  type ProjectData,
  type WebhookData,
  type ProviderHealth,
  type ApiKeyData,
  type ProviderSettingsData,
  type RateLimitsData,
  type BudgetSettingsData,
  type NetworkPolicyData,
  type PageProps,
} from "./types";
import { isProjectSettingsTab, GATEWAY_ENDPOINT } from "./constants";
import { useProjectDetails } from "./useProjectDetails";

/** All state, queries and mutations for the page. They live here, above the tabs, so switching tabs keeps unsaved edits. */
export function useProjectSettings(params: PageProps["params"]) {
  const { orgSlug, projectSlug } = use(params);
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { organizations, projects, updateProject: updateProjectContext } = useOrganizationProject();
  const requestedTab = searchParams.get('tab');
  // Tab switches from the sidebar subnav arrive as an event while already
  // on this page — instant local swap, no navigation, no remount. Real
  // navigations (deep links, refresh, back/forward) flow through the URL
  // and reset the override.
  const [tabOverride, setTabOverride] = useState<ProjectSettingsTab | null>(null);
  useEffect(() => {
    setTabOverride(null);
  }, [requestedTab]);
  useEffect(() => {
    return onSettingsTab(({ tab }) => {
      if (!isProjectSettingsTab(tab)) return;
      setTabOverride(tab);
      try {
        const params = new URLSearchParams(window.location.search);
        params.set("tab", tab);
        window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
      } catch {
        // URL sync is cosmetic; the tab already switched.
      }
    });
  }, []);
  const activeSettingsTab: ProjectSettingsTab = tabOverride
    ?? (isProjectSettingsTab(requestedTab) ? requestedTab : 'general');

  // Local form state
  const [projectName, setProjectName] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [deleteConfirmName, setDeleteConfirmName] = useState("");
  const [copiedSlug, setCopiedSlug] = useState(false);

  // Webhook dialog state
  const [showWebhookDialog, setShowWebhookDialog] = useState(false);
  const [webhookName, setWebhookName] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookEvents, setWebhookEvents] = useState<string[]>(['request.completed']);

  // API Keys state
  const [showCreateKeyDialog, setShowCreateKeyDialog] = useState(false);
  const [createKeyType, setCreateKeyType] = useState<'secret' | 'publishable'>('secret');
  const [revokeTarget, setRevokeTarget] = useState<{ id: string; name: string; prefix: string } | null>(null);
  const [revoking, setRevoking] = useState(false);

  // Provider Settings state
  const [defaultProvider, setDefaultProvider] = useState('groq');
  const [defaultModel, setDefaultModel] = useState('groq/compound-mini');
  const [requestsPerMinute, setRequestsPerMinute] = useState('60');
  const [tokensPerDay, setTokensPerDay] = useState('1000000');
  const [concurrentRequests, setConcurrentRequests] = useState('10');
  const [enableFallback, setEnableFallback] = useState(true);
  const [fallbackProvider, setFallbackProvider] = useState('anthropic');
  const [fallbackModel, setFallbackModel] = useState('');
  const [maxRetriesBeforeFallback, setMaxRetriesBeforeFallback] = useState('3');
  const [circuitBreakerEnabled, setCircuitBreakerEnabled] = useState(true);
  const [circuitBreakerFailureThreshold, setCircuitBreakerFailureThreshold] = useState('5');
  const [circuitBreakerTimeoutSeconds, setCircuitBreakerTimeoutSeconds] = useState('60');
  const [isSavingProviders, setIsSavingProviders] = useState(false);
  const [providerSettingsDirty, setProviderSettingsDirty] = useState(false);
  useUnsavedChanges(providerSettingsDirty);

  // Budget Settings state
  const [monthlyBudget, setMonthlyBudget] = useState('');
  const [spendCap, setSpendCap] = useState('');
  const [enforceSpendCap, setEnforceSpendCap] = useState(false);
  const [budgetAlertsEnabled, setBudgetAlertsEnabled] = useState(true);
  const [isSavingBudget, setIsSavingBudget] = useState(false);

  // Network policy state
  const [networkAccessMode, setNetworkAccessMode] = useState<'public' | 'restricted'>('public');
  const [allowedCidrsText, setAllowedCidrsText] = useState('');
  const [networkPolicyDirty, setNetworkPolicyDirty] = useState(false);
  const [isSavingNetworkPolicy, setIsSavingNetworkPolicy] = useState(false);
  const [copiedEndpoint, setCopiedEndpoint] = useState(false);

  // Integrations state
  const [showSuggestModal, setShowSuggestModal] = useState(false);
  const [suggestion, setSuggestion] = useState('');
  const [isSubmittingSuggestion, setIsSubmittingSuggestion] = useState(false);

  const cachedProject = React.useMemo<ProjectData | undefined>(() => {
    const organization = organizations.find((item) => item.slug === orgSlug);
    if (!organization) return undefined;
    const project = projects.find((item) => (
      item.slug === projectSlug && item.organization_id === organization.id
    ));
    if (!project) return undefined;
    return {
      id: project.id,
      name: project.name,
      slug: project.slug,
      organization_id: project.organization_id,
    };
  }, [organizations, projects, orgSlug, projectSlug]);

  // Fetch project with caching - INSTANT ON REVISIT!
  const { data: project, isLoading: projectLoading, error } = useProjectDetails(orgSlug, projectSlug, cachedProject);

  // Sync form state when project loads
  React.useEffect(() => {
    if (project) {
      setProjectName(project.name);
    }
  }, [project]);

  // Fetch webhooks with caching
  const { data: webhooksData } = useQuery<unknown, Error, WebhookData[]>({
    queryKey: ["webhooks", project?.id],
    queryFn: async () => {
      const response = await fetch(`/api/projects/${project!.id}/webhooks`);
      if (!response.ok) throw new Error("Failed to fetch webhooks");
      return response.json();
    },
    select: normalizeWebhookResponse<WebhookData>,
    enabled: !!project?.id,
    staleTime: 5 * 60 * 1000,
  });
  const webhooks: WebhookData[] = webhooksData ?? [];

  // Fetch provider health with caching
  const { data: providers = [], isLoading: providersLoading, refetch: refetchProviders } = useQuery<ProviderHealth[]>({
    queryKey: ["providerHealth"],
    queryFn: async () => {
      const response = await fetch('/api/providers/health');
      if (!response.ok) throw new Error("Failed to fetch providers");
      const data = await response.json();
      return data.providers || [];
    },
    staleTime: 60 * 1000,
  });

  // Fetch API keys with caching
  const { data: apiKeysData, refetch: refetchApiKeys } = useQuery<unknown, Error, ApiKeyData[]>({
    queryKey: ["apiKeys", project?.id],
    queryFn: async () => {
      const response = await fetch(`/api/projects/${project!.id}/api-keys`);
      if (!response.ok) throw new Error("Failed to fetch API keys");
      return response.json();
    },
    select: (payload): ApiKeyData[] => {
      if (Array.isArray(payload)) return payload as ApiKeyData[];
      if (payload && typeof payload === "object" && "apiKeys" in payload) {
        const keys = (payload as { apiKeys?: unknown }).apiKeys;
        return Array.isArray(keys) ? (keys as ApiKeyData[]) : [];
      }
      return [];
    },
    enabled: !!project?.id,
    staleTime: 30 * 1000,
  });
  const apiKeys: ApiKeyData[] = apiKeysData ?? [];

  const { data: providerSettings } = useQuery<{ settings: ProviderSettingsData }>({
    queryKey: ["providerSettings", project?.id],
    queryFn: async () => {
      const response = await fetch(`/api/projects/${project!.id}/settings`);
      if (!response.ok) throw new Error("Failed to fetch settings");
      return response.json();
    },
    enabled: !!project?.id,
    staleTime: 60 * 1000,
  });

  // Sync provider settings to state when loaded
  React.useEffect(() => {
    if (providerSettings?.settings) {
      const s = providerSettings.settings;
      setDefaultProvider(s.default_provider || 'groq');
      setDefaultModel(s.default_model || 'groq/compound-mini');
      setRequestsPerMinute(String(s.requests_per_minute || 60));
      setTokensPerDay(String(s.tokens_per_day || 1000000));
      setConcurrentRequests(String(s.concurrent_requests || 10));
      setEnableFallback(s.enable_fallback ?? true);
      setFallbackProvider(s.fallback_provider || 'anthropic');
      setFallbackModel(s.fallback_model || '');
      setMaxRetriesBeforeFallback(String(s.max_retries_before_fallback || 3));
      setCircuitBreakerEnabled(s.circuit_breaker_enabled ?? true);
      setCircuitBreakerFailureThreshold(String(s.circuit_breaker_failure_threshold || 5));
      setCircuitBreakerTimeoutSeconds(String(s.circuit_breaker_timeout_seconds || 60));
      setProviderSettingsDirty(false);
    }
  }, [providerSettings]);

  // Computed: split keys by type
  const secretKeys = apiKeys.filter((k: ApiKeyData) => !k.key_type || k.key_type === 'secret');
  const publishableKeys = apiKeys.filter((k: ApiKeyData) => k.key_type === 'publishable');

  // Format relative date helper
  const formatRelativeDate = (dateString: string) => {
    const date = new Date(dateString);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    if (diffDays === 0) return 'today';
    if (diffDays === 1) return 'yesterday';
    if (diffDays < 7) return `${diffDays} days ago`;
    return date.toLocaleDateString();
  };

  // Copy API key handler
  const handleCopyKey = async (keyPrefix: string) => {
    await navigator.clipboard.writeText(keyPrefix);
    toast.success("Key prefix copied to clipboard");
  };

  // Revoke API key handler
  const confirmRevokeKey = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      const response = await fetch(`/api/projects/${project!.id}/api-keys/${revokeTarget.id}`, {
        method: "PATCH",
      });
      if (!response.ok) throw new Error("Failed to revoke key");
      toast.success("API key revoked");
      refetchApiKeys();
    } catch {
      toast.error("Failed to revoke API key");
    } finally {
      setRevoking(false);
      setRevokeTarget(null);
    }
  };

  // Fetch service versions with caching
  const { data: versions } = useQuery<{ sdk: string; api: string; proxy: string }>({
    queryKey: ["serviceVersions"],
    queryFn: async () => {
      const response = await fetch('/api/versions');
      if (!response.ok) throw new Error("Failed to fetch versions");
      return response.json();
    },
    staleTime: 5 * 60 * 1000, // versions change rarely
  });

  // Fetch rate limits with caching
  const { data: rateLimits } = useQuery<RateLimitsData>({
    queryKey: ["rateLimits", project?.id],
    queryFn: async () => {
      const response = await fetch(`/api/projects/${project!.id}/rate-limits`);
      if (!response.ok) throw new Error("Failed to fetch rate limits");
      return response.json();
    },
    enabled: !!project?.id,
    staleTime: 30 * 1000,
  });

  const { data: budgetSettings, refetch: refetchBudget } = useQuery<BudgetSettingsData>({
    queryKey: ["budgetSettings", project?.id],
    queryFn: async () => {
      const response = await fetch(`/api/projects/${project!.id}/budget`);
      if (!response.ok) throw new Error("Failed to fetch budget settings");
      return response.json();
    },
    enabled: !!project?.id,
    staleTime: 30 * 1000,
  });

  // Budgets are stored in dollars. In naira mode the inputs take naira at
  // the naira credit rate and are converted back to dollars on save.
  const { currency: displayCurrency, rate: nairaRate, formatMoney } = useDisplayCurrency();
  const budgetInNaira = displayCurrency === 'NGN';
  const budgetSymbol = budgetInNaira ? '₦' : '$';
  const toBudgetInput = (usd: number | null | undefined) => {
    if (usd == null) return '';
    return budgetInNaira ? String(Math.round(usd * nairaRate)) : usd.toString();
  };
  const fromBudgetInput = (value: string) => {
    if (!value) return null;
    const amount = parseFloat(value);
    if (!Number.isFinite(amount)) return null;
    return budgetInNaira ? Math.round((amount / nairaRate) * 100) / 100 : amount;
  };

  // Sync budget settings to state
  React.useEffect(() => {
    if (budgetSettings) {
      setMonthlyBudget(toBudgetInput(budgetSettings.monthly_budget));
      setSpendCap(toBudgetInput(budgetSettings.spend_cap));
      setEnforceSpendCap(budgetSettings.enforce_spend_cap || false);
      setBudgetAlertsEnabled(budgetSettings.budget_alerts_enabled ?? true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [budgetSettings, budgetInNaira]);

  const { data: networkPolicy, isLoading: networkPolicyLoading } = useQuery<NetworkPolicyData>({
    queryKey: ["networkPolicy", project?.id],
    queryFn: async () => {
      const response = await fetch(`/api/projects/${project!.id}/networking`);
      if (!response.ok) throw new Error("Failed to fetch network policy");
      return response.json();
    },
    enabled: !!project?.id,
    staleTime: 30 * 1000,
  });

  React.useEffect(() => {
    if (!networkPolicy) return;
    setNetworkAccessMode(networkPolicy.access_mode);
    setAllowedCidrsText(networkPolicy.allowed_cidrs.join('\n'));
    setNetworkPolicyDirty(false);
  }, [networkPolicy]);

  // Create webhook mutation
  const createWebhookMutation = useMutation({
    mutationFn: async (data: { name: string; url: string; events: string[] }) => {
      const response = await fetch(`/api/projects/${project!.id}/webhooks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Failed to create webhook');
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["webhooks", project?.id] });
      setShowWebhookDialog(false);
      setWebhookName('');
      setWebhookUrl('');
      setWebhookEvents(['request.completed']);
      toast.success('Webhook created!');
    },
    onError: (error: Error) => toast.error(error.message),
  });

  // Delete webhook mutation
  const deleteWebhookMutation = useMutation({
    mutationFn: async (webhookId: string) => {
      const response = await fetch(`/api/projects/${project!.id}/webhooks/${webhookId}`, {
        method: 'DELETE',
      });
      if (!response.ok) throw new Error('Failed to delete webhook');
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["webhooks", project?.id] });
      toast.success('Webhook deleted!');
    },
    onError: () => toast.error('Failed to delete webhook'),
  });

  const toggleWebhookEvent = (event: string) => {
    setWebhookEvents(prev =>
      prev.includes(event)
        ? prev.filter(e => e !== event)
        : [...prev, event]
    );
  };

  const handleCopy = () => {
    if (project?.slug) {
      navigator.clipboard.writeText(project.slug);
      setCopiedSlug(true);
      setTimeout(() => setCopiedSlug(false), 2000);
      toast.success("Copied!");
    }
  };

  const handleSave = async () => {
    if (!project) return;
    const nextName = projectName.trim();
    if (!nextName) return;

    setIsSaving(true);
    try {
      const { error: updateError } = await supabase
        .from("projects")
        .update({ name: nextName })
        .eq("id", project.id);

      if (updateError) {
        toast.error("Could not update project name.");
      } else {
        setProjectName(nextName);
        await queryClient.invalidateQueries({ queryKey: ["projectDetails", orgSlug, projectSlug] });
        toast.success("Project name updated.");
        updateProjectContext(project.id, { name: nextName });
      }
    } catch {
      toast.error("Could not update project name.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveNetworkPolicy = async () => {
    if (!project) return;

    const allowedCidrs = allowedCidrsText
      .split(/[\n,]/)
      .map((value) => value.trim())
      .filter(Boolean);

    if (networkAccessMode === 'restricted' && allowedCidrs.length === 0) {
      toast.error('Add at least one source range before restricting access.');
      return;
    }

    setIsSavingNetworkPolicy(true);
    try {
      const response = await fetch(`/api/projects/${project.id}/networking`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          access_mode: networkAccessMode,
          allowed_cidrs: allowedCidrs,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Failed to update network policy');

      setAllowedCidrsText(result.allowed_cidrs.join('\n'));
      setNetworkPolicyDirty(false);
      queryClient.setQueryData(["networkPolicy", project.id], result);
      toast.success('Ingress policy updated.');
    } catch (saveError) {
      toast.error(saveError instanceof Error ? saveError.message : 'Failed to update network policy');
    } finally {
      setIsSavingNetworkPolicy(false);
    }
  };

  const handleCopyEndpoint = async () => {
    await navigator.clipboard.writeText(GATEWAY_ENDPOINT);
    setCopiedEndpoint(true);
    setTimeout(() => setCopiedEndpoint(false), 2000);
    toast.success('API endpoint copied.');
  };

  const handleDeleteProject = async () => {
    if (!project || deleteConfirmName !== project.name) {
      toast.error("Name doesn't match.");
      return;
    }

    try {
      const { error: deleteError } = await supabase
        .from("projects")
        .delete()
        .eq("id", project.id);

      if (deleteError) {
        toast.error("Failed to delete.");
      } else {
        toast.success("Project deleted!");
        router.push(`/${orgSlug}/~/projects`);
      }
    } catch {
      toast.error("An error occurred.");
    } finally {
      setShowDeleteDialog(false);
      setDeleteConfirmName("");
    }
  };

  const hasNameChanges = Boolean(project && projectName.trim() && projectName.trim() !== project.name);

  const settingsTabClass = cn(
    "mt-0 space-y-0",
    "[&>section]:grid [&>section]:gap-4 [&>section]:border-t [&>section]:border-border/35 [&>section]:py-7",
    "lg:[&>section]:grid-cols-[200px_minmax(0,1fr)] lg:[&>section]:gap-9 lg:[&>section]:items-start",
    "[&>section:first-of-type]:border-t-0"
  );

  // Identity (project details) resolves from cache instantly on warm
  // sessions and refetches in the background. The static shell below
  // renders on the first paint regardless — only the data regions wait.
  const identityLoading = projectLoading;

  return {
    orgSlug,
    projectSlug,
    queryClient,
    activeSettingsTab,
    projectName,
    setProjectName,
    isSaving,
    showDeleteDialog,
    setShowDeleteDialog,
    deleteConfirmName,
    setDeleteConfirmName,
    copiedSlug,
    showWebhookDialog,
    setShowWebhookDialog,
    webhookName,
    setWebhookName,
    webhookUrl,
    setWebhookUrl,
    webhookEvents,
    showCreateKeyDialog,
    setShowCreateKeyDialog,
    createKeyType,
    setCreateKeyType,
    revokeTarget,
    setRevokeTarget,
    revoking,
    defaultProvider,
    setDefaultProvider,
    defaultModel,
    setDefaultModel,
    requestsPerMinute,
    setRequestsPerMinute,
    tokensPerDay,
    setTokensPerDay,
    concurrentRequests,
    setConcurrentRequests,
    enableFallback,
    setEnableFallback,
    fallbackProvider,
    setFallbackProvider,
    fallbackModel,
    setFallbackModel,
    maxRetriesBeforeFallback,
    setMaxRetriesBeforeFallback,
    circuitBreakerEnabled,
    setCircuitBreakerEnabled,
    circuitBreakerFailureThreshold,
    setCircuitBreakerFailureThreshold,
    circuitBreakerTimeoutSeconds,
    setCircuitBreakerTimeoutSeconds,
    isSavingProviders,
    setIsSavingProviders,
    providerSettingsDirty,
    setProviderSettingsDirty,
    monthlyBudget,
    setMonthlyBudget,
    spendCap,
    setSpendCap,
    enforceSpendCap,
    setEnforceSpendCap,
    budgetAlertsEnabled,
    setBudgetAlertsEnabled,
    isSavingBudget,
    setIsSavingBudget,
    networkAccessMode,
    setNetworkAccessMode,
    allowedCidrsText,
    setAllowedCidrsText,
    networkPolicyDirty,
    setNetworkPolicyDirty,
    isSavingNetworkPolicy,
    copiedEndpoint,
    showSuggestModal,
    setShowSuggestModal,
    suggestion,
    setSuggestion,
    isSubmittingSuggestion,
    setIsSubmittingSuggestion,
    project,
    error,
    webhooks,
    providers,
    providersLoading,
    refetchProviders,
    refetchApiKeys,
    providerSettings,
    secretKeys,
    publishableKeys,
    formatRelativeDate,
    handleCopyKey,
    confirmRevokeKey,
    versions,
    rateLimits,
    budgetSettings,
    refetchBudget,
    nairaRate,
    formatMoney,
    budgetInNaira,
    budgetSymbol,
    fromBudgetInput,
    networkPolicyLoading,
    createWebhookMutation,
    deleteWebhookMutation,
    toggleWebhookEvent,
    handleCopy,
    handleSave,
    handleSaveNetworkPolicy,
    handleCopyEndpoint,
    handleDeleteProject,
    hasNameChanges,
    settingsTabClass,
    identityLoading,
  };
}

export type ProjectSettingsState = ReturnType<typeof useProjectSettings>;

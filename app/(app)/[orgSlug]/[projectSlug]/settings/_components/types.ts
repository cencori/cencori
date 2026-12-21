import { PROJECT_SETTINGS_TABS } from "./constants";

export interface ProjectData {
  id: string;
  name: string;
  slug: string;
  organization_id: string;
  region?: string;
  request_timeout_seconds?: number;
  max_retries?: number;
  fallback_provider?: string | null;
}

export interface WebhookData {
  id: string;
  name: string;
  url: string;
  events: string[];
  is_active: boolean;
  created_at: string;
  last_triggered_at?: string;
  failure_count: number;
}

export interface ProviderHealth {
  name: string;
  status: 'healthy' | 'degraded' | 'down';
  latency: number | null;
  error?: string;
  circuit?: {
    state: 'closed' | 'open' | 'half-open';
    failures: number;
  };
}

export interface RateLimitsData {
  tier: string;
  customLimits?: boolean;
  usage: {
    requestsPerMinute: { used: number; limit: number; percentage: number };
    tokensPerDay: { used: number; limit: number; percentage: number };
    concurrentRequests: { used: number; limit: number; percentage: number };
  };
}

export interface NetworkPolicyData {
  access_mode: 'public' | 'restricted';
  allowed_cidrs: string[];
  updated_at?: string;
}

export interface PageProps {
  params: Promise<{ orgSlug: string; projectSlug: string }>;
}

export type ProjectSettingsTab = (typeof PROJECT_SETTINGS_TABS)[number];

// API Key interface
export interface ApiKeyData {
  id: string;
  name: string;
  key_prefix: string;
  key_type?: 'secret' | 'publishable';
  allowed_domains?: string[] | null;
  created_at: string;
}

// Fetch provider settings
export interface ProviderSettingsData {
  default_provider: string;
  default_model: string;
  requests_per_minute: number;
  tokens_per_day: number;
  concurrent_requests: number;
  enable_fallback: boolean;
  fallback_provider: string;
  max_retries_before_fallback: number;
  circuit_breaker_enabled: boolean;
  circuit_breaker_failure_threshold: number;
  circuit_breaker_timeout_seconds: number;
  fallback_model: string | null;
}

// Fetch budget settings
export interface BudgetSettingsData {
  monthly_budget: number | null;
  spend_cap: number | null;
  enforce_spend_cap: boolean;
  budget_alerts_enabled: boolean;
  current_spend: number;
  percent_used: number | null;
  is_cap_reached: boolean;
}

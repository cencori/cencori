/**
 * Charging a project's own customers (end users) for what they use.
 *
 * Two calls, made wherever usage happens:
 *   - checkEndUserQuota before the work: is this customer allowed (blocked,
 *     over a limit, a model their plan doesn't include)?
 *   - meterEndUser after it: one billable event, priced and recorded by
 *     record_end_user_usage (database/brimble/9400_end_user_billing_v2.sql).
 *
 * Pricing lives in that one database function: the customer's plan, else the
 * project's default plan, else the project's default markup; flat or
 * tiered/volume; in the plan's currency. Events are keyed by `ref` (the
 * request id), so a retry is never billed twice. Recording goes through the
 * Redis queue (lib/queue.ts) so it never slows a response.
 */

import "server-only";

import { createAdminClient } from "@/lib/supabaseAdmin";
import { CREDIT_NGN_PER_USD } from "@/lib/billing/credit-pricing";
import { planAllowsModel } from "@/lib/gateway/model-id";

// ──────────────────────────────────────────────
// Currencies
// ──────────────────────────────────────────────

/** The currencies a rate plan can charge in. */
export const END_USER_CURRENCIES = ["USD", "NGN"] as const;
export type EndUserCurrency = (typeof END_USER_CURRENCIES)[number];

/**
 * Units of each non-dollar currency per dollar of cost. Naira is Cencori's own
 * rate, the one a project pays its Cencori bill at, so a naira plan's markup
 * is a markup on what the project actually pays.
 */
export const END_USER_FX: Record<Exclude<EndUserCurrency, "USD">, number> = {
  NGN: CREDIT_NGN_PER_USD,
};

export function isEndUserCurrency(value: unknown): value is EndUserCurrency {
  return typeof value === "string" && (END_USER_CURRENCIES as readonly string[]).includes(value.toUpperCase());
}

// ──────────────────────────────────────────────
// Quota check
// ──────────────────────────────────────────────

export interface QuotaCheckResult {
  allowed: boolean;
  reason?: string;
  isNewUser: boolean;
  endUserId?: string;
  ratePlan?: string;
  overageAction?: "block" | "alert_only";
  allowedModels: string[] | null;
  currency: EndUserCurrency;
  retryAfterSeconds: number | null;
  /** Set when an alert_only plan let a request over a limit: the period the alert is for. */
  alertPeriodStart?: string;
  dailyTokensUsed: number;
  dailyTokensLimit: number | null;
  monthlyTokensUsed: number;
  monthlyTokensLimit: number | null;
  dailyRequestsUsed: number;
  dailyRequestsLimit: number | null;
  monthlyRequestsUsed: number;
  monthlyRequestsLimit: number | null;
  requestsPerMinuteUsed: number;
  requestsPerMinuteLimit: number | null;
  dailySpend: number;
  dailySpendLimit: number | null;
  monthlySpend: number;
  monthlySpendLimit: number | null;
}

const num = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : num(value));

/** Turn check_end_user_quota's answer into a result. Exported for tests. */
export function parseQuotaResult(data: Record<string, unknown>, model?: string): QuotaCheckResult {
  const currency = String(data.currency ?? "USD").toUpperCase();
  const result: QuotaCheckResult = {
    allowed: data.allowed === true,
    reason: typeof data.reason === "string" ? data.reason : undefined,
    isNewUser: data.is_new_user === true,
    endUserId: typeof data.end_user_id === "string" ? data.end_user_id : undefined,
    ratePlan: typeof data.rate_plan === "string" ? data.rate_plan : undefined,
    overageAction: data.overage_action === "alert_only" ? "alert_only" : "block",
    allowedModels: Array.isArray(data.allowed_models) ? (data.allowed_models as string[]) : null,
    currency: isEndUserCurrency(currency) ? (currency as EndUserCurrency) : "USD",
    retryAfterSeconds: numOrNull(data.retry_after_seconds),
    alertPeriodStart: typeof data.alert_period_start === "string" ? data.alert_period_start : undefined,
    dailyTokensUsed: num(data.daily_tokens_used),
    dailyTokensLimit: numOrNull(data.daily_tokens_limit),
    monthlyTokensUsed: num(data.monthly_tokens_used),
    monthlyTokensLimit: numOrNull(data.monthly_tokens_limit),
    dailyRequestsUsed: num(data.daily_requests_used),
    dailyRequestsLimit: numOrNull(data.daily_requests_limit),
    monthlyRequestsUsed: num(data.monthly_requests_used),
    monthlyRequestsLimit: numOrNull(data.monthly_requests_limit),
    requestsPerMinuteUsed: num(data.requests_per_minute_used),
    requestsPerMinuteLimit: numOrNull(data.requests_per_minute_limit),
    dailySpend: num(data.daily_spend),
    dailySpendLimit: numOrNull(data.daily_spend_limit),
    monthlySpend: num(data.monthly_spend),
    monthlySpendLimit: numOrNull(data.monthly_spend_limit),
  };

  if (model && !planAllowsModel(result.allowedModels, model)) {
    result.allowed = false;
    result.reason = `model_not_allowed: ${model}`;
  }
  return result;
}

/**
 * Is this customer allowed to make a request? Fails closed: if the check
 * itself fails, the request is refused rather than run unmetered.
 */
export async function checkEndUserQuota(
  projectId: string,
  externalUserId: string,
  model?: string,
  environment = "production",
): Promise<QuotaCheckResult> {
  const supabase = createAdminClient();
  const { data, error } = await supabase.rpc("check_end_user_quota", {
    p_project_id: projectId,
    p_external_user_id: externalUserId,
    p_environment: environment === "test" ? "test" : "production",
  });

  if (error || !data) {
    console.error("[EndUserBilling] Quota check failed:", error?.message);
    return parseQuotaResult({ allowed: false, reason: "quota_check_unavailable" });
  }

  const result = parseQuotaResult(data as Record<string, unknown>, model);

  // An alert_only plan let the request over a limit: tell the project, once
  // per customer, limit and period.
  if (result.allowed && result.overageAction === "alert_only" && result.alertPeriodStart && result.endUserId && result.reason) {
    void import("@/lib/end-user-alerts")
      .then(({ sendEndUserOverageAlert }) =>
        sendEndUserOverageAlert({
          projectId,
          endUserId: result.endUserId!,
          externalUserId,
          reason: result.reason!,
          periodStart: result.alertPeriodStart!,
        }),
      )
      .catch((err: unknown) => console.error("[EndUserBilling] Overage alert failed:", err));
  }
  return result;
}

/** The error a refused customer gets, the same on every endpoint. */
export function endUserRefusal(quota: QuotaCheckResult): { status: number; code: string; message: string; retryAfterSeconds: number | null } {
  if (quota.reason?.startsWith("model_not_allowed")) {
    return { status: 403, code: "end_user_model_not_allowed", message: "This model is not included in the customer's plan.", retryAfterSeconds: null };
  }
  if (quota.reason === "quota_check_unavailable") {
    return { status: 503, code: "end_user_quota_unavailable", message: "The customer's limits could not be checked. Try again shortly.", retryAfterSeconds: 5 };
  }
  if (quota.reason === "user_blocked") {
    return { status: 403, code: "end_user_blocked", message: "This customer has been blocked by the project.", retryAfterSeconds: null };
  }
  return {
    status: 429,
    code: "end_user_quota_exceeded",
    message: `The customer has reached a limit of their plan (${quota.reason ?? "limit reached"}).`,
    retryAfterSeconds: quota.retryAfterSeconds,
  };
}

// ──────────────────────────────────────────────
// Metering
// ──────────────────────────────────────────────

export interface EndUserUsageEvent {
  projectId: string;
  externalUserId: string;
  /** Unique to this event in the project: the request id, or `<meter>:<reference>`. */
  ref: string;
  environment?: string;
  /** When it happened, in ms. Decides the day and month it counts in. */
  occurredAt?: number;
  /** model: a model call. platform: a platform meter. external: reported through usage-events. */
  kind?: "model" | "platform" | "external";
  meter?: string | null;
  model?: string | null;
  promptTokens?: number;
  completionTokens?: number;
  /** What the provider charged. */
  providerCostUsd?: number;
  /** What the usage cost the project: Cencori's charge, or the provider cost on its own keys. */
  costBasisUsd: number;
  displayName?: string | null;
  email?: string | null;
}

/**
 * What a call cost the project, which its markup is applied to: Cencori's
 * charge for a managed call, or the provider cost when Cencori charges nothing
 * (its own provider key, or usage reported from outside Cencori).
 */
export function resellerCostBasisUsd(cost: { providerUsd: number; cencoriChargeUsd: number }): number {
  const charged = Number(cost.cencoriChargeUsd);
  if (Number.isFinite(charged) && charged > 0) return charged;
  const provider = Number(cost.providerUsd);
  return Number.isFinite(provider) && provider > 0 ? provider : 0;
}

/**
 * Record one billable event. Never throws and never makes the caller wait.
 * Written straight to the ledger, so limits (per minute, spend) see it at
 * once; the Redis queue is only the fallback when that write fails, and the
 * maintenance cron retries it from there.
 */
export function meterEndUser(event: EndUserUsageEvent): void {
  if (!event.projectId || !event.externalUserId?.trim() || !event.ref) return;
  const task: EndUserUsageEvent = {
    ...event,
    externalUserId: event.externalUserId.trim(),
    occurredAt: event.occurredAt ?? Date.now(),
    environment: event.environment === "test" ? "test" : "production",
  };
  void recordEndUserUsageAsync(task).catch((recordError: unknown) => {
    console.error("[EndUserBilling] Recording failed, queueing for retry:", recordError);
    // A dynamic import, not require(): the production bundle once dropped a
    // required queue export ("b is not a function") and lost every record.
    return import("./queue")
      .then(({ enqueueUsageRecord }) => enqueueUsageRecord(task))
      .catch((err: unknown) => console.error("[EndUserBilling] Failed to enqueue usage:", err));
  });
}

/** A task queued before 2026-12-18, in the old shape. */
interface LegacyUsageTask {
  projectId: string;
  externalUserId: string;
  environment?: string;
  tokens: { prompt: number; completion: number; total: number };
  cost: { providerUsd: number; cencoriChargeUsd: number };
  timestamp?: number;
}

function fromLegacy(task: LegacyUsageTask): EndUserUsageEvent {
  return {
    projectId: task.projectId,
    externalUserId: task.externalUserId,
    // No request id was kept; the time and amounts identify it well enough to
    // stop the same queued task from counting twice.
    ref: `legacy:${task.timestamp ?? 0}:${task.externalUserId}:${task.tokens.total}:${task.cost.providerUsd}`,
    environment: task.environment,
    occurredAt: task.timestamp,
    kind: "model",
    promptTokens: task.tokens.prompt,
    completionTokens: task.tokens.completion,
    providerCostUsd: task.cost.providerUsd,
    costBasisUsd: resellerCostBasisUsd(task.cost),
  };
}

/** Price and record one event now. Throws when the database refuses it, so the queue can keep it. */
export async function recordEndUserUsageAsync(input: EndUserUsageEvent | LegacyUsageTask): Promise<{ recorded: boolean; charge?: number; currency?: string }> {
  const event = "ref" in input ? input : fromLegacy(input);
  const supabase = createAdminClient();
  const { data, error } = await supabase.rpc("record_end_user_usage", {
    p_project_id: event.projectId,
    p_external_user_id: event.externalUserId,
    p_ref: event.ref,
    p_environment: event.environment === "test" ? "test" : "production",
    p_occurred_at: new Date(event.occurredAt ?? Date.now()).toISOString(),
    p_kind: event.kind ?? "model",
    p_meter: event.meter ?? null,
    p_model: event.model ?? null,
    p_prompt_tokens: Math.max(0, Math.round(event.promptTokens ?? 0)),
    p_completion_tokens: Math.max(0, Math.round(event.completionTokens ?? 0)),
    p_provider_cost_usd: Math.max(0, Number(event.providerCostUsd) || 0),
    p_cost_basis_usd: Math.max(0, Number(event.costBasisUsd) || 0),
    p_fx: END_USER_FX,
    p_display_name: event.displayName ?? null,
    p_email: event.email ?? null,
  });

  if (error) {
    console.error("[EndUserBilling] Failed to record usage:", error.message);
    throw error;
  }
  const result = (data ?? {}) as { recorded?: boolean; charge?: number; currency?: string };
  return { recorded: result.recorded === true, charge: result.charge, currency: result.currency };
}

// ──────────────────────────────────────────────
// Billing projects
// ──────────────────────────────────────────────

const billingEnabledCache = new Map<string, { enabled: boolean; at: number }>();
const BILLING_FLAG_TTL_MS = 60_000;

/**
 * Whether a project charges its customers. Cached for a minute: it is read on
 * paths (platform charges, agent runs) that don't load the project otherwise.
 */
export async function projectBillsEndUsers(projectId: string | null | undefined): Promise<boolean> {
  if (!projectId) return false;
  const cached = billingEnabledCache.get(projectId);
  if (cached && Date.now() - cached.at < BILLING_FLAG_TTL_MS) return cached.enabled;
  // Fails closed: if the flag can't be read, treat the project as billing.
  // The worst case is a customer asked to be named, or refused with 503
  // until the database answers, never a minute of unbilled, unlimited usage.
  // Only a real answer is cached.
  try {
    const { data, error } = await createAdminClient()
      .from("projects")
      .select("end_user_billing_enabled")
      .eq("id", projectId)
      .maybeSingle();
    if (error) {
      console.error("[EndUserBilling] Couldn't read the billing flag:", error.message);
      return cached?.enabled ?? true;
    }
    const enabled = (data as { end_user_billing_enabled?: boolean | null } | null)?.end_user_billing_enabled === true;
    billingEnabledCache.set(projectId, { enabled, at: Date.now() });
    return enabled;
  } catch (error) {
    console.error("[EndUserBilling] Couldn't read the billing flag:", error);
    return cached?.enabled ?? true;
  }
}

// ──────────────────────────────────────────────
// The gate, for any endpoint
// ──────────────────────────────────────────────

type GateContext = {
  projectId: string;
  environment: string;
  endUserBillingEnabled: boolean;
  billedEndUserId?: string | null;
  tags?: { endUserId?: string } | null;
};

/**
 * Run before an endpoint does paid work. When the project charges its
 * customers: the customer must be named (`user` in the body, or the
 * X-Cencori-User-Id header), and allowed by their plan. On success the
 * customer is put on the context, and everything the request logs or charges
 * is billed to them. Returns the refusal to send, or null to go on.
 */
export async function gateEndUser(
  ctx: GateContext,
  opts: { bodyUser?: unknown; model?: string | null } = {},
): Promise<{ status: number; code: string; message: string; retryAfterSeconds: number | null } | null> {
  if (!ctx.endUserBillingEnabled) return null;
  const fromBody = typeof opts.bodyUser === "string" ? opts.bodyUser.trim() : "";
  const customer = fromBody || ctx.tags?.endUserId?.trim() || ctx.billedEndUserId?.trim() || "";
  if (!customer) {
    return {
      status: 400,
      code: "end_user_required",
      message: "This project charges its customers, so every request must say which customer it is for: send their ID in `user` or the X-Cencori-User-Id header.",
      retryAfterSeconds: null,
    };
  }
  const quota = await checkEndUserQuota(ctx.projectId, customer, opts.model ?? undefined, ctx.environment);
  if (!quota.allowed) return endUserRefusal(quota);
  ctx.billedEndUserId = customer;
  return null;
}

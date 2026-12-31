import { meterEndUser, resellerCostBasisUsd } from '@/lib/end-user-billing';
import { expectRetentionNotice, keepsNoText, rememberZeroRetention, retentionNotice, setRetentionHeaders, settleRetentionNotice, takeRetentionNotice } from '@/lib/gateway/zero-retention';
import { planPausedBody, planState, type OrgPlanColumns } from '@/lib/billing/plan-state';
import { orgRequiresPro } from '@/lib/billing/plan-gate';
import { getAuthUser } from "@/lib/auth/get-auth-user";
/**
 * Shared Gateway Middleware
 * 
 * Central validation layer for all AI Gateway endpoints.
 * Handles: auth, rate limiting, spend caps, usage tracking,
 * request ID, CORS, domain validation, and geo/IP.
 */

import { readProxiedTensorTurn } from '@/lib/tensor-entitlement';
import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import crypto from 'crypto';
import { ipAddress, waitUntil } from '@vercel/functions';
import { checkRateLimit, classifyRateLimitTier, MAX_READ_REQUESTS_PER_WINDOW, READ_BUCKET_SUFFIX, writeLimitForTier, type RateLimitResult } from '@/lib/rate-limit';
import { checkSpendCap } from '@/lib/budgets';
import { deductCredits, isCreditBalanceExhausted } from '@/lib/credits';
import { usageForEndpoint, type UsageRecord } from '@/lib/billing/meters';
import { extractCencoriApiKeyFromHeaders } from '@/lib/api-keys';
import { logGatewayEvent } from '@/lib/gateway-reliability';
import { getCachedApiKeyConfig, getCachedTensorAccess, setCachedApiKeyConfig } from '@/lib/config-cache';
import { processUsageQueue } from '@/lib/queue';
import { recordGatewayGovernanceDecision } from '@/lib/governance/record-decision';
import { isFullySponsoredApiKey } from '@/lib/gateway/model-access';
import { describeManagedCall, isMeteredGatewayRequest, mayProceedOnEmptyWallet } from '@/lib/gateway/credit-policy';
import type { GatewayPerformanceTracker } from '@/lib/gateway/performance';
import {
    isProjectIngressAllowed,
    loadProjectNetworkPolicy,
} from '@/lib/networking/project-network-policy';
import { requestCountry } from '@/lib/geo/ip-country';
import { readRequestTags, requestTagMetadata, REQUEST_TAG_HEADERS, type RequestTags } from '@/lib/gateway/request-tags';

// ──────────────────────────────────────────────
// Types
// ──────────────────────────────────────────────

export interface GatewayContext {
    supabase: ReturnType<typeof createAdminClient>;
    projectId: string;
    organizationId: string;
    apiKeyId: string | null;
    /** Present only for server-issued Tensor Desktop credentials. */
    tensorUserId?: string | null;
    /** The Tensor turn the call is part of, when the proxy said which: its cost goes on that turn. */
    tensorTurnKey?: string | null;
    /** Server-controlled Tensor model class for this entitlement. */
    tensorModelPolicy?: 'auto' | 'open_weight' | 'frontier' | 'custom' | null;
    allowedModels: string[] | null;
    sponsoredModels: string[] | null;
    fullySponsoredKey: boolean;
    environment: string;
    keyType: string;
    tier: string;
    requestId: string;
    startTime: number;
    clientIp: string;
    countryCode: string | null;
    projectName: string;
    defaultModel: string | null;
    defaultProvider: string | null;
    endUserBillingEnabled: boolean;
    /**
     * The project's customer this request is billed to, once their limits were
     * checked. logGatewayRequest bills every cost row of the request to them.
     */
    billedEndUserId?: string | null;
    /** Set once this request's first row was billed to the customer: their plan's flat fee is per request, not per row. */
    endUserRequestMetered?: boolean;
    /** The request path, so usage charges go on the right meter (lib/billing/meters.ts). */
    route?: string;
    /**
     * What the last logged call used, for its usage charge's meter: set by
     * logGatewayRequest, read by chargeCreditsForRequest.
     */
    billingUsage?: { model?: string; endpoint?: string; tokens?: number; mode?: 'standard' | 'byok' | 'sponsored' | 'free' };
    /** Agent identity is loaded with the API-key cache to avoid a second key lookup. */
    agentId?: string | null;
    /** An agent conversation paid for by the organization's business plan, not credits. */
    businessPlanCovered?: boolean;
    /** The business plan only includes its default model. */
    businessModelLocked?: boolean;
    /** M3 embedded attribution dims (set by scoped call sites: sessions, runs, ECT). */
    embedded?: {
        tenantId?: string | null;
        agentId?: string | null;
        installationId?: string | null;
        sessionId?: string | null;
        runId?: string | null;
    };
    rateLimit?: {
        status: 'ok' | 'skipped' | 'failed_open' | 'failed_closed';
        limit: number;
        remaining: number;
        reset: number;
    };
    /** The caller's end user, trace, tags and metadata, from X-Cencori-* headers (lib/gateway/request-tags.ts). */
    tags?: RequestTags;
}

export type GatewayValidationResult =
    | { success: true; context: GatewayContext }
    | { success: false; response: NextResponse };

export interface LogRequestParams {
    endpoint: string;
    model: string;
    provider: string;
    status: 'success' | 'error' | 'filtered' | 'blocked' | 'success_fallback' | 'blocked_output' | 'rate_limited';
    requestPayload?: Record<string, unknown>;
    responsePayload?: Record<string, unknown>;
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    /**
     * Prompt tokens served from, or written to, the provider's cache. Undefined when the provider
     * reported nothing, which is stored as NULL — not zero, because "no cache activity" and "the
     * provider does not say" are different facts.
     */
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    /**
     * Prompt tokens billed at the full input rate. Required to split a request into token buckets
     * whenever cache counts are given, since `promptTokens` folds cached tokens in for some
     * providers and leaves them out for others.
     */
    uncachedPromptTokens?: number;
    costUsd?: number;
    providerCostUsd?: number;
    cencoriChargeUsd?: number;
    markupPercentage?: number;
    errorMessage?: string;
    metadata?: Record<string, unknown>;
    endUserId?: string;
    fallbackProvider?: string;
    fallbackModel?: string;
    /** M3 embedded attribution dims (tenant/agent/installation/session/run). */
    embedded?: {
        tenantId?: string | null;
        agentId?: string | null;
        installationId?: string | null;
        sessionId?: string | null;
        runId?: string | null;
    };
}

// ──────────────────────────────────────────────
// Domain Validation
// ──────────────────────────────────────────────

function validateDomain(origin: string | null, allowedDomains: string[] | null): boolean {
    if (!origin || !allowedDomains || allowedDomains.length === 0) {
        return false;
    }

    try {
        const url = new URL(origin);
        const hostname = url.hostname;

        return allowedDomains.some(pattern => {
            if (hostname === pattern) return true;

            if (pattern.startsWith('*.')) {
                const baseDomain = pattern.slice(2);
                return hostname === baseDomain || hostname.endsWith('.' + baseDomain);
            }

            if (pattern === 'localhost' && hostname === 'localhost') {
                return true;
            }

            return false;
        });
    } catch {
        return false;
    }
}

// ──────────────────────────────────────────────
// IP / Geolocation
// ──────────────────────────────────────────────

// NOTE: lookupCountryFromIp was removed — it made external HTTP calls to
// ipinfo.io and ipapi.co with 3s timeouts each, adding 0-6s of latency
// per request. We now rely on the platform's country header where there is one,
// a local IP table otherwise (lib/geo/ip-country.ts, no network call), and
// customer-provided X-Cencori-User-Country headers.

async function enforceProjectIngressPolicy(params: {
    supabase: ReturnType<typeof createAdminClient>;
    projectId: string;
    sourceIp: string | null;
    requestId: string;
}): Promise<NextResponse | null> {
    try {
        const policy = await loadProjectNetworkPolicy(params.supabase, params.projectId);
        if (isProjectIngressAllowed(policy, params.sourceIp)) return null;

        return addGatewayHeaders(
            NextResponse.json(
                {
                    error: 'Network access denied',
                    message: 'This request source is not permitted by the project ingress policy.',
                    code: 'network_access_denied',
                },
                { status: 403 }
            ),
            { requestId: params.requestId }
        );
    } catch (error) {
        console.error('[GatewayMiddleware] Network policy lookup failed:', error);
        return addGatewayHeaders(
            NextResponse.json(
                {
                    error: 'Network policy unavailable',
                    message: 'The project ingress policy could not be evaluated.',
                    code: 'network_policy_unavailable',
                },
                { status: 503 }
            ),
            { requestId: params.requestId }
        );
    }
}

// ──────────────────────────────────────────────
// Main Validation
// ──────────────────────────────────────────────

/**
 * Validate a gateway request: auth, rate limit, spend cap, domain, geo.
 * Call this at the top of every AI endpoint POST handler.
 */
/**
 * The API key's row with its project and organization, from cache when it is there.
 *
 * Shared by request validation and the Tensor warm-up, which runs it while a prompt is being typed
 * so the send does not meet a cold cache: the 60s lifetime is what bounds a revoked key, so it is
 * kept short and warmed instead of lengthened.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadApiKeyConfig(supabase: ReturnType<typeof createAdminClient>, keyHash: string): Promise<{ data: any; error: unknown }> {
    const cachedKey = await getCachedApiKeyConfig(keyHash);
    if (cachedKey?.data) return { data: cachedKey.data, error: null };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const read = (withRetention: boolean): PromiseLike<{ data: any; error: { message?: string } | null }> => supabase
        .from('api_keys')
        .select(`
            id,
            name,
            created_by,
            client_app,
            project_id,
            environment,
            key_type,
            agent_id,
            allowed_domains,
            allowed_models,
            sponsored_models,
            projects!inner(
                id,
                name,
                organization_id,
                default_model,
                default_provider,
                end_user_billing_enabled,
                ${withRetention ? 'zero_data_retention,' : ''}
                organizations!inner(
                    id,
                    subscription_tier,
                    monthly_requests_used,
                    credits_balance,
                    billing_frozen,
                    subscription_status,
                    subscription_current_period_start,
                    subscription_current_period_end,
                    billing_provider,
                    account_type
                )
            )
        `)
        .eq('key_hash', keyHash)
        .is('revoked_at', null)
        .single();
    let result = await read(true);
    // A database without the column yet (9970_zero_data_retention.sql) has no project with it on.
    // Without this, every key would be refused there.
    if (result.error && /zero_data_retention/.test(result.error.message ?? '')) result = await read(false);

    // Cache the result for next time
    if (result.data) {
        void setCachedApiKeyConfig(keyHash, result.data);
    }
    return { data: result.data, error: result.error };
}

export async function validateGatewayRequest(
    req: NextRequest,
    performance?: GatewayPerformanceTracker,
): Promise<GatewayValidationResult> {
    const result = await authenticateGatewayRequest(req, performance);
    // Read once here so every route that logs through this context records them.
    if (result.success) {
        result.context.tags = readRequestTags(req.headers);
        // Only where a model answers. Both forms of the path: /v1/* is rewritten to /api/*.
        if (/^\/(api\/ai\/|(api\/)?v1\/(chat|responses|judgments|completions|embeddings|images|audio|moderations|videos|vision|documents|rag)\b)/.test(new URL(req.url).pathname)) {
            expectRetentionNotice(result.context.requestId, result.context.projectId);
        }
    }
    return result;
}

async function authenticateGatewayRequest(
    req: NextRequest,
    performance?: GatewayPerformanceTracker,
): Promise<GatewayValidationResult> {
    const timed = <T,>(name: string, promise: Promise<T>): Promise<T> =>
        performance ? performance.timed(name, promise) : promise;
    const startTime = Date.now();
    const requestId = crypto.randomUUID();
    const supabase = createAdminClient();

    // ── Extract IP / Geo ──
    const customerProvidedIp = req.headers.get('x-cencori-user-ip');
    const vercelIp = ipAddress(req);
    const fallbackIp = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
    const requestSourceIp = vercelIp || fallbackIp || req.headers.get('x-real-ip');
    const clientIp = customerProvidedIp || vercelIp || fallbackIp || 'unknown';
    // Use customer-provided country header first, then the platform's header
    // (Vercel, Cloudflare), then a lookup of the client IP (Brimble's Lagos edge
    // only forwards the IP).
    const countryCode = req.headers.get('x-cencori-user-country') || requestCountry(req.headers);

    // ── Public Playground: closed ──
    // This used to serve keyless requests against the demo project, billed to
    // Cencori and limited only per client IP, which the caller could set via
    // X-Cencori-User-IP. With the free catalog retired (2026-09-23) the public
    // /playground page can't send anything (every model is gated behind the
    // Pro dialog), so the path only served direct API callers. Closed
    // 2026-10-31 after an external report of free usage.
    if (req.headers.get('x-public-playground') === 'true') {
        return {
            success: false,
            response: addGatewayHeaders(
                NextResponse.json(
                    { error: 'The public playground is not available. Use an API key.', code: 'public_playground_closed' },
                    { status: 403 }
                ),
                { requestId }
            ),
        };
    }

    // ── Extract API Key ──
    const apiKey = extractCencoriApiKeyFromHeaders(req.headers);

    if (!apiKey) {
        try {
            // Check if there is an authenticated dashboard user via cookies/session
            const { createServerClient } = await import('@/lib/supabaseServer');
            const userSupabase = await createServerClient();
            const { data: { user } } = await getAuthUser(userSupabase);

            if (user) {
                // Check if they passed a Project ID via header
                const playgroundProjectId = req.headers.get('x-playground-project-id');
                const playgroundEnv = req.headers.get('x-playground-environment') || 'production';

                if (playgroundProjectId) {
                    // Verify the user has access to this project
                    const { data: project, error: pError } = await userSupabase
                        .from('projects')
                        .select(`
                            id,
                            name,
                            organization_id,
                            default_model,
                            default_provider,
                            end_user_billing_enabled,
                            organizations!inner(
                                id,
                                subscription_tier,
                                monthly_requests_used,
                                credits_balance,
                                billing_frozen,
                                subscription_status,
                                subscription_current_period_start,
                                subscription_current_period_end,
                                billing_provider,
                                account_type
                            )
                        `)
                        .eq('id', playgroundProjectId)
                        .single();

                    if (project && !pError) {
                        const networkDenial = await enforceProjectIngressPolicy({
                            supabase,
                            projectId: project.id,
                            sourceIp: requestSourceIp,
                            requestId,
                        });
                        if (networkDenial) return { success: false, response: networkDenial };

                        // Find an active API key for this project and environment to use as a logging reference
                        const { data: activeKey } = await supabase
                            .from('api_keys')
                            .select('id')
                            .eq('project_id', project.id)
                            .eq('environment', playgroundEnv)
                            .is('revoked_at', null)
                            .limit(1)
                            .maybeSingle();

                        const organization = project.organizations as unknown as {
                            id: string;
                            subscription_tier: string;
                            monthly_requests_used: number;
                            credits_balance: string | number | null;
                            billing_frozen: boolean | null;
                        } & OrgPlanColumns;

                        const organizationId = organization.id;
                        const tier = organization.subscription_tier || 'free';

                        // A signed-in session pays like an API key: this path
                        // used to skip every money gate, so anyone could sign
                        // up and call any model on a zero-balance project.
                        const deny = (status: number, code: string, error: string, message: string) => ({
                            success: false as const,
                            response: addGatewayHeaders(
                                NextResponse.json({ error, message, code }, { status }),
                                { requestId }
                            ),
                        });
                        if (organization.billing_frozen) {
                            return deny(403, 'billing_frozen', 'Billing account frozen', 'Billing is currently frozen for this organization. Contact support.');
                        }
                        const sessionPlan = planState({
                            ...organization,
                            requires_pro: (organization.subscription_tier || 'free') === 'free' ? await orgRequiresPro(organization.id) : false,
                        });
                        if (sessionPlan.standing === 'paused') {
                            const body = planPausedBody(sessionPlan);
                            return deny(402, body.code, body.error, body.message);
                        }
                        const route = req.nextUrl.pathname;
                        if (tier !== 'enterprise' && isMeteredGatewayRequest(req.method, route)) {
                            const { getCreditsBalanceForGate } = await import('@/lib/credits');
                            const balance = await getCreditsBalanceForGate(organizationId);
                            if (isCreditBalanceExhausted(balance) && !await mayProceedOnEmptyWallet({
                                req,
                                supabase,
                                projectId: project.id,
                                organizationId,
                                defaultModel: project.default_model,
                                agentId: null,
                                tier,
                            })) {
                                return deny(403, 'credit_balance_exhausted', 'Credit balance exhausted', 'Your organization has run out of credits. Top up to continue.');
                            }
                        }
                        const sessionRateLimit = await checkRateLimit(project.id, { requestId, route }, { limit: writeLimitForTier(tier) });
                        if (!sessionRateLimit.allowed) {
                            return sessionRateLimit.reason === 'backend_unavailable'
                                ? deny(503, 'rate_limit_unavailable', 'Rate limit unavailable', 'Try again shortly.')
                                : deny(429, 'rate_limit_exceeded', 'Rate limit exceeded', 'Too many requests. Try again shortly.');
                        }

                        const context: GatewayContext = {
                            supabase,
                            projectId: project.id,
                            organizationId,
                            apiKeyId: activeKey?.id || null,
                            allowedModels: null,
                            sponsoredModels: null,
                            fullySponsoredKey: false,
                            environment: playgroundEnv,
                            keyType: 'session',
                            tier,
                            requestId,
                            startTime,
                            clientIp,
                            countryCode,
                            projectName: project.name,
                            defaultModel: project.default_model,
                            defaultProvider: project.default_provider,
                            // The project's own people trying things in the console aren't its customers.
                            endUserBillingEnabled: false,
                            route,
                            rateLimit: {
                                status: sessionRateLimit.status,
                                limit: sessionRateLimit.limit,
                                remaining: sessionRateLimit.remaining,
                                reset: sessionRateLimit.reset,
                            },
                        };

                        return { success: true, context };
                    }
                }
            }
        } catch (err) {
            console.error('[GatewayMiddleware] Playground auth check error:', err);
        }

        return {
            success: false,
            response: addGatewayHeaders(
                NextResponse.json(
                    { error: 'Missing API key. Provide Cencori-Api-Key header or Authorization: Bearer <key>', code: 'missing_api_key' },
                    { status: 401 }
                ),
                { requestId }
            ),
        };
    }

    // ── Look up key (with Redis cache) ──
    const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex');

    const loaded = await timed('auth_key', loadApiKeyConfig(supabase, keyHash));
    const keyData = loaded.data;
    const keyError = loaded.error;

    if (keyError || !keyData) {
        // A key that matched nothing may still be one this gateway issued and later revoked —
        // Tensor supersedes its desktop key on every sign-in, so signing in on a second machine
        // silently retires the first one's. Looking the hash up again without the `revoked_at`
        // filter costs one query on a path that has already failed, and buys two things: the row
        // can be attributed to its project and therefore logged, and the caller can be told the key
        // was revoked rather than left guessing at "invalid".
        const { data: revokedKey } = await supabase
            .from('api_keys')
            .select('id, project_id, environment, projects!inner(organization_id)')
            .eq('key_hash', keyHash)
            .not('revoked_at', 'is', null)
            .maybeSingle();

        if (revokedKey?.project_id) {
            waitUntil(
                logGatewayRefusal({
                    apiKeyId: revokedKey.id as string,
                    clientIp,
                    countryCode,
                    endpoint: req.nextUrl.pathname,
                    errorMessage: 'API key revoked',
                    organizationId:
                        (revokedKey.projects as { organization_id?: string } | null)?.organization_id
                        ?? null,
                    projectId: revokedKey.project_id as string,
                    requestId,
                    startTime,
                    status: 'blocked',
                    supabase,
                    environment: (revokedKey as { environment?: string | null }).environment ?? undefined,
                })
            );
        }

        return {
            success: false,
            response: addGatewayHeaders(
                NextResponse.json(
                    revokedKey
                        ? {
                            error: 'API key revoked',
                            message:
                                'This key has been revoked. Signing in to Tensor again issues a new one.',
                            code: 'revoked_api_key',
                        }
                        : { error: 'Invalid API key', code: 'invalid_api_key' },
                    { status: 401 }
                ),
                { requestId }
            ),
        };
    }

    // ── Domain validation for publishable keys ──
    if (keyData.key_type === 'publishable') {
        const origin = req.headers.get('origin') || req.headers.get('referer');
        const allowedDomains = keyData.allowed_domains as string[] | null;

        if (!validateDomain(origin, allowedDomains)) {
            return {
                success: false,
                response: addGatewayHeaders(
                    NextResponse.json(
                        { error: 'Domain not allowed for this API key', code: 'domain_not_allowed' },
                        { status: 403 }
                    ),
                    { requestId }
                ),
            };
        }
    }

    // ── Project & Org data ──
    const project = keyData.projects as unknown as {
        id: string;
        name: string;
        organization_id: string;
        default_model: string | null;
        default_provider: string | null;
        end_user_billing_enabled: boolean | null;
        zero_data_retention?: boolean | null;
        organizations: {
            id: string;
            subscription_tier: string;
            monthly_requests_used: number;
            credits_balance: string | number | null;
            billing_frozen: boolean | null;
        } & OrgPlanColumns;
    };

    const organization = project.organizations;
    const organizationId = organization.id;
    const tier = organization.subscription_tier || 'free';
    const billingFrozen = Boolean(organization.billing_frozen);
    const allowedModels = Array.isArray(keyData.allowed_models)
        ? keyData.allowed_models.filter((model: unknown): model is string => typeof model === 'string')
        : null;
    const sponsoredModels = Array.isArray(keyData.sponsored_models)
        ? keyData.sponsored_models.filter((model: unknown): model is string => typeof model === 'string')
        : null;
    const fullySponsoredKey = isFullySponsoredApiKey(allowedModels, sponsoredModels);
    // Desktop keys minted before the Basecode → Tensor rename carry client_app='basecode';
    // accept both so existing installs keep working.
    const keyTensorUserId =
        (keyData.client_app === 'tensor' || keyData.client_app === 'basecode') &&
        typeof keyData.created_by === 'string'
            ? keyData.created_by
            : null;
    // Tensor now reaches the gateway through its own proxy, under one product key. The proxy has
    // authenticated the user and checked their plan, and says who the call is for; that is what
    // lets the cost below be recorded against their task.
    const proxiedTensor = keyTensorUserId ? null : readProxiedTensorTurn(req.headers, apiKey);
    const tensorUserId = keyTensorUserId ?? proxiedTensor?.userId ?? null;

    const shouldEnforceCredits = tier !== 'enterprise' && !fullySponsoredKey
        && (tier !== 'free' || isMeteredGatewayRequest(req.method, req.nextUrl.pathname));

    if (billingFrozen && !fullySponsoredKey) {
        return {
            success: false,
            response: addGatewayHeaders(
                NextResponse.json(
                    {
                        error: 'Billing account frozen',
                        message: 'Billing is currently frozen for this organization. Contact support.',
                        code: 'billing_frozen',
                    },
                    { status: 403 }
                ),
                { requestId }
            ),
        };
    }

    // A lapsed Pro subscription past its grace period pauses the org's projects.
    const keyPlan = planState({
        ...organization,
        // One Free org per person: an extra Free org is paused until it's on Pro.
        requires_pro: tier === 'free' ? await orgRequiresPro(organizationId) : false,
    });
    if (keyPlan.standing === 'paused' && !fullySponsoredKey) {
        return {
            success: false,
            response: addGatewayHeaders(NextResponse.json(planPausedBody(keyPlan), { status: 402 }), { requestId }),
        };
    }

    // No monthly request ceiling, on any tier.
    //
    // Requests were capped per tier (1,000 free / 50,000 pro) and a customer who
    // crossed the line got a hard 429 mid-month — production traffic stopped
    // dead, and the 429 told well-behaved SDKs to keep retrying into the wall.
    // On a usage-billed gateway that cap also refused revenue: past the ceiling
    // a paying customer is margin, not cost.
    //
    // What actually bounds spend still runs below — billing_frozen, the credits
    // balance, per-key spend caps and rate limits. Those gate on money and
    // throughput, which is what needed gating all along. `monthly_requests_used`
    // is still incremented for reporting; nothing reads a limit against it.

    // ── Independent enforcement checks in one parallel preflight phase ──
    // These were previously three serial Redis/DB phases (network, credits,
    // then rate-limit/spend). Keeping their decisions identical while
    // overlapping the I/O removes two network round trips from warm TTFT.
    const route = req.nextUrl.pathname;
    const creditsBalancePromise = shouldEnforceCredits
        ? import('@/lib/credits').then(({ getCreditsBalanceForGate }) => getCreditsBalanceForGate(organizationId))
        : Promise.resolve(Number(organization.credits_balance ?? 0));
    // The Tensor proxy and the turn reservation keep a short-lived allowed answer for this user;
    // it is the same RPC's answer, so a hit saves the round trip and a miss asks as before.
    const readTensorAccess = async (userId: string): Promise<{ data: unknown; error: unknown }> => {
        const cached = await getCachedTensorAccess(userId);
        if (cached) return { data: cached, error: null };
        const { data, error } = await supabase.rpc('basecode_gateway_access', { p_user_id: userId });
        return { data, error };
    };
    // A proxied call was checked a moment ago by the proxy, against the same function; asking
    // again would only add the round trip back.
    const tensorAccessPromise: Promise<{ data: unknown; error: unknown }> = proxiedTensor
        ? Promise.resolve({
            data: { allowed: true, model_policy: proxiedTensor.modelPolicy },
            error: null,
        })
        : tensorUserId
            ? readTensorAccess(tensorUserId)
            : Promise.resolve({ data: null, error: null });
    // Tiered quotas: control-plane reads (polls) draw from a roomy bucket so
    // they cannot starve the write budget, and cancellation is always
    // admitted — the corrective action for overload must never be blocked by
    // overload. The 429 message and X-RateLimit-* headers below already render
    // per-result limits, so each tier reports honestly.
    const rateLimitTier = classifyRateLimitTier(req.method, route);
    const rateLimitPromise: Promise<RateLimitResult> =
        rateLimitTier === 'cancel_exempt'
            ? Promise.resolve({
                success: true,
                allowed: true,
                limit: 0,
                remaining: 0,
                reset: Date.now(),
                status: 'ok',
                reason: 'exempt',
            } as const)
            : checkRateLimit(
                project.id,
                { requestId, route },
                rateLimitTier === 'read'
                    ? { limit: MAX_READ_REQUESTS_PER_WINDOW, keySuffix: READ_BUCKET_SUFFIX }
                    : { limit: writeLimitForTier(tier) },
            );
    const [networkDenial, creditsBalance, rateLimitResult, spendCapResult, tensorAccess] = await Promise.all([
        timed('auth_ingress', enforceProjectIngressPolicy({
            supabase,
            projectId: project.id,
            sourceIp: requestSourceIp,
            requestId,
        })),
        timed('auth_credits', creditsBalancePromise),
        timed('auth_rate_limit', rateLimitPromise),
        timed('auth_spend_cap', checkSpendCap(project.id)),
        timed('auth_tensor', tensorAccessPromise),
    ]);

    if (networkDenial) return { success: false, response: networkDenial };

    if (tensorUserId) {
        if (tensorAccess.error) {
            console.error('[GatewayMiddleware] Tensor entitlement lookup failed:', tensorAccess.error);
            return {
                success: false,
                response: addGatewayHeaders(
                    NextResponse.json(
                        {
                            error: 'Tensor usage unavailable',
                            message: 'Tensor could not verify this turn. Try again shortly.',
                            code: 'basecode_usage_unavailable',
                        },
                        { status: 503 }
                    ),
                    { requestId }
                ),
            };
        }
        const access = tensorAccess.data as {
            allowed?: boolean;
            model_policy?: 'auto' | 'open_weight' | 'frontier' | 'custom';
            reason?: string;
            reset_at?: string;
        } | null;
        if (!access?.allowed) {
            const refusal = describeTensorRefusal(access?.reason);
            waitUntil(
                logGatewayRefusal({
                    apiKeyId: keyData.id,
                    clientIp,
                    countryCode,
                    endpoint: req.nextUrl.pathname,
                    errorMessage: `${refusal.error}: ${access?.reason ?? 'unknown'}`,
                    organizationId: project.organization_id,
                    projectId: keyData.project_id,
                    requestId,
                    startTime,
                    status: refusal.status === 429 ? 'rate_limited' : 'blocked',
                    supabase,
                    environment: keyData.environment ?? undefined,
                })
            );
            return {
                success: false,
                response: addGatewayHeaders(
                    NextResponse.json(
                        {
                            error: refusal.error,
                            message: refusal.message,
                            code: refusal.code,
                            reset_at: access?.reset_at ?? null,
                            ...(refusal.status === 429 ? { upgrade_url: '/tensor' } : {}),
                        },
                        { status: refusal.status }
                    ),
                    { requestId }
                ),
            };
        }
    }

    const zeroBalanceByok = shouldEnforceCredits && isCreditBalanceExhausted(creditsBalance)
        ? await timed('auth_byok', mayProceedOnEmptyWallet({
            req,
            supabase,
            projectId: project.id,
            organizationId,
            defaultModel: project.default_model,
            agentId: keyData.agent_id,
            tier,
        }))
        : false;

    if (shouldEnforceCredits && isCreditBalanceExhausted(creditsBalance) && !zeroBalanceByok && isMeteredGatewayRequest(req.method, route)) {
        // Zero balance blocks only calls that would spend managed-model money.
        // Control-plane reads (and other non-metered calls) neither consume
        // credits nor require them — blocking agent bootstrap over pennies
        // breaks agents for no revenue protection. Rate limits still apply.
        // A zero-balance refusal used to return before any log was written, so an
        // org that ran out of credits saw failing requests and an idle console.
        // Record the refusal like every other pre-provider denial.
        const { isSpendingCapReached } = await import('@/lib/billing/spending-cap');
        const capReached = await isSpendingCapReached(organizationId);
        waitUntil(
            logGatewayRefusal({
                apiKeyId: keyData.id,
                clientIp,
                countryCode,
                endpoint: route,
                errorMessage: capReached ? 'Spending cap reached' : 'Credit balance exhausted',
                organizationId,
                projectId: project.id,
                requestId,
                startTime,
                status: 'blocked',
                supabase,
                environment: keyData.environment ?? undefined,
            })
        );
        // The organization's own monthly cap, not its balance, is what stopped it: say so.
        if (capReached) {
            return {
                success: false,
                response: addGatewayHeaders(
                    NextResponse.json(
                        {
                            error: 'Spending cap reached',
                            message: "Your organization has reached the monthly spending cap it set. Paid calls resume when the cap is raised or the month ends. Calls on your own provider keys keep working.",
                            code: 'spending_cap_reached',
                            billing_url: '/billing',
                        },
                        { status: 403 }
                    ),
                    { requestId }
                ),
            };
        }
        // Someone with their own key gets this when the gateway found no key for
        // the provider their model runs on. Say which, or it reads as a billing bug.
        const managedCall = await describeManagedCall({ req, defaultModel: project.default_model });
        return {
            success: false,
            response: addGatewayHeaders(
                NextResponse.json(
                    {
                        error: 'Credit balance exhausted',
                        message: managedCall
                            ? `Your organization has run out of credits. ${managedCall.model} runs on ${managedCall.provider}, and this project has no active ${managedCall.provider} key of its own, so the call would use Cencori's. Add your ${managedCall.provider} key to this project, or top up to continue.`
                            : 'Your organization has run out of credits. Top up to continue.',
                        code: 'credit_balance_exhausted',
                        balance: 0,
                        top_up_url: '/billing',
                        ...(managedCall ? { model: managedCall.model, provider: managedCall.provider } : {}),
                    },
                    { status: 403 }
                ),
                { requestId }
            ),
        };
    }

    if (!rateLimitResult.allowed) {
        if (rateLimitResult.reason === 'backend_unavailable') {
            return {
                success: false,
                response: addGatewayHeaders(
                    NextResponse.json(
                        {
                            error: 'Rate limit unavailable',
                            message: 'Rate limiting backend is unavailable and fail-open mode is disabled.',
                            code: 'rate_limit_unavailable',
                        },
                        { status: 503 }
                    ),
                    { requestId, rateLimit: rateLimitResult }
                ),
            };
        }

        return {
            success: false,
            response: addGatewayHeaders(
                NextResponse.json(
                    {
                        error: 'Rate limit exceeded',
                        message: `${rateLimitResult.limit} requests per minute allowed. Try again shortly.`,
                        code: 'rate_limit_exceeded',
                        retry_after_ms: rateLimitResult.reset - Date.now(),
                    },
                    { status: 429, headers: { 'Retry-After': String(Math.max(1, Math.round((rateLimitResult.reset - Date.now()) / 1000))) } }
                ),
                { requestId, rateLimit: rateLimitResult }
            ),
        };
    }

    if (!spendCapResult.allowed && !fullySponsoredKey) {
        return {
            success: false,
            response: addGatewayHeaders(
                NextResponse.json(
                    {
                        error: 'Spend cap reached',
                        message: spendCapResult.reason || 'Monthly spend cap has been reached.',
                        code: 'spend_cap_reached',
                        spend: {
                            current: spendCapResult.status.currentSpend,
                            cap: spendCapResult.status.spendCap,
                        },
                        upgrade_url: '/billing'
                    },
                    { status: 402 }
                ),
                { requestId }
            ),
        };
    }

    // ── Build context ──
    rememberZeroRetention(project.id, project.zero_data_retention === true);
    const context: GatewayContext = {
        supabase,
        projectId: project.id,
        organizationId,
        apiKeyId: keyData.id,
        tensorUserId,
        tensorTurnKey: proxiedTensor?.turnKey ?? null,
        tensorModelPolicy:
            tensorUserId
                ? ((tensorAccess.data as { model_policy?: GatewayContext['tensorModelPolicy'] } | null)
                    ?.model_policy ?? null)
                : null,
        allowedModels,
        sponsoredModels,
        fullySponsoredKey,
        environment: keyData.environment || 'production',
        keyType: keyData.key_type || 'secret',
        tier,
        requestId,
        startTime,
        clientIp,
        countryCode,
        projectName: project.name,
        defaultModel: project.default_model,
        defaultProvider: project.default_provider,
        // Tensor's own calls are paid from the Tensor user's allowance and credits (lib/tensor-entitlement.ts),
        // never charged as a project's customer: under the customer plans (9400) every Tensor
        // user fell under the product project's default plan and every answer was refused.
        endUserBillingEnabled: Boolean(project.end_user_billing_enabled) && !tensorUserId,
        route,
        agentId: (keyData.agent_id as string | null | undefined) ?? null,
        rateLimit: {
            status: rateLimitResult.status,
            limit: rateLimitResult.limit,
            remaining: rateLimitResult.remaining,
            reset: rateLimitResult.reset,
        },
    };

    logGatewayEvent('gateway.validation', {
        requestId,
        route,
        projectId: project.id,
        rateLimit: {
            status: rateLimitResult.status,
        },
    });

    // ── Passive Queue Drain (Vercel Free Plan Workaround) ──
    // Every ~20 requests (5% probability), trigger a background drain of the usage queue.
    // This ensures logs are processed without needing a paid Cron job.
    if (Math.random() < 0.05) {
        waitUntil(processUsageQueue(50).catch(err => {
            console.error('[Gateway] Failed to drain usage queue:', err);
        }));
    }

    return { success: true, context };
}

// ──────────────────────────────────────────────
// Response Headers
// ──────────────────────────────────────────────

interface HeaderOptions {
    requestId: string;
    rateLimit?: {
        limit: number;
        remaining: number;
        reset: number;
    };
}

/**
 * Add standard gateway headers to every response:
 * request ID, rate limit info, and CORS.
 */
/**
 * cencori.com sits behind Cloudflare, which replaces the body of any 502 or
 * 504 from the app with its own "Error code: 502" page. Our JSON error (what
 * actually went wrong upstream) never reached the caller: a failed agent
 * version test, a dead source URL or an unhealthy provider all looked like a
 * Cencori outage. Send those as 503, which passes through with its body, and
 * keep the original code in X-Cencori-Upstream-Status.
 */
function passableStatus(response: NextResponse): NextResponse {
    if (response.status !== 502 && response.status !== 504) return response;
    const headers = new Headers(response.headers);
    headers.set('X-Cencori-Upstream-Status', String(response.status));
    return new NextResponse(response.body, { status: 503, statusText: 'Service Unavailable', headers });
}

export function addGatewayHeaders(response: NextResponse, options: HeaderOptions): NextResponse {
    response = passableStatus(response);
    // Request ID
    response.headers.set('X-Request-Id', options.requestId);
    setRetentionHeaders(response.headers, takeRetentionNotice(options.requestId));

    // Rate limit headers
    if (options.rateLimit) {
        response.headers.set('X-RateLimit-Limit', String(options.rateLimit.limit));
        response.headers.set('X-RateLimit-Remaining', String(options.rateLimit.remaining));
        response.headers.set('X-RateLimit-Reset', String(options.rateLimit.reset));
    }

    // CORS headers
    response.headers.set('Access-Control-Allow-Origin', '*');
    response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    response.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, Cencori-Api-Key, CENCORI_API_KEY, X-Agent-ID, X-Skip-Cache, X-Public-Playground, X-Playground-Project-ID, X-Playground-Environment, X-Cencori-User-IP, X-Cencori-User-Country, X-Cencori-Prompt, X-Cencori-Prompt-Vars, ' + REQUEST_TAG_HEADERS.join(', '));
    response.headers.set('Access-Control-Expose-Headers', 'X-Request-Id, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, X-Cache, X-Cencori-Cache, X-Cache-Similarity, X-Cencori-Upstream-Status, X-Cencori-Data-Retention, X-Cencori-Data-Retention-Warning');

    return response;
}

/**
 * Create a standard OPTIONS response for CORS preflight.
 */
export function handleCorsPreFlight(): NextResponse {
    const response = new NextResponse(null, { status: 204 });
    response.headers.set('Access-Control-Allow-Origin', '*');
    response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    response.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, Cencori-Api-Key, CENCORI_API_KEY, X-Agent-ID, X-Skip-Cache, X-Public-Playground, X-Playground-Project-ID, X-Playground-Environment, X-Cencori-User-IP, X-Cencori-User-Country, X-Cencori-Prompt, X-Cencori-Prompt-Vars, ' + REQUEST_TAG_HEADERS.join(', '));
    response.headers.set('Access-Control-Max-Age', '86400');
    return response;
}

// ──────────────────────────────────────────────
// Logging
// ──────────────────────────────────────────────

const TOKEN_BUCKET_COLUMNS = ['cache_read_tokens', 'cache_write_tokens', 'uncached_prompt_tokens'] as const;

/**
 * The per-bucket token counts usage exports price from.
 *
 * A request that reports no cache activity spent its whole prompt at the input rate, so its
 * uncached count is simply `promptTokens`. A request that does report cache activity has to say
 * how much was uncached, because `promptTokens` cannot be split after the fact (see
 * `TokenUsage.uncachedPromptTokens`); when it does not, the column stays NULL — unknown — rather
 * than a guess that would price cached tokens at the input rate.
 */
export function tokenBucketColumns(params: Pick<LogRequestParams,
    'promptTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'uncachedPromptTokens'>): Record<string, number | null> {
    const count = (value: number | undefined): number | null =>
        value === undefined || !Number.isFinite(value) ? null : Math.max(0, Math.round(value));
    const cacheReadTokens = count(params.cacheReadTokens);
    const cacheWriteTokens = count(params.cacheWriteTokens);
    const reportsCache = cacheReadTokens !== null || cacheWriteTokens !== null;
    const uncachedPromptTokens = count(params.uncachedPromptTokens)
        ?? (reportsCache ? null : Math.max(0, params.promptTokens || 0));

    return {
        cache_read_tokens: cacheReadTokens,
        cache_write_tokens: cacheWriteTokens,
        uncached_prompt_tokens: uncachedPromptTokens,
    };
}

function isMissingBucketColumnError(error: { message?: string; code?: string }): boolean {
    const message = error.message ?? '';
    return TOKEN_BUCKET_COLUMNS.some((column) => message.includes(column))
        && (error.code === 'PGRST204' || /column/i.test(message));
}

let bucketColumnsWarned = false;
function warnBucketColumnsMissingOnce(message: string): void {
    if (bucketColumnsWarned) return;
    bucketColumnsWarned = true;
    console.warn(`[Gateway] ai_requests token-bucket columns are missing; logging without them until the migration is applied: ${message}`);
}

/**
 * Why a request was or wasn't charged, stored on its row as
 * metadata.billing_mode so total AI spend can include BYOK calls
 * (Cencori charges nothing for them, but the customer's provider does).
 * Sponsored calls are paid by the key's sponsor and never count as the
 * customer's spend.
 */
export function requestBillingMode(
    context: Pick<GatewayContext, 'sponsoredModels' | 'fullySponsoredKey'>,
    params: Pick<LogRequestParams, 'model' | 'providerCostUsd' | 'cencoriChargeUsd' | 'costUsd'>,
): 'standard' | 'byok' | 'sponsored' | 'free' {
    if ((params.cencoriChargeUsd ?? params.costUsd ?? 0) > 0) return 'standard';
    const model = (params.model || '').trim().toLowerCase();
    const sponsored = context.fullySponsoredKey
        || (!!model && (context.sponsoredModels ?? []).some((m) => m.trim().toLowerCase() === model));
    if (sponsored) return 'sponsored';
    return (params.providerCostUsd || 0) > 0 ? 'byok' : 'free';
}

/**
 * Log a request to the ai_requests table with full cost tracking.
 * Returns the inserted row id (used by post-success hooks),
 * or null when the insert fails — logging must never throw.
 */
export async function logGatewayRequest(context: GatewayContext, params: LogRequestParams): Promise<string | null> {
    const latencyMs = Date.now() - context.startTime;

    // The usage charge that follows goes on the bill under this call's meter and model.
    const tokens = params.totalTokens ?? ((params.promptTokens ?? 0) + (params.completionTokens ?? 0));
    context.billingUsage = {
        model: params.model || undefined,
        endpoint: params.endpoint || undefined,
        tokens: tokens > 0 ? tokens : undefined,
        mode: requestBillingMode(context, params),
    };

    // Immutable governance decision record (PRD M0.1/M0.2) — durable delivery
    // via waitUntil (survives past the response) with retry + dead-letter, so
    // the log is provably complete. Independent of the ai_requests insert;
    // never blocks or throws.
    waitUntil(recordGatewayGovernanceDecision(context, params));

    const noText = keepsNoText(context.projectId);
    settleRetentionNotice(context.requestId, retentionNotice(
        context.projectId, params.provider, params.model, requestBillingMode(context, params) === 'byok',
    ));
    try {
        const embeddedDims = params.embedded ?? context.embedded ?? {};
        const row: Record<string, unknown> = {
            project_id: context.projectId,
            api_key_id: context.apiKeyId,
            environment: context.environment === 'test' ? 'test' : 'production',
            endpoint: params.endpoint,
            model: params.model,
            provider: params.provider,
            status: params.status,
            prompt_tokens: params.promptTokens || 0,
            completion_tokens: params.completionTokens || 0,
            total_tokens: params.totalTokens || 0,
            cost_usd: params.costUsd || 0,
            provider_cost_usd: params.providerCostUsd || 0,
            cencori_charge_usd: params.cencoriChargeUsd || 0,
            markup_percentage: params.markupPercentage || 0,
            latency_ms: latencyMs,
            ip_address: context.clientIp,
            country_code: context.countryCode,
            end_user_id: params.endUserId || context.tags?.endUserId || null,
            // M3 embedded attribution (nullable; pre-M3 rows stay null).
            tenant_id: embeddedDims.tenantId ?? null,
            agent_id: embeddedDims.agentId ?? context.agentId ?? null,
            installation_id: embeddedDims.installationId ?? null,
            session_id: embeddedDims.sessionId ?? null,
            run_id: embeddedDims.runId ?? null,
            error_message: params.errorMessage,
            metadata: { ...requestTagMetadata(context.tags), ...(params.metadata || {}), billing_mode: requestBillingMode(context, params), ...(noText ? { zero_data_retention: true } : {}) },
            // request_payload is NOT NULL in the live schema — omitting it makes
            // the whole insert fail silently (see catch below), losing the log.
            request_payload: noText ? {} : params.requestPayload || {},
            response_payload: noText ? null : params.responsePayload,
            request_id: context.requestId,
            fallback_provider: params.fallbackProvider,
            fallback_model: params.fallbackModel,
        };
        // Only sent when the caller named a trace, so a database without the column
        // (database/brimble/4000_ai_requests_trace_id.sql) still takes every untagged row.
        if (context.tags?.traceId) row.trace_id = context.tags.traceId;
        const bucketColumns = tokenBucketColumns(params);

        let { data, error } = await context.supabase.from('ai_requests')
            .insert({ ...row, ...bucketColumns }).select('id').single();

        if (error && 'trace_id' in row && /trace_id/.test(error.message ?? '')) {
            console.warn(`[Gateway] ai_requests.trace_id is missing; logging ${context.requestId} without its trace: ${error.message}`);
            delete row.trace_id;
            ({ data, error } = await context.supabase.from('ai_requests')
                .insert({ ...row, ...bucketColumns }).select('id').single());
        }

        // The bucket columns arrive by migration (20261014_120000_costgraph_finops), and
        // migrations here are applied by hand. Until that has run, PostgREST rejects the whole row
        // over an unknown column — so drop the buckets and keep the billing row rather than lose it.
        if (error && isMissingBucketColumnError(error)) {
            warnBucketColumnsMissingOnce(error.message);
            ({ data, error } = await context.supabase.from('ai_requests')
                .insert(row).select('id').single());
        }

        // Reported, not swallowed. Only `data` used to be read here, so a rejected insert returned
        // null and said nothing — the catch below never fires for a PostgREST error, it only
        // catches a thrown one. That is how a whole class of logging loss stayed invisible: a
        // widened constraint or a new column is exactly the kind of thing that fails this way, and
        // the console simply showed fewer rows than requests.
        if (error) {
            console.error(
                `[Gateway] Log insert rejected for ${context.requestId}: ${error.message}`
            );
        }
        meterGatewayRowForEndUser(context, params, error ? null : data?.id ?? null);
        return error ? null : data?.id ?? null;
    } catch (error) {
        console.error(`[Gateway] Failed to log request ${context.requestId}:`, error);
        return null;
    }
}

const END_USER_BILLABLE_STATUSES = new Set<LogRequestParams['status']>(['success', 'success_fallback']);

/**
 * Bill a logged call to the project's customer, when the project charges its
 * customers (lib/end-user-billing.ts). The customer is the one the request was
 * checked for, else the row's own end user, else the X-Cencori-User-Id header.
 * The request's first row carries the plan's per-request flat fee; any further
 * rows (a memory search inside a chat turn) are billed at cost plus markup.
 */
function meterGatewayRowForEndUser(context: GatewayContext, params: LogRequestParams, rowId: string | null): void {
    if (!context.endUserBillingEnabled || !END_USER_BILLABLE_STATUSES.has(params.status)) return;
    const customer = (context.billedEndUserId || params.endUserId || context.tags?.endUserId || '').trim();
    if (!customer) return;
    const providerUsd = Number(params.providerCostUsd) || 0;
    const cencoriChargeUsd = Number(params.cencoriChargeUsd ?? params.costUsd) || 0;
    const prompt = params.promptTokens ?? 0;
    const completion = params.completionTokens ?? Math.max(0, (params.totalTokens ?? 0) - prompt);
    // The request's own call is the 'model' event (it carries the flat fee and
    // counts as a request); memory and knowledge lookups made for it are
    // side charges, whatever order they are logged in. Those log first: the
    // embedding row lands before the completion's.
    const sideCharge = /^(memory|knowledge)\//.test(params.endpoint ?? '');
    const first = !sideCharge && !context.endUserRequestMetered;
    if (!sideCharge) context.endUserRequestMetered = true;
    meterEndUser({
        projectId: context.projectId,
        externalUserId: customer,
        ref: rowId ? `req:${rowId}` : `req:${context.requestId}:${params.endpoint}:${params.model}:${prompt}:${completion}`,
        environment: context.environment,
        kind: first ? 'model' : 'platform',
        meter: params.endpoint,
        model: params.model,
        promptTokens: prompt,
        completionTokens: completion,
        providerCostUsd: providerUsd,
        costBasisUsd: resellerCostBasisUsd({ providerUsd, cencoriChargeUsd }),
    });
}

/**
 * What to tell a caller the entitlement check turned down, and why.
 *
 * Every reason except `concurrency_limit` used to be reported as "Tensor usage limit reached",
 * which sent people to the upgrade page over problems an upgrade cannot fix. `turn_not_reserved`
 * is the sharpest example: it means the request reached the gateway without the turn the client is
 * supposed to reserve first — a sequencing fault, and the one reason that carries no `reset_at`,
 * so the reply also claimed a reset that was null.
 */
/**
 * Record a request the gateway turned down before any provider saw it.
 *
 * Only successes were ever written, so every 401, 429 and 409 vanished: a key that stopped working
 * produced days of failing turns and a console showing nothing at all, which reads as "the gateway
 * is idle" rather than "every request is being refused". The refusal is the row that matters most,
 * because it is the one the user cannot otherwise see.
 *
 * No provider was called, so there are no tokens and no cost — the row exists to say a request
 * arrived, and why it went no further.
 */
async function logGatewayRefusal(params: {
    apiKeyId: string | null;
    clientIp: string;
    countryCode: string | null;
    endpoint: string;
    errorMessage: string;
    organizationId: string | null;
    projectId: string;
    requestId: string;
    startTime: number;
    status: 'blocked' | 'rate_limited';
    supabase: ReturnType<typeof createAdminClient>;
    environment?: string;
}): Promise<void> {
    try {
        const { error } = await params.supabase.from('ai_requests').insert({
            project_id: params.projectId,
            api_key_id: params.apiKeyId,
            environment: params.environment === 'test' ? 'test' : 'production',
            endpoint: params.endpoint,
            // Refusal happens before the body is read, so the model is genuinely not known yet.
            model: 'unknown',
            provider: 'cencori',
            status: params.status,
            prompt_tokens: 0,
            completion_tokens: 0,
            total_tokens: 0,
            cost_usd: 0,
            provider_cost_usd: 0,
            cencori_charge_usd: 0,
            markup_percentage: 0,
            latency_ms: Date.now() - params.startTime,
            ip_address: params.clientIp,
            country_code: params.countryCode,
            error_message: params.errorMessage,
            request_payload: {},
            request_id: params.requestId,
        });
        if (error) {
            console.error(`[Gateway] Refusal log rejected for ${params.requestId}: ${error.message}`);
        }
    } catch (error) {
        console.error(`[Gateway] Refusal log failed for ${params.requestId}:`, error);
    }
}

export function describeTensorRefusal(reason: string | undefined): {
    code: string;
    error: string;
    message: string;
    status: number;
} {
    switch (reason) {
        case 'concurrency_limit':
            return {
                code: 'basecode_concurrency_limit',
                error: 'Tensor turn already running',
                message: 'Finish the active Tensor turn before starting another.',
                status: 409,
            };
        case 'turn_not_reserved':
            return {
                code: 'basecode_turn_not_reserved',
                error: 'Tensor turn was not reserved',
                message:
                    'This request arrived without a reserved turn. Tensor reserves one before each '
                    + 'turn, so this usually means the request did not come from the app, or the app '
                    + 'is out of date.',
                status: 409,
            };
        case 'task_cost_limit':
            return {
                code: 'basecode_task_limit',
                error: 'Tensor task reached its size limit',
                message:
                    'This task has used all the model time one task gets on this plan. Start a new '
                    + 'task to continue, or move to a larger plan for longer tasks.',
                status: 429,
            };
        case 'account_missing':
            return {
                code: 'basecode_account_missing',
                error: 'Tensor account not found',
                message: 'This user has no Tensor billing account. Sign in to Tensor to create one.',
                status: 403,
            };
        case 'plan_unavailable':
            return {
                code: 'basecode_plan_unavailable',
                error: 'Tensor plan unavailable',
                message: 'The plan on this account is not currently enabled. Contact support.',
                status: 403,
            };
        default:
            // `task_limit`, `trial_limit`, `pass_budget_limit`, and anything a later migration
            // adds: the allowance itself is used up, which a new pass resolves.
            return {
                code: 'basecode_usage_limited',
                error: 'Tensor usage limit reached',
                message: 'This Tensor plan has been used up. Get a new pass to continue.',
                status: 429,
            };
    }
}

async function chargeCreditsForRequest(context: GatewayContext, costUsd?: number): Promise<void> {
    // Enterprise is handled by contract, a business plan by its monthly price;
    // everything else pays for managed usage.
    if (context.tier === 'enterprise' || context.businessPlanCovered) {
        return;
    }

    // Use the cost passed directly from the caller (avoids re-querying ai_requests)
    const amount = costUsd ?? 0;
    const usage = gatewayUsageRecord(context);
    if (!(amount > 0)) {
        // Calls on the customer's own keys, and free models, show on the breakdown at $0.
        if (context.billingUsage) {
            const { recordFreeUsage } = await import('@/lib/credits');
            await recordFreeUsage(context.organizationId, usage);
        }
        return;
    }

    // Idempotency: deduct_organization_credits inserts blindly, so a retried
    // request (or a double-fired logging path) would double-charge without
    // this reference pre-check.
    try {
        const { data: existingCharge } = await context.supabase
            .from('credit_transactions')
            .select('id')
            .eq('organization_id', context.organizationId)
            .eq('transaction_type', 'usage')
            .eq('reference_id', context.requestId)
            .maybeSingle();
        if (existingCharge?.id) {
            return;
        }
    } catch (error) {
        console.warn(`[Gateway] Charge idempotency check failed for ${context.requestId}:`, error);
    }

    const description = `Usage charge: ${usage.endpoint ?? 'API'}`;
    const charged = await deductCredits(context.organizationId, amount, description, context.requestId, usage);
    if (!charged) {
        console.warn(`[Gateway] Credit deduction failed for request ${context.requestId}. org=${context.organizationId} amount=${amount}`);
    }
}

/**
 * The meter a gateway call charges: from the endpoint it was logged under (or
 * its route), with its model and token count, project and API key. A context
 * built outside the API-key path (sessions, runs) carries no route; those are
 * model calls.
 */
export function gatewayUsageRecord(context: Pick<GatewayContext, 'route' | 'billingUsage' | 'projectId' | 'apiKeyId'>): UsageRecord {
    const used = context.billingUsage;
    const endpoint = used?.endpoint || context.route || '/v1/chat/completions';
    const base = usageForEndpoint(endpoint);
    const own = used?.mode === 'byok' ? ' · your key' : used?.mode === 'sponsored' ? ' · sponsored' : '';
    const quantity = base.unit === 'tokens' ? used?.tokens ?? 0 : 1;
    return usageForEndpoint(endpoint, {
        ...(used?.model ? { detail: `${used.model}${own}` } : base.detail ? { detail: `${base.detail}${own}` } : {}),
        project_id: context.projectId || undefined,
        api_key_id: context.apiKeyId || undefined,
        quantity,
    });
}

/**
 * Increment the monthly usage counter for the organization.
 * Called after a successful request.
 * @param costUsd - The cencori charge for this request (passed directly to avoid re-querying)
 */
export async function incrementUsage(context: GatewayContext, costUsd?: number): Promise<void> {
    try {
        // Update Redis spend counter for fast spend cap checks (fire-and-forget)
        if (costUsd && costUsd > 0) {
            const { incrementSpendCounter } = await import('@/lib/budgets');
            incrementSpendCounter(context.projectId, costUsd);
        }

        await chargeCreditsForRequest(context, costUsd);

        if (context.tensorUserId) {
            const costMicrousd = Math.max(0, Math.ceil((costUsd ?? 0) * 1_000_000));
            // The month's ceiling only holds if every call's cost reaches it, so a failed write is
            // tried again. Safe to repeat: a request is recorded once, by its id.
            let recorded: unknown = null;
            let tensorUsageError: unknown = null;
            for (let attempt = 0; attempt < 3; attempt += 1) {
                if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, attempt * 500));
                ({ data: recorded, error: tensorUsageError } = await context.supabase.rpc(
                    'basecode_record_gateway_usage',
                    {
                        p_user_id: context.tensorUserId,
                        p_gateway_request_id: context.requestId,
                        p_cost_microusd: costMicrousd,
                        ...(context.tensorTurnKey ? { p_turn_key: context.tensorTurnKey } : {}),
                    }
                ));
                if (!tensorUsageError) break;
            }
            if (tensorUsageError || recorded !== true) {
                console.error(
                    `[Gateway] Failed to record Tensor usage for request ${context.requestId}:`,
                    tensorUsageError ?? 'no active reservation'
                );
            }
        }

        // Try RPC first (atomic increment)
        const { error } = await context.supabase.rpc('increment_monthly_usage', {
            org_id: context.organizationId,
        });

        if (error) {
            // Fallback: read-then-write (less safe but works without RPC)
            const { data } = await context.supabase
                .from('organizations')
                .select('monthly_requests_used')
                .eq('id', context.organizationId)
                .single();

            if (data) {
                await context.supabase
                    .from('organizations')
                    .update({ monthly_requests_used: (data.monthly_requests_used || 0) + 1 })
                    .eq('id', context.organizationId);
            }
        }
    } catch (error) {
        console.error('[Gateway] Failed to increment usage:', error);
    }
}

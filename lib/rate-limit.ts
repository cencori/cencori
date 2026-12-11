import { createRedisClient, type RedisClient as Redis } from '@/lib/redis';
import {
    getGatewayFeatureFlags,
    incrementGatewayCounter,
    logGatewayEvent,
    serializeError,
} from '@/lib/gateway-reliability';

const RATE_LIMIT_WINDOW = 60; // 1 minute in seconds
const MAX_REQUESTS_PER_WINDOW = 60; // 60 requests per minute
/** Control-plane reads (status polls, event reads) get a roomier bucket. */
export const MAX_READ_REQUESTS_PER_WINDOW = 300; // 300 reads per minute
export const READ_BUCKET_SUFFIX = ':read';

/** Writes (model calls, turns, runs) a minute per project, by plan. Free keeps 60; paid plans get 300. */
const WRITE_REQUESTS_PER_WINDOW_BY_TIER: Record<string, number> = { pro: 300, team: 300, enterprise: 300 };

export function writeLimitForTier(tier: string | null | undefined): number {
    return WRITE_REQUESTS_PER_WINDOW_BY_TIER[tier ?? ''] ?? MAX_REQUESTS_PER_WINDOW;
}

/** Which quota bucket a request consumes. */
export type RateLimitTier = 'write' | 'read' | 'cancel_exempt';

/**
 * Route a request to its quota bucket. Cancellation is always exempt — the
 * corrective action for overload must never itself be blocked by overload.
 * Reads (polls) share a generous bucket so status checks cannot starve the
 * write budget that run creation draws from. Everything else is a write.
 */
export function classifyRateLimitTier(method: string, pathname: string): RateLimitTier {
    const normalized = pathname.toLowerCase();
    if (method.toUpperCase() === 'POST' && normalized.endsWith('/cancel')) return 'cancel_exempt';
    if (method.toUpperCase() === 'GET') return 'read';
    return 'write';
}

let redis: Redis | null | undefined;

function getRedisClient(): Redis | null {
    if (redis !== undefined) {
        return redis;
    }

    const url = process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;

    if (!url || !token) {
        redis = null;
        return redis;
    }

    redis = createRedisClient({ url, token });
    return redis;
}

export interface RateLimitResult {
    success: boolean;
    allowed: boolean;
    limit: number;
    remaining: number;
    reset: number; // Timestamp when the window resets
    status: 'ok' | 'skipped' | 'failed_open' | 'failed_closed';
    reason: 'allowed' | 'limit_exceeded' | 'disabled' | 'backend_unavailable' | 'exempt';
    errorMessage?: string;
}

export interface RateLimitBucketOptions {
    /** Override the per-minute allowance (default: writes, 60). */
    limit?: number;
    /** Key suffix for a separate bucket (e.g. ':read'). */
    keySuffix?: string;
}

export interface RateLimitTelemetryContext {
    requestId?: string;
    route?: string;
}

function fallbackResult(
    now: number,
    status: 'failed_open' | 'failed_closed',
    error: unknown,
    context?: RateLimitTelemetryContext,
    limit: number = MAX_REQUESTS_PER_WINDOW
): RateLimitResult {
    const flags = getGatewayFeatureFlags();
    const errorMessage = error instanceof Error ? error.message : String(error);

    incrementGatewayCounter('rate_limit.redis_unavailable', {
        requestId: context?.requestId,
        route: context?.route,
    });

    logGatewayEvent(
        'rate_limit.backend_unavailable',
        {
            requestId: context?.requestId,
            route: context?.route,
            rateLimit: {
                status,
                failOpen: flags.rateLimitFailOpen,
            },
            error: serializeError(error),
        },
        'warn'
    );

    return {
        success: status === 'failed_open',
        allowed: status === 'failed_open',
        limit,
        remaining: status === 'failed_open' ? limit : 0,
        reset: now + (RATE_LIMIT_WINDOW * 1000),
        status,
        reason: 'backend_unavailable',
        errorMessage,
    };
}

/**
 * Custom-keyed, custom-limit sliding window — used by policy-as-code rate_limit
 * rules (PRD M1). Same Redis backing as checkRateLimit but with a caller-supplied
 * key + limit + window. Fails open/closed per the gateway flag when Redis is down.
 */
export async function checkCustomRateLimit(
    key: string,
    limit: number,
    windowSeconds: number = RATE_LIMIT_WINDOW,
): Promise<{ allowed: boolean; remaining: number; reset: number }> {
    const now = Date.now();
    const flags = getGatewayFeatureFlags();
    if (!flags.rateLimitEnabled) {
        return { allowed: true, remaining: limit, reset: now + windowSeconds * 1000 };
    }
    const client = getRedisClient();
    if (!client) {
        return { allowed: flags.rateLimitFailOpen, remaining: flags.rateLimitFailOpen ? limit : 0, reset: now + windowSeconds * 1000 };
    }
    try {
        // Fixed window: the expiry is set once when the window opens and is
        // never refreshed — not even by rejected requests. Refreshing on every
        // hit (INCR + unconditional EXPIRE) turns the "1 minute" limit into an
        // indefinite block under sustained low-rate traffic.
        const redisKey = `policy_rate_limit:${key}`;
        const pipeline = client.pipeline();
        pipeline.incr(redisKey);
        pipeline.ttl(redisKey);
        const results = await pipeline.exec<[number, number]>();
        const requests = results[0];
        let ttl = results[1];
        if (requests === 1 || ttl < 0) {
            await client.expire(redisKey, windowSeconds);
            ttl = windowSeconds;
        }
        if (!(ttl > 0)) ttl = windowSeconds;
        return { allowed: requests <= limit, remaining: Math.max(0, limit - requests), reset: now + ttl * 1000 };
    } catch {
        return { allowed: flags.rateLimitFailOpen, remaining: 0, reset: now + windowSeconds * 1000 };
    }
}

/**
 * A fixed-window allowance counted in units (e.g. spans), not calls: reserves
 * `amount` and says how many of them fit. What did not fit stays counted, which
 * only matters once the window is already full.
 */
export async function reserveQuota(
    key: string,
    amount: number,
    limit: number,
    windowSeconds: number,
): Promise<{ granted: number; used: number; reset: number; available: boolean }> {
    const now = Date.now();
    const flags = getGatewayFeatureFlags();
    const open = { granted: amount, used: 0, reset: now + windowSeconds * 1000, available: false };
    if (!flags.rateLimitEnabled || amount <= 0) return { ...open, available: true };
    const client = getRedisClient();
    if (!client) return flags.rateLimitFailOpen ? open : { ...open, granted: 0 };
    try {
        const redisKey = `policy_quota:${key}`;
        const pipeline = client.pipeline();
        pipeline.incrby(redisKey, amount);
        pipeline.ttl(redisKey);
        const [total, ttlRaw] = await pipeline.exec<[number, number]>();
        let ttl = ttlRaw;
        if (total === amount || ttl < 0) {
            await client.expire(redisKey, windowSeconds);
            ttl = windowSeconds;
        }
        if (!(ttl > 0)) ttl = windowSeconds;
        const before = total - amount;
        return { granted: Math.max(0, Math.min(amount, limit - before)), used: Math.min(total, limit), reset: now + ttl * 1000, available: true };
    } catch {
        return flags.rateLimitFailOpen ? open : { ...open, granted: 0 };
    }
}

export async function checkRateLimit(
    projectId: string,
    context?: RateLimitTelemetryContext,
    bucket?: RateLimitBucketOptions
): Promise<RateLimitResult> {
    const limit = bucket?.limit ?? MAX_REQUESTS_PER_WINDOW;
    const key = `rate_limit:${projectId}${bucket?.keySuffix ?? ''}`;
    const now = Date.now();
    const flags = getGatewayFeatureFlags();

    if (!flags.rateLimitEnabled) {
        logGatewayEvent('rate_limit.disabled', {
            requestId: context?.requestId,
            route: context?.route,
            rateLimit: {
                status: 'skipped',
            },
        });

        return {
            success: true,
            allowed: true,
            limit,
            remaining: limit,
            reset: now + (RATE_LIMIT_WINDOW * 1000),
            status: 'skipped',
            reason: 'disabled',
        };
    }

    const client = getRedisClient();
    if (!client) {
        return fallbackResult(
            now,
            flags.rateLimitFailOpen ? 'failed_open' : 'failed_closed',
            new Error('Upstash Redis is not configured for rate limiting'),
            context,
            limit
        );
    }

    try {
        // Fixed window (see checkCustomRateLimit): expiry is set once when the
        // window opens. Rejected requests must not extend the block.
        const pipeline = client.pipeline();
        pipeline.incr(key);
        pipeline.ttl(key);
        const results = await pipeline.exec<[number, number]>();

        const requests = results[0];
        let ttl = results[1];
        if (requests === 1 || ttl < 0) {
            await client.expire(key, RATE_LIMIT_WINDOW);
            ttl = RATE_LIMIT_WINDOW;
        }
        if (!(ttl > 0)) ttl = RATE_LIMIT_WINDOW;

        const remaining = Math.max(0, limit - requests);
        const reset = now + (ttl * 1000);

        return {
            success: requests <= limit,
            allowed: requests <= limit,
            limit,
            remaining,
            reset,
            status: 'ok',
            reason: requests <= limit ? 'allowed' : 'limit_exceeded',
        };
    } catch (error) {
        return fallbackResult(
            now,
            flags.rateLimitFailOpen ? 'failed_open' : 'failed_closed',
            error,
            context
        );
    }
}

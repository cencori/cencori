/**
 * @vitest-environment node
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import crypto from 'crypto';

const mockGetCachedApiKeyConfig = vi.fn();
const mockSetCachedApiKeyConfig = vi.fn();
const mockCheckRateLimit = vi.fn();
const mockCheckSpendCap = vi.fn();
const mockGetCreditsBalance = vi.fn();
const mockSupabaseFrom = vi.fn();
const mockProcessUsageQueue = vi.fn();
const mockLoadProjectNetworkPolicy = vi.fn();

vi.mock('@vercel/functions', () => ({
    geolocation: vi.fn(() => ({})),
    ipAddress: vi.fn(() => '127.0.0.1'),
    waitUntil: vi.fn(),
}));

vi.mock('@/lib/config-cache', () => ({
    getCachedApiKeyConfig: (...args: unknown[]) => mockGetCachedApiKeyConfig(...args),
    setCachedApiKeyConfig: (...args: unknown[]) => mockSetCachedApiKeyConfig(...args),
    invalidateApiKeyCache: vi.fn(),
}));

vi.mock('@/lib/rate-limit', () => ({
    checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
    classifyRateLimitTier: (method: string, pathname: string) => {
        if (method.toUpperCase() === 'POST' && pathname.toLowerCase().endsWith('/cancel')) return 'cancel_exempt';
        if (method.toUpperCase() === 'GET') return 'read';
        return 'write';
    },
    MAX_READ_REQUESTS_PER_WINDOW: 300,
    READ_BUCKET_SUFFIX: ':read',
    writeLimitForTier: (tier: string) => (['pro', 'team', 'enterprise'].includes(tier) ? 300 : 60),
}));

vi.mock('@/lib/budgets', () => ({
    checkSpendCap: (...args: unknown[]) => mockCheckSpendCap(...args),
}));

vi.mock('@/lib/credits', () => ({
    deductCredits: vi.fn(),
    getCreditsBalance: (...args: unknown[]) => mockGetCreditsBalance(...args),
    getCreditsBalanceForGate: (...args: unknown[]) => mockGetCreditsBalance(...args),
    // Same rule as the real module: under a cent is out of credits.
    isCreditBalanceExhausted: (balance: number) => !(balance >= 0.01),
}));

vi.mock('@/lib/providers/custom-provider-routing', () => ({
    resolveCustomProviderForProject: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/queue', () => ({
    processUsageQueue: (...args: unknown[]) => mockProcessUsageQueue(...args),
}));

vi.mock('@/lib/networking/project-network-policy', () => ({
    loadProjectNetworkPolicy: (...args: unknown[]) => mockLoadProjectNetworkPolicy(...args),
    isProjectIngressAllowed: (
        policy: { accessMode: 'public' | 'restricted'; allowedCidrs: string[] },
        sourceIp: string | null
    ) => policy.accessMode === 'public' || (sourceIp === '127.0.0.1' && policy.allowedCidrs.includes('127.0.0.1/32')),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
    createAdminClient: vi.fn(() => ({
        from: (...args: unknown[]) => mockSupabaseFrom(...args),
    })),
}));

const mockSessionUser = vi.fn();
const mockSessionProject = vi.fn();

// The dashboard-session path: a signed-in user, no API key.
vi.mock('@/lib/supabaseServer', () => ({
    createServerClient: vi.fn(async () => ({
        from: () => ({ select: () => ({ eq: () => ({ single: async () => mockSessionProject() }) }) }),
    })),
}));

vi.mock('@/lib/auth/get-auth-user', () => ({
    getAuthUser: async () => ({ data: { user: mockSessionUser() } }),
}));

import { validateGatewayRequest } from '@/lib/gateway-middleware';

const TEST_API_KEY = 'cenc_live_test_key_abc123';

function buildKeyData(overrides?: {
    tier?: string;
    billingFrozen?: boolean;
    creditsBalance?: number;
    monthlyUsed?: number;
    keyType?: string;
    allowedDomains?: string[] | null;
    allowedModels?: string[] | null;
    sponsoredModels?: string[] | null;
}) {
    return {
        id: 'key-val-1',
        project_id: 'proj-val-1',
        environment: 'production',
        key_type: overrides?.keyType ?? 'secret',
        allowed_domains: overrides?.allowedDomains ?? null,
        allowed_models: overrides?.allowedModels ?? null,
        sponsored_models: overrides?.sponsoredModels ?? null,
        projects: {
            id: 'proj-val-1',
            name: 'Validation Project',
            organization_id: 'org-val-1',
            default_model: 'gpt-4o',
            default_provider: 'openai',
            end_user_billing_enabled: false,
            organizations: {
                id: 'org-val-1',
                subscription_tier: overrides?.tier ?? 'pro',
                monthly_requests_used: overrides?.monthlyUsed ?? 0,
                credits_balance: overrides?.creditsBalance ?? 100,
                billing_frozen: overrides?.billingFrozen ?? false,
            },
        },
    };
}

function authRequest(
    path: string,
    options?: { apiKey?: string | null; origin?: string }
): NextRequest {
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
    };
    if (options?.apiKey !== null) {
        headers.Authorization = `Bearer ${options?.apiKey ?? TEST_API_KEY}`;
    }
    if (options?.origin) {
        headers.origin = options.origin;
    }
    return new NextRequest(`http://localhost${path}`, { method: 'POST', headers });
}

describe('validateGatewayRequest', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockGetCachedApiKeyConfig.mockResolvedValue(null);
        mockGetCreditsBalance.mockResolvedValue(100);
        mockProcessUsageQueue.mockResolvedValue(0);
        mockLoadProjectNetworkPolicy.mockResolvedValue({ accessMode: 'public', allowedCidrs: [] });
        mockCheckRateLimit.mockResolvedValue({
            allowed: true,
            status: 'ok',
            limit: 60,
            remaining: 59,
            reset: Date.now() + 60_000,
        });
        mockCheckSpendCap.mockResolvedValue({
            allowed: true,
            status: { currentSpend: 0, spendCap: 1000 },
        });
        mockSupabaseFrom.mockImplementation((table: string) => {
            if (table === 'api_keys') {
                return {
                    select: () => ({
                        eq: () => ({
                            is: () => ({
                                single: async () => ({
                                    data: buildKeyData(),
                                    error: null,
                                }),
                            }),
                        }),
                    }),
                };
            }
            return {
                select: () => ({
                    eq: () => ({
                        single: async () => ({ data: null, error: null }),
                    }),
                }),
            };
        });
    });

    it('returns 401 when API key is missing', async () => {
        const result = await validateGatewayRequest(
            authRequest('/api/v1/chat/completions', { apiKey: null })
        );
        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.response.status).toBe(401);
            const body = await result.response.json();
            expect(body.error).toMatch(/Missing API key/i);
        }
    });

    describe('signed-in session without an API key', () => {
        function sessionProject(org: { credits?: number; tier?: string; frozen?: boolean }) {
            return {
                data: {
                    id: 'proj-session-1',
                    name: 'Session project',
                    organization_id: 'org-session-1',
                    default_model: null,
                    default_provider: null,
                    end_user_billing_enabled: false,
                    organizations: {
                        id: 'org-session-1',
                        subscription_tier: org.tier ?? 'free',
                        monthly_requests_used: 0,
                        credits_balance: org.credits ?? 0,
                        billing_frozen: org.frozen ?? false,
                    },
                },
                error: null,
            };
        }
        const sessionRequest = () => new NextRequest('http://localhost/api/ai/chat', {
            method: 'POST',
            headers: { 'x-playground-project-id': 'proj-session-1', 'content-type': 'application/json' },
            body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
        });

        beforeEach(() => {
            mockSessionUser.mockReturnValue({ id: 'user-session-1', email: 'someone@example.com' });
            // Any admin query chain (the logging-key lookup, refusal logs) ends in an empty result.
            const chain: Record<string, unknown> = new Proxy({}, {
                get: (_target, prop) => prop === 'then'
                    ? (resolve: (value: unknown) => void) => resolve({ data: null, error: null })
                    : () => chain,
            });
            mockSupabaseFrom.mockImplementation(() => chain);
        });

        it('refuses a zero-balance org on a metered call', async () => {
            mockSessionProject.mockReturnValue(sessionProject({ credits: 0 }));
            mockGetCreditsBalance.mockResolvedValue(0);
            const result = await validateGatewayRequest(sessionRequest());
            expect(result.success).toBe(false);
            if (!result.success) {
                expect(result.response.status).toBe(403);
                expect((await result.response.json()).code).toBe('credit_balance_exhausted');
            }
        });

        it('refuses a frozen org', async () => {
            mockSessionProject.mockReturnValue(sessionProject({ credits: 50, frozen: true }));
            const result = await validateGatewayRequest(sessionRequest());
            expect(result.success).toBe(false);
            if (!result.success) {
                expect(result.response.status).toBe(403);
                expect((await result.response.json()).code).toBe('billing_frozen');
            }
        });

        it('applies the project rate limit', async () => {
            mockSessionProject.mockReturnValue(sessionProject({ credits: 50 }));
            mockCheckRateLimit.mockResolvedValue({ allowed: false, status: 'limited', limit: 60, remaining: 0, reset: Date.now() + 60_000 });
            const result = await validateGatewayRequest(sessionRequest());
            expect(result.success).toBe(false);
            if (!result.success) expect(result.response.status).toBe(429);
            expect(mockCheckRateLimit).toHaveBeenCalledWith('proj-session-1', expect.anything(), expect.objectContaining({ limit: expect.any(Number) }));
        });
    });

    it('rejects keyless public-playground requests, whatever IP header they send', async () => {
        const result = await validateGatewayRequest(
            new NextRequest('http://localhost/api/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'x-public-playground': 'true',
                    'x-playground-project-id': process.env.NEXT_PUBLIC_DEMO_PROJECT_ID ?? 'demo-project',
                    'x-cencori-user-ip': '203.0.113.7',
                },
            })
        );
        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.response.status).toBe(403);
            const body = await result.response.json();
            expect(body.code).toBe('public_playground_closed');
        }
        expect(mockSupabaseFrom).not.toHaveBeenCalled();
        expect(mockCheckRateLimit).not.toHaveBeenCalled();
    });

    /**
     * `is` is the live-key lookup; `not` is the second one, which asks whether the same hash
     * belongs to a key that was revoked. `revoked` decides what that second lookup finds.
     */
    function mockApiKeyLookup(revoked: Record<string, unknown> | null) {
        mockSupabaseFrom.mockImplementation((table: string) => {
            if (table === 'api_keys') {
                return {
                    select: () => ({
                        eq: () => ({
                            is: () => ({
                                single: async () => ({ data: null, error: { code: 'PGRST116' } }),
                            }),
                            not: () => ({ maybeSingle: async () => ({ data: revoked, error: null }) }),
                        }),
                    }),
                };
            }
            return { select: () => ({ eq: () => ({ single: async () => ({ data: null, error: null }) }) }) };
        });
    }

    it('returns 401 for unknown key hash', async () => {
        mockApiKeyLookup(null);

        const result = await validateGatewayRequest(authRequest('/api/ai/chat'));
        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.response.status).toBe(401);
            expect((await result.response.json()).code).toBe('invalid_api_key');
        }
    });

    /**
     * Tensor supersedes its desktop key on every sign-in, so signing in on a second machine
     * retires the first one's key. The first machine then repeats a request that can never succeed,
     * and "Invalid API key" tells it nothing about why or what to do.
     */
    it('says a revoked key was revoked, rather than invalid', async () => {
        mockApiKeyLookup({
            id: 'key-revoked-1',
            project_id: 'proj-val-1',
            projects: { organization_id: 'org-val-1' },
        });

        const result = await validateGatewayRequest(authRequest('/api/ai/chat'));
        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.response.status).toBe(401);
            const body = await result.response.json();
            expect(body.code).toBe('revoked_api_key');
            expect(body.message).toMatch(/sign(ing)? in.*again/i);
        }
    });

    it('returns success context for valid secret key', async () => {
        const result = await validateGatewayRequest(authRequest('/api/v1/chat/completions'));
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.context.projectId).toBe('proj-val-1');
            expect(result.context.organizationId).toBe('org-val-1');
            expect(result.context.tier).toBe('pro');
            expect(result.context.apiKeyId).toBe('key-val-1');

            const keyHash = crypto.createHash('sha256').update(TEST_API_KEY).digest('hex');
            expect(mockSupabaseFrom).toHaveBeenCalledWith('api_keys');
            expect(mockGetCachedApiKeyConfig).toHaveBeenCalledWith(keyHash);
        }
    });

    it('returns 403 when billing is frozen', async () => {
        mockSupabaseFrom.mockImplementation((table: string) => {
            if (table === 'api_keys') {
                return {
                    select: () => ({
                        eq: () => ({
                            is: () => ({
                                single: async () => ({
                                    data: buildKeyData({ billingFrozen: true }),
                                    error: null,
                                }),
                            }),
                        }),
                    }),
                };
            }
            return { select: () => ({ eq: () => ({ single: async () => ({ data: null, error: null }) }) }) };
        });

        const result = await validateGatewayRequest(authRequest('/api/ai/chat'));
        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.response.status).toBe(403);
            const body = await result.response.json();
            expect(body.error).toMatch(/frozen/i);
        }
    });

    it('bypasses customer billing gates for an Atlas-only sponsored key', async () => {
        const model = 'maximo:maximo-atlas-1.1';
        mockGetCachedApiKeyConfig.mockResolvedValue({
            data: buildKeyData({
                billingFrozen: true,
                creditsBalance: 0,
                monthlyUsed: 10000,
                allowedModels: [model],
                sponsoredModels: [model],
            }),
            fromCache: true,
        });
        mockCheckSpendCap.mockResolvedValue({
            allowed: false,
            reason: 'cap reached',
            status: { currentSpend: 1000, spendCap: 1000 },
        });

        const result = await validateGatewayRequest(authRequest('/api/v1/chat/completions'));

        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.context.fullySponsoredKey).toBe(true);
            expect(result.context.allowedModels).toEqual([model]);
            expect(result.context.sponsoredModels).toEqual([model]);
        }
    });

    it('returns 403 when the request source is outside the project allowlist', async () => {
        mockLoadProjectNetworkPolicy.mockResolvedValue({
            accessMode: 'restricted',
            allowedCidrs: ['203.0.113.0/24'],
        });

        const result = await validateGatewayRequest(authRequest('/api/v1/chat/completions'));
        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.response.status).toBe(403);
            const body = await result.response.json();
            expect(body.code).toBe('network_access_denied');
        }
    });

    it('returns 403 when pro org has no credits', async () => {
        mockGetCreditsBalance.mockResolvedValue(0);
        mockSupabaseFrom.mockImplementation((table: string) => {
            if (table === 'api_keys') {
                return {
                    select: () => ({
                        eq: () => ({
                            is: () => ({
                                single: async () => ({
                                    data: buildKeyData({ tier: 'pro', creditsBalance: 0 }),
                                    error: null,
                                }),
                            }),
                        }),
                    }),
                };
            }
            return { select: () => ({ eq: () => ({ single: async () => ({ data: null, error: null }) }) }) };
        });

        const result = await validateGatewayRequest(authRequest('/api/v1/chat/completions'));
        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.response.status).toBe(403);
        }
    });

        it('requires prepaid credits for free-tier managed inference but not control-plane writes', async () => {

        mockGetCreditsBalance.mockResolvedValue(0);
        mockGetCachedApiKeyConfig.mockResolvedValue({
            data: buildKeyData({ tier: 'free', creditsBalance: 0 }),
            fromCache: true,
        });

        const inference = await validateGatewayRequest(authRequest('/api/ai/chat'));
        expect(inference.success).toBe(false);
        if (!inference.success) {
            expect(inference.response.status).toBe(403);
            expect((await inference.response.json()).code).toBe('credit_balance_exhausted');
        }

        const controlPlane = await validateGatewayRequest(authRequest('/api/v1/agents'));
        expect(controlPlane.success).toBe(true);
    });

    it('lets a zero-balance pro org through on control-plane reads while metered writes still 403', async () => {
        mockGetCreditsBalance.mockResolvedValue(0);
        mockSupabaseFrom.mockImplementation((table: string) => {
            if (table === 'api_keys') {
                return {
                    select: () => ({
                        eq: () => ({
                            is: () => ({
                                single: async () => ({
                                    data: buildKeyData({ tier: 'pro', creditsBalance: 0 }),
                                    error: null,
                                }),
                            }),
                        }),
                    }),
                };
            }
            return { select: () => ({ eq: () => ({ single: async () => ({ data: null, error: null }) }) }) };
        });

        const read = await validateGatewayRequest(
            new NextRequest('http://localhost/api/v1/agent-installations', {
                method: 'GET',
                headers: { Authorization: `Bearer ${TEST_API_KEY}` },
            })
        );
        expect(read.success).toBe(true);

        // Memory is part of a paid plan's price, so it needs no credits.
        const memory = await validateGatewayRequest(authRequest('/api/v1/memory/remember'));
        expect(memory.success).toBe(true);

        const write = await validateGatewayRequest(authRequest('/api/ai/embeddings'));
        expect(write.success).toBe(false);
        if (!write.success) {
            expect(write.response.status).toBe(403);
            expect((await write.response.json()).code).toBe('credit_balance_exhausted');
        }
    });

    it('does not trust an API-key cache entry with an old positive wallet balance', async () => {
        mockGetCachedApiKeyConfig.mockResolvedValue({
            data: buildKeyData({ tier: 'free', creditsBalance: 100 }),
            fromCache: true,
        });
        mockGetCreditsBalance.mockResolvedValue(0);

        const result = await validateGatewayRequest(authRequest('/api/ai/chat'));
        expect(result.success).toBe(false);
        if (!result.success) {
            expect((await result.response.json()).code).toBe('credit_balance_exhausted');
        }
        expect(mockGetCreditsBalance).toHaveBeenCalledWith('org-val-1');
    });

    it('allows a zero-balance free-tier request with the selected active BYOK key', async () => {
        mockGetCreditsBalance.mockResolvedValue(0);
        mockGetCachedApiKeyConfig.mockResolvedValue({
            data: buildKeyData({ tier: 'free', creditsBalance: 0 }),
            fromCache: true,
        });
        mockSupabaseFrom.mockImplementation((table: string) => {
            if (table === 'provider_keys') {
                return {
                    select: () => ({
                        eq: () => ({ eq: () => ({
                            maybeSingle: async () => ({
                                data: { encrypted_key: 'encrypted', is_active: true },
                                error: null,
                            }),
                        }) }),
                    }),
                };
            }
            return { select: () => ({ eq: () => ({ single: async () => ({ data: null, error: null }) }) }) };
        });

        const request = new NextRequest('http://localhost/api/ai/chat', {
            method: 'POST',
            headers: { Authorization: `Bearer ${TEST_API_KEY}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'gpt-4o', messages: [] }),
        });
        expect((await validateGatewayRequest(request)).success).toBe(true);
    });

    it('serves a free org far past the old monthly ceiling', async () => {
        // This used to assert a 429 at 10,000 requests. No tier has a request
        // ceiling now: a free org 500x past the old free limit is served, and
        // only spend-based gates (credits, billing_frozen, spend caps) refuse.
        mockSupabaseFrom.mockImplementation((table: string) => {
            if (table === 'api_keys') {
                return {
                    select: () => ({
                        eq: () => ({
                            is: () => ({
                                single: async () => ({
                                    data: buildKeyData({ monthlyUsed: 500_000 }),
                                    error: null,
                                }),
                            }),
                        }),
                    }),
                };
            }
            return { select: () => ({ eq: () => ({ single: async () => ({ data: null, error: null }) }) }) };
        });

        const result = await validateGatewayRequest(authRequest('/api/ai/chat'));
        expect(result.success).toBe(true);
    });

    it('returns 403 for publishable key on disallowed origin', async () => {
        mockSupabaseFrom.mockImplementation((table: string) => {
            if (table === 'api_keys') {
                return {
                    select: () => ({
                        eq: () => ({
                            is: () => ({
                                single: async () => ({
                                    data: buildKeyData({
                                        keyType: 'publishable',
                                        allowedDomains: ['allowed.example.com'],
                                    }),
                                    error: null,
                                }),
                            }),
                        }),
                    }),
                };
            }
            return { select: () => ({ eq: () => ({ single: async () => ({ data: null, error: null }) }) }) };
        });

        const result = await validateGatewayRequest(
            authRequest('/api/v1/chat/completions', { origin: 'https://evil.example.com' })
        );
        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.response.status).toBe(403);
            const body = await result.response.json();
            expect(body.error).toMatch(/Domain not allowed/i);
        }
    });

    it('uses cached API key without hitting Supabase', async () => {
        const keyData = buildKeyData();
        mockGetCachedApiKeyConfig.mockResolvedValue({ data: keyData });

        const result = await validateGatewayRequest(authRequest('/api/ai/chat'));
        expect(result.success).toBe(true);
        expect(mockSupabaseFrom).not.toHaveBeenCalledWith('api_keys');
    });
});

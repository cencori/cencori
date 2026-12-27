// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mapProviderErrorToHttpResponse } from '@/lib/gateway-reliability';
import { normalizeProviderError, ProviderCreditsError, RateLimitError } from '../errors';
import { openAICaller } from '../managed-openai';

describe('openAICaller', () => {
    beforeEach(() => {
        vi.stubEnv('AI_GATEWAY_API_KEY', 'vercel-key');
        vi.stubEnv('OPENAI_API_KEY', 'openai-key');
    });
    afterEach(() => vi.unstubAllEnvs());

    it("sends a customer's own key straight to OpenAI, never to Vercel", () => {
        const caller = openAICaller('customer-key')!;
        expect(caller.client.apiKey).toBe('customer-key');
        expect(caller.client.baseURL).toBe('https://api.openai.com/v1');
        expect(caller.upstreamModel('text-embedding-3-small')).toBe('text-embedding-3-small');
    });

    it("runs calls on Cencori's account through Vercel, under its name for the model", () => {
        const caller = openAICaller(null)!;
        expect(caller.client.apiKey).toBe('vercel-key');
        expect(caller.client.baseURL).toBe('https://ai-gateway.vercel.sh/v1');
        expect(caller.upstreamModel('gpt-image-2')).toBe('openai/gpt-image-2');
    });

    it("falls back to Cencori's OpenAI key, then to nothing", () => {
        vi.stubEnv('AI_GATEWAY_API_KEY', '');
        expect(openAICaller(undefined)!.client.apiKey).toBe('openai-key');
        vi.stubEnv('OPENAI_API_KEY', '');
        expect(openAICaller(undefined)).toBeNull();
    });
});

describe('an account that is out of credits', () => {
    const outOfCredits = new Error('429 You have no credits remaining. Add credits to continue using the API at https://platform.openai.com/settings/organization/billing/.');

    it('is not reported to the customer as a rate limit', () => {
        const failure = mapProviderErrorToHttpResponse(outOfCredits, 'openai', 'text-embedding-3-small');
        expect(failure).toMatchObject({ status: 503, error: 'provider_out_of_credits', provider: 'openai' });
        expect(failure.message).toContain('out of credits');
    });

    it('still fails over the way a rate limit does', () => {
        const error = normalizeProviderError('openai', outOfCredits);
        expect(error).toBeInstanceOf(ProviderCreditsError);
        expect(error).toBeInstanceOf(RateLimitError);
        expect(error.retryable).toBe(true);
    });

    it('leaves real rate limits alone', () => {
        const failure = mapProviderErrorToHttpResponse(new Error('429 Too Many Requests'), 'openai', 'gpt-4o');
        expect(failure).toMatchObject({ status: 429, error: 'provider_rate_limited' });
    });
});

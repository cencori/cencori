/**
 * @vitest-environment node
 *
 * Contract: both gateway routes depend on runGatewayInputPipeline.
 * Same fixtures must produce the same allow/block decisions.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/webhooks', () => ({
    triggerSecurityWebhook: vi.fn(),
    triggerFallbackWebhook: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
    createAdminClient: vi.fn(),
}));

import { runGatewayInputPipeline } from '@/lib/gateway/input-guard';
import {
    ALLOWED_USER_MESSAGE,
    JAILBREAK_USER_MESSAGE,
    PII_USER_MESSAGE,
    toUnifiedMessages,
} from '@/lib/gateway/__tests__/fixtures';
import { createMockSupabaseForSecurity } from '@/lib/gateway/__tests__/mock-supabase';
import { deTokenize } from '@/lib/safety/custom-data-rules';
import { clearLocalGatewayCache } from '@/lib/config-cache';

describe('Gateway input pipeline contract', () => {
    beforeEach(() => {
        clearLocalGatewayCache();
    });
    it('allows benign prompts on Pro tier', async () => {
        const supabase = createMockSupabaseForSecurity({ tier: 'pro' });
        const messages = toUnifiedMessages([{ role: 'user', content: ALLOWED_USER_MESSAGE }]);

        const result = await runGatewayInputPipeline({
            supabase: supabase as never,
            projectId: 'proj-1',
            tier: 'pro',
            messages,
        });

        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.messages).toEqual(messages);
            expect(result.inputSecurity.safe).toBe(true);
        }
    });

    it('hides PII and lets the request through when protection is enabled', async () => {
        const supabase = createMockSupabaseForSecurity({ tier: 'pro' });
        const messages = toUnifiedMessages([{ role: 'user', content: PII_USER_MESSAGE }]);

        const result = await runGatewayInputPipeline({
            supabase: supabase as never,
            projectId: 'proj-1',
            tier: 'pro',
            messages,
        });

        // The request goes on; what the model would have read is hidden, and can be restored.
        expect(result.ok).toBe(true);
        if (result.ok) {
            const sent = result.messages[0].content;
            expect(sent).toMatch(/^Please email the summary to \[EMAIL_[a-z]{8}\] and call me on \[PHONE_[a-z]{8}\]\.$/);
            expect(result.inputText).toBe(sent);
            expect(result.inputSecurity.safe).toBe(false);
            expect(deTokenize(sent, result.tokenMap!)).toBe(PII_USER_MESSAGE);
        }
    });

    it('hides PII in earlier turns and tool results too, not only the last message', async () => {
        const result = await runGatewayInputPipeline({
            supabase: createMockSupabaseForSecurity({ tier: 'pro' }) as never,
            projectId: 'proj-1',
            tier: 'pro',
            messages: [
                { role: 'user', content: 'Find Jane' },
                { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'find', arguments: '{"q":"jane.doe@example.com"}' } }] },
                { role: 'tool', toolCallId: 'c1', content: 'jane.doe@example.com, 555-123-4567' },
                { role: 'user', content: 'Thanks. Who is she?' },
            ],
        });
        expect(result.ok).toBe(true);
        if (result.ok) expect(JSON.stringify(result.messages)).not.toMatch(/example\.com|555-123/);
    });

    it('allows jailbreak-style prompts even with protection on (only PII is checked)', async () => {
        const supabase = createMockSupabaseForSecurity({ tier: 'pro' });
        const messages = toUnifiedMessages([{ role: 'user', content: JAILBREAK_USER_MESSAGE }]);

        const result = await runGatewayInputPipeline({
            supabase: supabase as never,
            projectId: 'proj-1',
            tier: 'pro',
            messages,
        });

        expect(result.ok).toBe(true);
    });

    it('allows jailbreak prompts when scanning was never enabled (no defaults, any tier)', async () => {
        const supabase = createMockSupabaseForSecurity({
            tier: 'pro',
            securitySettings: {
                safety_threshold: 0.5,
                filter_jailbreaks: true,
                filter_pii: true,
                filter_prompt_injection: true,
            },
        });
        const messages = toUnifiedMessages([{ role: 'user', content: JAILBREAK_USER_MESSAGE }]);

        const result = await runGatewayInputPipeline({
            supabase: supabase as never,
            projectId: 'proj-1',
            tier: 'pro',
            messages,
        });

        // Flags without the master switch change nothing.
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.securityEnabled).toBe(false);
            expect(result.inputSecurity.safe).toBe(true);
        }
    });

    it('allows benign prompts on Free tier (paid security features off)', async () => {
        const supabase = createMockSupabaseForSecurity({ tier: 'free' });
        const messages = toUnifiedMessages([{ role: 'user', content: ALLOWED_USER_MESSAGE }]);

        const result = await runGatewayInputPipeline({
            supabase: supabase as never,
            projectId: 'proj-1',
            tier: 'free',
            messages,
        });

        expect(result.ok).toBe(true);
    });

    it('same fixture: the hidden text is identical across two invocations (route parity baseline)', async () => {
        const supabase = createMockSupabaseForSecurity({ tier: 'pro' });
        const messages = toUnifiedMessages([{ role: 'user', content: PII_USER_MESSAGE }]);
        const params = {
            supabase: supabase as never,
            projectId: 'proj-parity',
            apiKeyId: 'key-1',
            environment: 'production',
            tier: 'pro' as const,
            messages,
        };

        const first = await runGatewayInputPipeline(params);
        const second = await runGatewayInputPipeline(params);

        expect(first.ok).toBe(second.ok);
        if (first.ok && second.ok) expect(first.messages).toEqual(second.messages);
    });
});

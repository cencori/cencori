/**
 * @vitest-environment node
 */
import { describe, expect, it, vi } from 'vitest';

const mockTriggerSecurityWebhook = vi.fn();

vi.mock('@/lib/webhooks', () => ({
    triggerSecurityWebhook: (...args: unknown[]) => mockTriggerSecurityWebhook(...args),
    triggerFallbackWebhook: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
    createAdminClient: vi.fn(),
}));

import { runGatewayInputPipeline } from '@/lib/gateway/input-guard';
import { PII_USER_MESSAGE, toUnifiedMessages } from '@/lib/gateway/__tests__/fixtures';
import { createMockSupabaseForSecurity } from '@/lib/gateway/__tests__/mock-supabase';

describe('Gateway input pipeline webhooks', () => {
    it('records hidden PII and fires triggerSecurityWebhook, without the PII itself', async () => {
        const supabase = createMockSupabaseForSecurity({ tier: 'pro' });
        const messages = toUnifiedMessages([{ role: 'user', content: PII_USER_MESSAGE }]);

        const insert = vi.fn(async (_row: Record<string, unknown>) => ({ error: null }));
        const from = supabase.from.getMockImplementation()!;
        supabase.from.mockImplementation(((table: string) => table === 'security_incidents' ? { insert } : from(table)) as never);

        const result = await runGatewayInputPipeline({
            supabase: supabase as never,
            projectId: 'proj-webhook',
            apiKeyId: 'key-wh',
            environment: 'staging',
            tier: 'pro',
            messages,
            endUserId: 'end-user-42',
        });

        expect(result.ok).toBe(true);
        await vi.waitFor(() => expect(mockTriggerSecurityWebhook).toHaveBeenCalled());
        expect(insert.mock.calls[0][0]).toMatchObject({ action_taken: 'redacted' });
        expect(JSON.stringify(insert.mock.calls[0][0])).not.toMatch(/example\.com|555-123/);
        expect(mockTriggerSecurityWebhook).toHaveBeenCalledWith(
            'proj-webhook',
            expect.objectContaining({
                incident_type: expect.any(String),
                severity: expect.stringMatching(/critical|high/),
                end_user_id: 'end-user-42',
            })
        );
    });
});

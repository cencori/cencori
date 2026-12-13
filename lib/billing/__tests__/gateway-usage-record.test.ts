import { describe, expect, it } from 'vitest';
import { gatewayUsageRecord } from '@/lib/gateway-middleware';

describe('gateway usage record', () => {
    const base = { projectId: 'p1', apiKeyId: 'k1' };

    it('charges a model call by its model and tokens', () => {
        expect(gatewayUsageRecord({ ...base, route: '/v1/chat/completions', billingUsage: { model: 'gpt-5', endpoint: '/v1/chat/completions', tokens: 1234, mode: 'standard' } }))
            .toEqual({ meter: 'models.tokens', category: 'models', unit: 'tokens', quantity: 1234, endpoint: '/v1/chat/completions', detail: 'gpt-5', project_id: 'p1', api_key_id: 'k1' });
    });

    it('marks calls on the customer\'s own key', () => {
        expect(gatewayUsageRecord({ ...base, billingUsage: { model: 'claude-sonnet-5', endpoint: '/v1/messages', tokens: 10, mode: 'byok' } }).detail).toBe('claude-sonnet-5 · your key');
    });

    it('counts non-token meters in calls', () => {
        expect(gatewayUsageRecord({ ...base, route: '/v1/web/search', billingUsage: { endpoint: '/v1/web/search', tokens: 500, mode: 'standard' } }))
            .toMatchObject({ meter: 'web.searches', quantity: 1, unit: 'searches' });
    });

    it('falls back to the route, then to a model call', () => {
        expect(gatewayUsageRecord({ ...base, route: '/api/ai/audio/speech' })).toMatchObject({ meter: 'voice.tts', quantity: 1 });
        expect(gatewayUsageRecord({ projectId: '', apiKeyId: null })).toMatchObject({ meter: 'models.tokens', quantity: 0, project_id: undefined, api_key_id: undefined });
    });
});

import { describe, expect, it } from 'vitest';
import { METERS, USAGE_CATEGORIES, categoryOf, meterForEndpoint, usageFor, usageForEndpoint } from '@/lib/billing/meters';

describe('meters', () => {
    it.each([
        ['/v1/chat/completions', 'models.tokens'],
        ['/api/ai/chat', 'models.tokens'],
        ['/v1/responses', 'models.tokens'],
        ['/v1/messages', 'models.tokens'],
        ['/v1/sessions/abc/turns', 'models.tokens'],
        ['runs.execute', 'models.tokens'],
        ['runs.delegate', 'models.tokens'],
        ['agents.studio_test', 'models.tokens'],
        ['tensor', 'models.tokens'],
        ['/api/ai/embeddings', 'models.embeddings'],
        ['/api/ai/rerank', 'models.reranking'],
        ['/api/ai/moderation', 'models.moderation'],
        ['/v1/web/search', 'web.searches'],
        ['web/search', 'web.searches'],
        ['/v1/web/fetch', 'web.fetches'],
        ['/v1/web/extract', 'web.fetches'],
        ['/v1/web/crawl', 'web.crawls'],
        ['/v1/web/browse', 'web.browse'],
        ['apps/gmail', 'apps.tool_calls'],
        ['connectors/slack', 'apps.tool_calls'],
        ['/api/ai/audio/speech', 'voice.tts'],
        ['/api/ai/audio/transcriptions', 'voice.stt'],
        ['audio/transcriptions', 'voice.stt'],
        ['/v1/realtime/sessions', 'voice.realtime'],
        ['/api/ai/documents/extract', 'vision.documents'],
        ['/v1/vision/analyze', 'vision.images'],
        ['/api/ai/images/generate', 'images.generations'],
        ['/api/ai/rag', 'memory.rag'],
        ['/v1/memory/search', 'memory.searches'],
        ['/v1/memory/write', 'memory.writes'],
        ['/api/projects/p/memory/store', 'memory.writes'],
        ['channels/whatsapp', 'channels.whatsapp'],
        ['', 'other.usage'],
        ['something/new', 'other.usage'],
    ])('%s → %s', (endpoint, meter) => {
        expect(meterForEndpoint(endpoint)).toBe(meter);
    });

    it('every meter belongs to a known category and names its unit', () => {
        for (const [id, def] of Object.entries(METERS)) {
            expect(USAGE_CATEGORIES).toContain(def.category);
            expect(id.startsWith(`${def.category}.`)).toBe(true);
            expect(def.unit.length).toBeGreaterThan(0);
        }
    });

    it('names the app of a tool call, and what ran an internal operation', () => {
        expect(usageForEndpoint('apps/gmail')).toMatchObject({ meter: 'apps.tool_calls', category: 'apps', detail: 'gmail', unit: 'calls', quantity: 1 });
        expect(usageForEndpoint('runs.execute')).toMatchObject({ meter: 'models.tokens', detail: 'Agent runs' });
        expect(usageForEndpoint('runs.execute', { detail: 'gpt-5 · agent runs', quantity: 900 })).toMatchObject({ detail: 'gpt-5 · agent runs', quantity: 900 });
    });

    it('keeps a quantity sane', () => {
        expect(usageFor('web.searches', { quantity: Number.NaN }).quantity).toBe(1);
        expect(usageFor('models.tokens', { quantity: 0 }).quantity).toBe(0);
    });

    it('reads older ledger rows by their service', () => {
        expect(categoryOf('web.searches')).toBe('web');
        expect(categoryOf('voice')).toBe('voice');
        expect(categoryOf('nonsense')).toBe('other');
        expect(categoryOf(null)).toBe('other');
    });
});

import { describe, expect, it } from 'vitest';
import { usageServiceFor } from '@/lib/billing/usage-service';

describe('usageServiceFor', () => {
    it.each([
        ['/api/v1/chat/completions', 'models'],
        ['/v1/responses', 'models'],
        ['/api/ai/chat', 'models'],
        ['/api/v1/sessions/abc/turns', 'models'],
        ['/api/v1/agents/a1/runs', 'models'],
        ['runs.execute', 'models'],
        ['runs.delegate', 'models'],
        ['agents.version_test', 'models'],
        ['/api/ai/embeddings', 'models'],
        ['/api/v1/web/search', 'web'],
        ['web/extract', 'web'],
        ['/api/ai/audio/speech', 'voice'],
        ['audio/transcriptions', 'voice'],
        ['/api/ai/vision/analyze', 'vision'],
        ['/api/ai/documents/query', 'vision'],
        ['/api/v1/memory/search', 'memory'],
        ['/api/v1/knowledge-bases/kb_1/search', 'memory'],
        ['projects/memory/upload', 'memory'],
        ['/api/ai/rag', 'memory'],
        ['/api/ai/images/generate', 'images'],
        ['apps/gmail', 'apps'],
        ['connectors/slack', 'apps'],
        ['tensor', 'models'],
        ['API', 'other'],
        ['', 'other'],
    ])('%s -> %s', (endpoint, service) => {
        expect(usageServiceFor(endpoint)).toBe(service);
    });
});

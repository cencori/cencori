/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const charge = vi.hoisted(() => vi.fn());
vi.mock('@/lib/billing/platform-pricing', () => ({ chargePlatformUsageLater: (...a: unknown[]) => charge(...a) }));

import { chargeDocumentPages } from '../billing';
import { knowledgePages, KNOWLEDGE_PAGE_CHARS } from '@/lib/embedded/knowledge-ingest';

const ctx = { organizationId: 'org_1', projectId: 'proj_1', apiKeyId: 'key_1', requestId: 'req_1', tier: 'pro' } as never;

describe('document page charges', () => {
    beforeEach(() => charge.mockClear());

    it('charges the pages a document read', () => {
        chargeDocumentPages(ctx, 12, '/api/ai/documents/extract');
        expect(charge).toHaveBeenCalledWith(expect.objectContaining({
            meter: 'vision.documents',
            quantity: 12,
            reference: 'req_1:vision.documents',
            endpoint: '/api/ai/documents/extract',
            organizationId: 'org_1',
            tier: 'pro',
        }));
    });

    it('counts a document without pages as one page', () => {
        chargeDocumentPages(ctx, 0, '/api/ai/documents/query');
        chargeDocumentPages(ctx, undefined, '/api/ai/documents/query');
        expect(charge.mock.calls.map((c) => (c[0] as { quantity: number }).quantity)).toEqual([1, 1]);
    });

    it('counts a knowledge source as one page per 3,000 characters, at least one', () => {
        expect(knowledgePages('short')).toBe(1);
        expect(knowledgePages('x'.repeat(KNOWLEDGE_PAGE_CHARS))).toBe(1);
        expect(knowledgePages('x'.repeat(KNOWLEDGE_PAGE_CHARS + 1))).toBe(2);
    });
});

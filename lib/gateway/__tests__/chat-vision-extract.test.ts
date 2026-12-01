import { describe, expect, it } from 'vitest';
import { extractVisionRequest } from '@/lib/gateway/chat-vision-router';

describe('extractVisionRequest', () => {
    it('keeps every image in order, with its detail level', () => {
        const { request, imageCount } = extractVisionRequest(
            [
                { role: 'system', content: 'Transcribe each page exactly.' },
                {
                    role: 'user',
                    content: [
                        { type: 'text', text: 'OCR these pages.' },
                        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA', detail: 'high' } },
                        { type: 'image_url', image_url: { url: 'data:image/png;base64,BBBB' } },
                        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'CCCC' } },
                    ],
                },
            ],
            'gpt-4o',
            {},
        );

        expect(imageCount).toBe(3);
        expect(request.images).toEqual([
            { url: 'data:image/png;base64,AAAA', detail: 'high' },
            { url: 'data:image/png;base64,BBBB' },
            { base64: 'CCCC', mimeType: 'image/jpeg' },
        ]);
        expect(request.image).toBeUndefined();
        expect(request.maxTokens).toBeUndefined();
    });

    it('ignores an unknown detail value', () => {
        const { request } = extractVisionRequest(
            [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://x/p.png', detail: 'ultra' } }] }],
            'gpt-4o',
            {},
        );
        expect(request.images).toEqual([{ url: 'https://x/p.png' }]);
    });
});

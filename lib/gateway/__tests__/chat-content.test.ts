import { describe, expect, it } from 'vitest';
import { ChatContentError, parseChatContent } from '@/lib/gateway/chat-content';
import { toAnthropicMessages, toGeminiMessages, toOpenAIMessages } from '@/lib/providers/utils';
import { toResponsesInput } from '@/lib/providers/openai-responses';
import type { UnifiedMessage } from '@/lib/providers/base';

const PDF = 'JVBERi0xLjQK'; // "%PDF-1.4\n"

describe('parseChatContent', () => {
    it('keeps a plain string as text', () => {
        expect(parseChatContent('hi')).toEqual({ text: 'hi', images: [], files: [] });
    });

    it('joins text parts instead of sending them as JSON', () => {
        expect(parseChatContent([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]).text).toBe('a\nb');
    });

    it('reads OpenAI image and file parts, in order, with detail', () => {
        const parsed = parseChatContent([
            { type: 'text', text: 'Transcribe.' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA', detail: 'high' } },
            { type: 'file', file: { filename: 'scan.pdf', file_data: `data:application/pdf;base64,${PDF}` } },
            { type: 'image_url', image_url: 'https://x/p2.png' },
        ]);
        expect(parsed.text).toBe('Transcribe.');
        expect(parsed.images).toEqual([
            { url: 'data:image/png;base64,AAAA', detail: 'high' },
            { url: 'https://x/p2.png' },
        ]);
        expect(parsed.files).toEqual([{ filename: 'scan.pdf', mimeType: 'application/pdf', data: PDF }]);
    });

    it('reads Responses and Anthropic shapes', () => {
        const parsed = parseChatContent([
            { type: 'input_file', filename: 'a.pdf', file_data: PDF },
            { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: PDF } },
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'BBBB' } },
        ]);
        expect(parsed.files).toHaveLength(2);
        expect(parsed.images).toEqual([{ url: 'data:image/jpeg;base64,BBBB' }]);
    });

    it('inlines a text file and treats an image file as an image', () => {
        const parsed = parseChatContent([
            { type: 'file', file: { filename: 'notes.txt', file_data: `data:text/plain;base64,${Buffer.from('hello').toString('base64')}` } },
            { type: 'file', file: { filename: 'p.png', file_data: 'data:image/png;base64,CCCC' } },
        ]);
        expect(parsed.text).toBe('[Attached file: notes.txt]\nhello');
        expect(parsed.images).toEqual([{ url: 'data:image/png;base64,CCCC' }]);
    });

    it('explains file_id and unsupported types', () => {
        expect(() => parseChatContent([{ type: 'file', file: { file_id: 'file-123' } }])).toThrow(ChatContentError);
        expect(() => parseChatContent([{ type: 'file', file: { filename: 'x.zip', file_data: 'data:application/zip;base64,AA' } }]))
            .toThrow(/PDFs, images and text files/);
    });
});

describe('provider shapes for a PDF', () => {
    const messages: UnifiedMessage[] = [
        { role: 'system', content: 'Be exact.' },
        { role: 'user', content: 'Read it.', files: [{ filename: 'scan.pdf', mimeType: 'application/pdf', data: PDF }] },
    ];

    it('OpenAI gets a file part; other OpenAI-format providers get a note', () => {
        const native = toOpenAIMessages(messages, { nativeFiles: true });
        expect(native[0].content).toBe('Be exact.');
        expect(native[1].content).toEqual([
            { type: 'text', text: 'Read it.' },
            { type: 'file', file: { filename: 'scan.pdf', file_data: `data:application/pdf;base64,${PDF}` } },
        ]);
        const other = toOpenAIMessages(messages);
        expect((other[1].content as Array<{ type: string }>)[1].type).toBe('text');
    });

    it('Anthropic gets a document block and keeps the system prompt', () => {
        const { system, messages: out } = toAnthropicMessages(messages);
        expect(system).toBe('Be exact.');
        expect(out[0].content).toEqual([
            { type: 'text', text: 'Read it.' },
            { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: PDF } },
        ]);
    });

    it('Gemini gets inline PDF data', () => {
        const { prompt } = toGeminiMessages(messages);
        expect(prompt).toEqual([{ text: 'Read it.' }, { inlineData: { mimeType: 'application/pdf', data: PDF } }]);
    });

    it('the Responses API gets an input_file', () => {
        const input = toResponsesInput(messages);
        expect(input[1]).toEqual({
            role: 'user',
            content: [
                { type: 'input_text', text: 'Read it.' },
                { type: 'input_file', filename: 'scan.pdf', file_data: `data:application/pdf;base64,${PDF}` },
            ],
        });
    });
});

// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
    process.env.ELEVENLABS_API_KEY = 'xi-test';
});

import { transcribeAudio } from '../transcribe';
import type { GatewayContext } from '@/lib/gateway-middleware';

/** A project with no key of its own, so the product's ElevenLabs key is used. */
function context(): GatewayContext {
    const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({ data: null }),
    };
    return { supabase: { from: () => query }, projectId: 'p', organizationId: 'o' } as unknown as GatewayContext;
}

function answered(body: unknown) {
    const fetcher = vi.fn(async (..._args: unknown[]) => new Response(JSON.stringify(body), { status: 200 }));
    vi.stubGlobal('fetch', fetcher);
    return fetcher;
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('ElevenLabs Scribe', () => {
    it('sends the file and model to speech-to-text with the key, and gives back the words', async () => {
        const fetcher = answered({
            text: ' Hello there. ',
            language_code: 'eng',
            words: [
                { text: 'Hello', start: 0.1, end: 0.5, type: 'word' },
                { text: ' ', start: 0.5, end: 0.6, type: 'spacing' },
                { text: 'there.', start: 0.6, end: 1.4, type: 'word', speaker_id: 'speaker_0' },
            ],
        });
        const file = new File([new Uint8Array(64)], 'voice.webm', { type: 'audio/webm' });
        const result = await transcribeAudio(context(), { file, model: 'scribe_v3' });

        const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('https://api.elevenlabs.io/v1/speech-to-text');
        expect((init.headers as Record<string, string>)['xi-api-key']).toBe('xi-test');
        const form = init.body as FormData;
        expect(form.get('model_id')).toBe('scribe_v3');
        expect(form.get('file')).toBeInstanceOf(File);

        expect(result.text).toBe('Hello there.');
        expect(result.provider).toBe('elevenlabs');
        expect(result.language).toBe('eng');
        // A webm cannot be measured here: the last word's end is the duration.
        expect(result.durationSeconds).toBe(1.4);
        expect(result.words?.map((word) => word.word)).toEqual(['Hello', 'there.']);
        expect(result.words?.[1]?.speaker).toBe('speaker_0');
    });

    it('bills audio with no words as one second instead of failing a paid call', async () => {
        answered({ text: '', words: [] });
        const file = new File([new Uint8Array(64)], 'voice.webm', { type: 'audio/webm' });
        const result = await transcribeAudio(context(), { file, model: 'scribe_v3' });
        expect(result.text).toBe('');
        expect(result.durationSeconds).toBe(1);
    });

    it('says what ElevenLabs refused', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('quota_exceeded', { status: 401 })));
        const file = new File([new Uint8Array(64)], 'voice.webm', { type: 'audio/webm' });
        await expect(transcribeAudio(context(), { file, model: 'scribe_v3' })).rejects.toThrow(/elevenlabs transcription failed \(401\)/);
    });
});

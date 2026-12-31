// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ fetch: vi.fn(), zero: false }));
vi.mock('@/lib/security/outbound-url', async (original) => ({ ...(await original<object>()), safeProviderFetch: h.fetch }));
vi.mock('@/lib/gateway/zero-retention', () => ({ keepsNoText: () => h.zero }));

import { evaluateVercelJudgment } from '@/lib/judgment/vercel';
import { vercelEmbeddings, vercelImage, vercelRerank, vercelSpeech, vercelTranscribe } from '../vercel-media';
import { vercelModel, vercelModelsOf, type VercelModel } from '../vercel-models';

const gateway = (cost: string) => ({ providerMetadata: { gateway: { cost } } });
const answer = (body: object, status = 200) => h.fetch.mockResolvedValueOnce(Response.json(body, { status }));
const sent = () => {
    const [url, init] = h.fetch.mock.calls[0]!;
    return { url, headers: init.headers, body: JSON.parse(init.body) };
};
const first = (kind: VercelModel['kind'], test: (model: VercelModel) => boolean = () => true) => vercelModelsOf(kind).find(test)!;
const project = { projectId: 'p' };

beforeEach(() => {
    h.fetch.mockReset();
    h.zero = false;
    process.env.AI_GATEWAY_API_KEY = 'test-key';
});

describe('models served through Vercel, other than chat', () => {
    it('reads embeddings, their tokens and what they cost', async () => {
        answer({ data: [{ embedding: [1, 2] }, { embedding: [3, 4] }], usage: { prompt_tokens: 7 }, ...gateway('0.0004') });
        expect(await vercelEmbeddings(first('embedding'), { input: ['a', 'b'] }, project))
            .toEqual({ embeddings: [[1, 2], [3, 4]], inputTokens: 7, costUsd: 0.0004 });
        expect(sent().body).not.toHaveProperty('providerOptions');
    });

    it('fails instead of giving a call away when no cost comes back', async () => {
        answer({ data: [{ embedding: [1] }], usage: { prompt_tokens: 7 } });
        await expect(vercelEmbeddings(first('embedding'), { input: ['a'] }, project)).rejects.toThrow('did not say what the call cost');
    });

    it('asks for zero retention only from models that offer it', async () => {
        h.zero = true;
        const keepsNothing = first('embedding', (model) => model.zeroRetention);
        answer({ data: [], ...gateway('0') });
        await vercelEmbeddings(keepsNothing, { input: ['a'] }, project);
        expect(sent().body.providerOptions).toEqual({ gateway: { zeroDataRetention: true } });
        h.fetch.mockClear();
        answer({ data: [], ...gateway('0') });
        await vercelEmbeddings(first('embedding', (model) => !model.zeroRetention), { input: ['a'] }, project);
        expect(sent().body).not.toHaveProperty('providerOptions');
    });

    it('ranks documents', async () => {
        answer({ results: [{ index: 1, relevance_score: 0.9 }], meta: { billed_units: { input_tokens: 12 } }, ...gateway('0.002') });
        expect(await vercelRerank(first('reranking'), { query: 'q', documents: ['a', 'b'], topN: 1 }, project))
            .toEqual({ results: [{ index: 1, relevance_score: 0.9 }], inputTokens: 12, costUsd: 0.002 });
        expect(sent().body.top_n).toBe(1);
    });

    it('asks Gemini image models in chat, and the others for an image', async () => {
        answer({ choices: [{ message: { images: [{ image_url: { url: 'data:image/png;base64,QUJD' } }], provider_metadata: { gateway: { cost: '0.03' } } } }] });
        expect(await vercelImage(first('image', (model) => model.provider === 'google'), { prompt: 'a cat' }, project)).toEqual({ images: ['QUJD'], costUsd: 0.03 });
        expect(sent()).toMatchObject({ url: expect.stringMatching(/chat\/completions$/), body: { modalities: ['text', 'image'] } });
        h.fetch.mockClear();
        answer({ data: [{ b64_json: 'QUJD' }], ...gateway('0.05') });
        expect(await vercelImage(first('image', (model) => model.provider === 'bfl'), { prompt: 'a cat', size: '1024x1024' }, project)).toEqual({ images: ['QUJD'], costUsd: 0.05 });
        expect(sent()).toMatchObject({ url: expect.stringMatching(/images\/generations$/), body: { size: '1024x1024' } });
    });

    it('names the format speech came back in', async () => {
        const model = first('speech');
        answer({ audio: Buffer.from('RIFFxxxx').toString('base64'), ...gateway('0.0001') });
        expect(await vercelSpeech(model, { input: 'Hi', format: 'mp3', speed: 1 }, project)).toMatchObject({ contentType: 'audio/wav', costUsd: 0.0001 });
        expect(sent()).toMatchObject({ headers: { 'ai-model-id': model.vercelId }, body: { text: 'Hi', outputFormat: 'mp3' } });
        expect(sent().body).not.toHaveProperty('speed');
    });

    it('reports no duration rather than a zero one', async () => {
        answer({ text: 'Hi', segments: [{ text: ' Hi', startSecond: 0, endSecond: 1.5 }], durationInSeconds: 0, ...gateway('0') });
        expect(await vercelTranscribe(first('transcription'), { audio: new ArrayBuffer(4), mediaType: 'audio/mpeg' }, project))
            .toMatchObject({ text: 'Hi', seconds: null, segments: [{ start: 0, end: 1.5, text: 'Hi' }] });
    });

    it('passes on what the provider said, and nothing of the route', async () => {
        answer({ error: { message: 'Voice not found.' }, providerMetadata: { gateway: { routing: 'secret' } } }, 404);
        const error = await vercelSpeech(first('speech'), { input: 'Hi', format: 'mp3' }, project).catch((e: Error) => e);
        expect(String((error as Error).message)).not.toContain('secret');
    });
});

describe('decisions through Vercel', () => {
    const questions = {
        refund: { type: 'noul', instructions: 'A refund?', criteria: { true: 'asks for money back' } },
        team: { type: 'choice', instructions: 'Which team?', criteria: { billing: 'Money', tech: null } },
        anger: { type: 'score', instructions: 'How angry?', criteria: ['calm', 'furious'] },
    } as never;

    it('asks and answers in the Judgment API format', async () => {
        const model = first('judgment');
        answer({
            answers: [
                { type: 'predicate', probability: 0.97 },
                { type: 'choice', choice: 'billing', confidence: 0.9, probabilities: [{ value: 'billing', probability: 0.95 }, { value: 'tech', probability: 0.05 }] },
                { type: 'score', score: 0.4, confidence: 0.6, probabilities: [{ value: 0, probability: 0.6 }, { value: 1, probability: 0.4 }] },
            ],
            usage: { input_tokens: 50, output_tokens: 3 }, ...gateway('0.00002'),
        });
        const result = await evaluateVercelJudgment({ model: model.id, state: 'Charged twice', questions } as never, project);
        expect(result).toMatchObject({
            model: model.id, costUsd: 0.00002, usage: { input_tokens: 50, output_tokens: 3 },
            answers: {
                refund: { type: 'noul', noul: 0.97 },
                team: { type: 'choice', choice: 'billing', probabilities: { billing: 0.95, tech: 0.05 } },
                anger: { type: 'score', score: 0.4, legend: { 0: 'calm', 1: 'furious' }, probabilities: { 0: 0.6, 1: 0.4 } },
            },
        });
        expect(sent().body.questions).toEqual([
            { type: 'predicate', name: 'refund', instructions: 'A refund?\nYes: asks for money back' },
            { type: 'choice', name: 'team', instructions: 'Which team?', choices: [{ value: 'billing', description: 'Money' }, { value: 'tech' }] },
            { type: 'score', name: 'anger', instructions: 'How angry?', levels: [{ label: 'calm' }, { label: 'furious' }] },
        ]);
    });

    it('fails when a question was refused or left out', async () => {
        const request = { model: first('judgment').id, state: 'x', questions } as never;
        answer({ answers: [{ type: 'refusal' }], ...gateway('0') });
        await expect(evaluateVercelJudgment(request, project)).rejects.toThrow("declined to answer question 'refund'");
        answer({ answers: [{ type: 'predicate', probability: 1 }], ...gateway('0') });
        await expect(evaluateVercelJudgment(request, project)).rejects.toThrow("no usable answer for question 'team'");
    });
});

describe('the list from Vercel', () => {
    it('finds a model by either id', () => {
        for (const model of vercelModelsOf('chat', 'embedding', 'image', 'judgment', 'reranking', 'speech', 'transcription')) {
            expect(vercelModel(model.id)).toBe(model);
            expect(vercelModel(model.vercelId)).toBe(model);
        }
    });

    it('has a price for everything billed by the token', () => {
        const unpriced = vercelModelsOf('chat', 'embedding', 'judgment').filter((model) => !model.tokens);
        expect(unpriced.map((model) => model.id)).toEqual([]);
    });
});
